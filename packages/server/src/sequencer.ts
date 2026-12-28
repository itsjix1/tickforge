import { setTimeout as sleep } from 'node:timers/promises';
import {
  InvariantError,
  type Placement,
  type PlaceOrderCommand,
} from '@tickforge/exchange';
import type { Season } from '@tickforge/protocol';
import { CommandLog, type CommandLogOptions } from './database/command-log.ts';
import { clientOrderIdConflict, outcomeUnknown, queueFull, unavailable } from './errors.ts';
import { CorruptLogError, type LogCommand, type LogEntry } from './log-format.ts';
import {
  finishSeason,
  openingEntries,
  openSeason,
  seasonEnd,
  type SeasonOptions,
  type SeasonRecord,
} from './seasons.ts';
import { ServerState, type ServerOutcome } from './state.ts';

const MAX_BATCH_SIZE = 1_000;
const MIN_BACKOFF_MS = 50;
const MAX_BACKOFF_MS = 5_000;

/** Results of earlier seasons that are kept in memory. All stay in the database. */
const KEPT_SEASONS = 20;
/** The clock may be changed, and a timer cannot wait for more than 24 days. */
const SEASON_CHECK_MS = 60_000;
const SEASON_POLL_MS = 100;
/** Pause after a season could not be ended, in which the old one continues. */
const SEASON_RETRY_MS = 10_000;

export type SequencerStatus =
  | 'running'
  | 'recovering'
  /** A new season begins. The old state can still be read. */
  | 'resetting'
  | 'stopping'
  | 'stopped'
  | 'failed';

export interface AppliedCommand {
  readonly entry: LogEntry;
  readonly outcome: ServerOutcome;
}

/** Follows the state. Every method is called synchronously and in order. */
export interface StateListener {
  /** The state was rebuilt from the log and is complete. */
  onReady(state: ServerState): void;
  /** A batch was committed and applied. `committedAt` is a `performance.now()`. */
  onApplied(commands: readonly AppliedCommand[], committedAt: number): void;
  /** The state is no longer valid. `onReady` follows if there is a new one. */
  onLost(): void;
}

export interface SequencerOptions extends CommandLogOptions, SeasonOptions {
  readonly maxQueue: number;
  /** Balances at the beginning of a season. */
  readonly demoCash: number;
  readonly demoAsset: number;
  /** Called when the state cannot be rebuilt and the process should exit. */
  readonly onFatal: (error: unknown) => void;
  readonly listener?: StateListener;
}

export interface SubmitResult {
  readonly outcome: ServerOutcome;
  /** True if this is the original result of an earlier, identical order. */
  readonly replayed: boolean;
}

interface Submission {
  readonly command: LogCommand;
  readonly resolve: (result: SubmitResult) => void;
  readonly reject: (error: Error) => void;
}

/**
 * Runs all commands in one total order.
 *
 * Waiting commands are taken in batches. Each batch gets sequence numbers, is
 * committed to the log in one transaction and only then applied and answered.
 * Commands that arrive during a commit form the next batch.
 *
 * If a commit fails or its outcome is unknown, the state in memory is thrown
 * away and rebuilt from the log. Commands are refused in the meantime.
 *
 * A season ends between two batches. Its result and the beginning of the next one
 * are committed together, and the entries of the old season are deleted later. So
 * a crash at any point leaves either the old season or the new one.
 */
export class Sequencer {
  readonly #options: SequencerOptions;
  readonly #abortBackoff = new AbortController();
  #status: SequencerStatus = 'running';
  #log: CommandLog | null = null;
  #state = new ServerState();
  #queue: Submission[] = [];
  #inFlight = 0;
  #isDraining = false;
  #drained: Promise<void> = Promise.resolve();
  #recovery: Promise<void> | null = null;
  #loadedAt = Date.now();
  #finishedSeasons: readonly SeasonRecord[] = [];
  #seasonTimer: NodeJS.Timeout | undefined;
  #nextSeasonAttempt = 0;

  private constructor(options: SequencerOptions) {
    this.#options = options;
  }

  /** Resolves once the state has been rebuilt and commands are accepted. */
  static async start(options: SequencerOptions): Promise<Sequencer> {
    const sequencer = new Sequencer(options);
    await sequencer.#load();
    return sequencer;
  }

  get status(): SequencerStatus {
    return this.#status;
  }

  /** The current state, for reading. It contains committed commands only. */
  get state(): ServerState {
    if (!['running', 'stopping', 'resetting'].includes(this.#status)) {
      throw unavailable();
    }
    return this.#state;
  }

  get season(): Season {
    const { seasonLengthMs, seasonMaxCommands } = this.#options;
    const { seasonNumber, startedAt, commandCount } = this.state;
    const start = startedAt ?? this.#loadedAt;
    return {
      number: seasonNumber,
      startedAt: start,
      endsAt: seasonLengthMs === 0 ? null : seasonEnd(start, seasonLengthMs),
      commandsLeft: seasonMaxCommands === 0 ? null : Math.max(0, seasonMaxCommands - commandCount),
    };
  }

  /** The latest seasons that have ended, newest first. */
  get finishedSeasons(): readonly SeasonRecord[] {
    return this.#finishedSeasons;
  }

  submit(command: LogCommand): Promise<SubmitResult> {
    if (this.#status !== 'running') {
      return Promise.reject(unavailable());
    }
    if (this.#queue.length + this.#inFlight >= this.#options.maxQueue) {
      return Promise.reject(queueFull());
    }
    return new Promise((resolve, reject) => {
      this.#queue.push({ command, resolve, reject });
      this.#startDraining();
    });
  }

  /** Refuses new commands. Those already accepted are still completed. */
  stopAccepting(): void {
    if (['running', 'recovering', 'resetting'].includes(this.#status)) {
      this.#status = 'stopping';
      this.#abortBackoff.abort();
    }
  }

  /** Resolves when no accepted command is waiting any more. */
  async drained(): Promise<void> {
    await this.#drained;
  }

  async close(): Promise<void> {
    this.stopAccepting();
    clearTimeout(this.#seasonTimer);
    await this.#recovery;
    await this.#drained;
    await this.#log?.close();
    this.#log = null;
    if (this.#status === 'stopping') {
      this.#status = 'stopped';
    }
  }

  #startDraining(): void {
    if (!this.#isDraining) {
      this.#isDraining = true;
      this.#drained = this.#drain();
    }
  }

  async #drain(): Promise<void> {
    while (this.#log !== null) {
      if (this.#isSeasonOver()) {
        await this.#changeSeason(this.#log, this.#state);
        continue;
      }
      if (this.#queue.length === 0) {
        break;
      }
      const batch = this.#queue.splice(0, MAX_BATCH_SIZE);
      this.#inFlight = batch.length;
      await this.#process(batch, this.#log, this.#state);
      this.#inFlight = 0;
    }
    this.#isDraining = false;
  }

  async #process(
    batch: readonly Submission[],
    log: CommandLog,
    state: ServerState,
  ): Promise<void> {
    const timestamp = Date.now();
    const entries: LogEntry[] = [];
    const newOrders = new Set<string>();
    const planned = batch.map((submission) => {
      const { command } = submission;
      if (command.type === 'placeOrder') {
        const key = `${command.accountId}:${command.clientOrderId}`;
        if (
          newOrders.has(key) ||
          state.exchange.findPlacement(command.accountId, command.clientOrderId) !== null
        ) {
          return { submission, entry: null };
        }
        newOrders.add(key);
      }
      const sequence = state.exchange.lastSequence + entries.length + 1;
      const entry: LogEntry = { sequence, timestamp, command };
      entries.push(entry);
      return { submission, entry };
    });

    if (entries.length > 0) {
      try {
        await log.append(entries);
      } catch (error) {
        for (const submission of batch) {
          submission.reject(outcomeUnknown());
        }
        this.#handleLogFailure(log, error);
        return;
      }
    }

    const committedAt = performance.now();
    const applied: AppliedCommand[] = [];

    try {
      for (const { submission, entry } of planned) {
        if (entry === null) {
          answerRepeat(submission, state);
        } else {
          const outcome = state.apply(entry);
          applied.push({ entry, outcome });
          submission.resolve({ outcome, replayed: false });
        }
      }
    } catch (error) {
      // Already answered submissions ignore this.
      for (const submission of batch) {
        submission.reject(outcomeUnknown());
      }
      this.#fail(error);
      return;
    }
    // After a loss of the log, the listener is already waiting for new state.
    if (applied.length > 0 && this.#log === log) {
      this.#notify(applied, committedAt, state);
    }
  }

  /** When the season ends as far as is known now, or infinity. */
  #seasonDueAt(): number {
    const { endsAt, commandsLeft } = this.season;
    const dueAt = commandsLeft === 0 ? 0 : (endsAt ?? Number.POSITIVE_INFINITY);
    return Math.max(dueAt, this.#nextSeasonAttempt);
  }

  #isSeasonOver(): boolean {
    return this.#status === 'running' && Date.now() >= this.#seasonDueAt();
  }

  async #changeSeason(log: CommandLog, state: ServerState): Promise<void> {
    const { logger, listener, demoCash, demoAsset } = this.#options;
    this.#status = 'resetting';
    this.#refuseQueue();

    const { startedAt } = this.season;
    let finished: SeasonRecord;
    let entries: LogEntry[];
    let next: ServerState;
    try {
      // Not before its beginning, even if the clock was set back.
      finished = finishSeason(state, startedAt, Math.max(Date.now(), startedAt));
      entries = openingEntries(state, finished, { cash: demoCash, asset: demoAsset });
      // Built before the commit, so that an impossible season never begins.
      next = openSeason(finished, entries);
    } catch (error) {
      logger.error({ err: error }, 'The season could not be ended');
      this.#nextSeasonAttempt = Date.now() + SEASON_RETRY_MS;
      this.#endReset();
      return;
    }
    try {
      await log.startSeason(finished, entries);
    } catch (error) {
      this.#nextSeasonAttempt = Date.now() + SEASON_RETRY_MS;
      this.#handleLogFailure(log, error);
      return;
    }
    if (this.#log !== log) {
      return; // Lost right after the commit. Recovery finds the new season.
    }

    this.#state = next;
    this.#finishedSeasons = [finished, ...this.#finishedSeasons].slice(0, KEPT_SEASONS);
    this.#endReset();
    logger.info({ season: next.seasonNumber, accounts: entries.length }, 'Started a new season');
    listener?.onLost();
    listener?.onReady(next);
    void this.#deleteOldEntries(log);
  }

  /** The server may have been asked to stop in the meantime. */
  #endReset(): void {
    if (this.#status === 'resetting') {
      this.#status = 'running';
      this.#watchSeason();
    }
  }

  /** Also after a start, in case that the last deletion was interrupted. */
  async #deleteOldEntries(log: CommandLog): Promise<void> {
    const [previous] = this.#finishedSeasons;
    if (previous === undefined) {
      return;
    }
    const { logger } = this.#options;
    try {
      const deleted = await log.deleteThrough(previous.lastSequence);
      if (deleted > 0) {
        logger.info({ season: previous.number, deleted }, 'Deleted the log of finished seasons');
      }
    } catch (error) {
      if (this.#log === log) {
        logger.warn({ err: error }, 'Could not delete the log of finished seasons yet');
      }
    }
  }

  /** A season must also end while nobody sends commands. */
  #watchSeason(): void {
    clearTimeout(this.#seasonTimer);
    const { seasonLengthMs, seasonMaxCommands } = this.#options;
    if (this.#status !== 'running' || (seasonLengthMs === 0 && seasonMaxCommands === 0)) {
      return; // Recovery starts to watch again.
    }
    if (this.#isSeasonOver()) {
      this.#startDraining();
      return; // The end of the reset starts to watch again.
    }
    const untilEnd = this.#seasonDueAt() - Date.now();
    this.#seasonTimer = setTimeout(
      () => {
        this.#watchSeason();
      },
      Math.min(Math.max(untilEnd, SEASON_POLL_MS), SEASON_CHECK_MS),
    );
  }

  /** A failing listener must not affect commands, so it starts over instead. */
  #notify(applied: readonly AppliedCommand[], committedAt: number, state: ServerState): void {
    const { listener, logger } = this.#options;
    try {
      listener?.onApplied(applied, committedAt);
    } catch (error) {
      logger.error({ err: error }, 'Publishing failed');
      listener?.onLost();
      listener?.onReady(state);
    }
  }

  #handleLogFailure(log: CommandLog, error: unknown): void {
    if (this.#log !== log) {
      return;
    }
    this.#log = null;
    log.abandon();
    this.#refuseQueue();
    this.#options.listener?.onLost();
    this.#options.logger.error({ err: error }, 'Lost the command log');
    if (this.#status === 'running' || this.#status === 'resetting') {
      this.#status = 'recovering';
      this.#recovery = this.#recover();
    }
  }

  async #recover(): Promise<void> {
    let backoff = MIN_BACKOFF_MS;
    while (this.#status === 'recovering') {
      try {
        await this.#load();
        return;
      } catch (error) {
        if (error instanceof CorruptLogError || error instanceof InvariantError) {
          this.#fail(error);
          return;
        }
        this.#options.logger.warn({ err: error, retryInMs: backoff }, 'Recovery failed');
        await sleep(backoff, undefined, { signal: this.#abortBackoff.signal }).catch(
          () => undefined,
        );
        backoff = Math.min(2 * backoff, MAX_BACKOFF_MS);
      }
    }
  }

  /** Opens the log and rebuilds the state from the first entry of the season. */
  async #load(): Promise<void> {
    const start = performance.now();
    const log = await CommandLog.open(this.#options);
    let finished: SeasonRecord[];
    let state: ServerState;
    try {
      finished = await log.finishedSeasons(KEPT_SEASONS);
      const [previous] = finished;
      state = new ServerState(previous);
      for await (const entry of log.read(previous?.lastSequence ?? 0)) {
        state.apply(entry);
      }
    } catch (error) {
      log.abandon();
      throw error;
    }

    this.#log = log;
    this.#state = state;
    this.#finishedSeasons = finished;
    this.#loadedAt = Date.now();
    if (this.#status === 'recovering') {
      this.#status = 'running';
    }
    this.#options.listener?.onReady(state);
    log.onLoss((error) => {
      this.#handleLogFailure(log, error);
    });
    this.#options.logger.info(
      {
        season: state.seasonNumber,
        commands: state.exchange.lastSequence - (finished[0]?.lastSequence ?? 0),
        durationMs: Math.round(performance.now() - start),
      },
      'Rebuilt state from the command log',
    );
    void this.#deleteOldEntries(log);
    this.#watchSeason();
  }

  #fail(error: unknown): void {
    this.#status = 'failed';
    this.#log?.abandon();
    this.#log = null;
    this.#refuseQueue();
    this.#options.listener?.onLost();
    this.#options.onFatal(error);
  }

  #refuseQueue(): void {
    for (const submission of this.#queue.splice(0)) {
      submission.reject(unavailable());
    }
  }
}

/** Answers an order whose client order ID is already taken. */
function answerRepeat({ command, resolve, reject }: Submission, state: ServerState): void {
  const placement =
    command.type === 'placeOrder'
      ? state.exchange.findPlacement(command.accountId, command.clientOrderId)
      : null;
  if (command.type !== 'placeOrder' || placement === null) {
    // The first order of this batch was refused without being remembered.
    reject(unavailable());
  } else if (isSameOrder(command, placement)) {
    resolve({ outcome: { type: 'orderPlaced', placement, executions: [] }, replayed: true });
  } else {
    reject(clientOrderIdConflict());
  }
}

function isSameOrder(command: PlaceOrderCommand, placement: Placement): boolean {
  return (
    command.orderType === placement.type &&
    command.side === placement.side &&
    command.price === placement.price &&
    command.quantity === placement.quantity
  );
}
