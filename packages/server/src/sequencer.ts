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

/** A database that wakes up faster than this is not worth a message to anyone. */
const WAKING_NOTICE_MS = 300;

export type SequencerStatus =
  | 'starting'
  /** Ready to take over, but another instance is still the writer. */
  | 'standby'
  | 'running'
  /**
   * There is no connection to the database, because nobody needs one. The state is
   * complete, and the next command connects again.
   */
  | 'asleep'
  /** Commands wait for the connection. The state is still complete. */
  | 'waking'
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
  /** Commands have to wait for the database to wake up, or no longer. Can repeat itself. */
  onWaking?(isWaking: boolean): void;
}

const WITH_STATE: readonly SequencerStatus[] = [
  'running',
  'asleep',
  'waking',
  'resetting',
  'stopping',
];
const ACCEPTING: readonly SequencerStatus[] = ['running', 'asleep', 'waking'];
const STARTING: readonly SequencerStatus[] = ['starting', 'standby'];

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
 * If a commit fails or its outcome is unknown, commands are refused until there is a
 * new connection. The state in memory contains only confirmed commits, so it is
 * compared with the log and continued from there. If they differ, it is thrown away
 * and rebuilt from the beginning of the season.
 *
 * A connection that ends while nothing is in progress is no failure. Hosted databases
 * suspend themselves that way. The next command connects again and waits for it.
 *
 * A season ends between two batches. Its result and the beginning of the next one
 * are committed together, and the entries of the old season are deleted later. So
 * a crash at any point leaves either the old season or the new one.
 */
export class Sequencer {
  readonly #options: SequencerOptions;
  readonly #abortBackoff = new AbortController();
  #status: SequencerStatus = 'starting';
  #log: CommandLog | null = null;
  #state = new ServerState();
  #isLoaded = false;
  /** Last sequence that the listener knows, or `null` if it has no state. */
  #shownSequence: number | null = null;
  #queue: Submission[] = [];
  #inFlight = 0;
  #isDraining = false;
  #drained: Promise<void> = Promise.resolve();
  #recovery: Promise<void> | null = null;
  #closed: Promise<void> = Promise.resolve();
  #idleTimer: NodeJS.Timeout | undefined;
  #loadedAt = Date.now();
  #finishedSeasons: readonly SeasonRecord[] = [];
  #seasonTimer: NodeJS.Timeout | undefined;
  #nextSeasonAttempt = 0;

  constructor(options: SequencerOptions) {
    this.#options = options;
  }

  /** Resolves once the state has been rebuilt and commands are accepted. */
  start(): Promise<void> {
    return this.#load(this.#options.lockTimeoutMs);
  }

  get status(): SequencerStatus {
    return this.#status;
  }

  /** The current state, for reading. It contains committed commands only. */
  get state(): ServerState {
    if (!this.#isLoaded || !WITH_STATE.includes(this.#status)) {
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
    if (!ACCEPTING.includes(this.#status)) {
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
    if (!['stopping', 'stopped', 'failed'].includes(this.#status)) {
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
    clearTimeout(this.#idleTimer);
    await this.#closed;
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
    for (;;) {
      const isSeasonOver = this.#isSeasonOver();
      if (!isSeasonOver && this.#queue.length === 0) {
        break;
      }
      if (this.#log === null) {
        await this.#wake();
        continue;
      }
      if (isSeasonOver) {
        await this.#changeSeason(this.#log, this.#state);
        continue;
      }
      const batch = this.#queue.splice(0, MAX_BATCH_SIZE);
      this.#inFlight = batch.length;
      await this.#process(batch, this.#log, this.#state);
      this.#inFlight = 0;
    }
    this.#isDraining = false;
    this.#sleepLater();
  }

  /** Closes the connection if nothing happens for a while. */
  #sleepLater(): void {
    clearTimeout(this.#idleTimer);
    const { databaseIdleMs, logger } = this.#options;
    const log = this.#log;
    if (databaseIdleMs === 0 || log === null) {
      return;
    }
    this.#idleTimer = setTimeout(() => {
      if (this.#log === log && this.#status === 'running' && !this.#isDraining) {
        this.#log = null;
        this.#status = 'asleep';
        this.#closed = log.close();
        logger.info('Closed the idle database connection');
      }
    }, databaseIdleMs);
  }

  /**
   * Connects again for the commands that wait. If that takes too long they are
   * refused, and the recovery goes on without them.
   */
  async #wake(): Promise<void> {
    const { databaseTimeoutMs, lockTimeoutMs, listener, logger } = this.#options;
    if (this.#status === 'asleep') {
      this.#status = 'waking';
    }
    const notice = setTimeout(() => {
      listener?.onWaking?.(true);
    }, WAKING_NOTICE_MS);
    const deadline = performance.now() + databaseTimeoutMs;
    try {
      await this.#closed;
      for (let backoff = MIN_BACKOFF_MS; ; backoff *= 2) {
        try {
          await this.#load(Math.min(lockTimeoutMs, databaseTimeoutMs));
          return;
        } catch (error) {
          if (isUnusable(error)) {
            this.#fail(error);
            return;
          }
          if (performance.now() + backoff > deadline) {
            this.#lose(error);
            return;
          }
          logger.warn({ err: error, retryInMs: backoff }, 'The database did not wake up yet');
          await sleep(backoff);
        }
      }
    } finally {
      clearTimeout(notice);
      listener?.onWaking?.(false);
    }
  }

  async #process(
    batch: readonly Submission[],
    log: CommandLog,
    state: ServerState,
  ): Promise<void> {
    const timestamp = Date.now();
    const entries: LogEntry[] = [];
    const newOrders = new Set<string>();
    const newTokens = new Set<string>();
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
      if (command.type === 'createAccount') {
        const { tokenHash } = command;
        if (newTokens.has(tokenHash) || state.findAccountId(tokenHash) !== null) {
          return { submission, entry: null };
        }
        newTokens.add(tokenHash);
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
    if (applied.length > 0 && this.#shownSequence !== null) {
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
    return (
      (this.#status === 'running' || this.#status === 'asleep') &&
      Date.now() >= this.#seasonDueAt()
    );
  }

  async #changeSeason(log: CommandLog, state: ServerState): Promise<void> {
    const { logger, demoCash, demoAsset } = this.#options;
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
    this.#showLost();
    this.#show(next);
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
    if (
      (this.#status !== 'running' && this.#status !== 'asleep') ||
      (seasonLengthMs === 0 && seasonMaxCommands === 0)
    ) {
      return; // The next connection starts to watch again.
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

  #show(state: ServerState): void {
    this.#shownSequence = state.exchange.lastSequence;
    this.#options.listener?.onReady(state);
  }

  #showLost(): void {
    if (this.#shownSequence !== null) {
      this.#shownSequence = null;
      this.#options.listener?.onLost();
    }
  }

  /** A failing listener must not affect commands, so it starts over instead. */
  #notify(applied: readonly AppliedCommand[], committedAt: number, state: ServerState): void {
    const { listener, logger } = this.#options;
    try {
      this.#shownSequence = state.exchange.lastSequence;
      listener?.onApplied(applied, committedAt);
    } catch (error) {
      logger.error({ err: error }, 'Publishing failed');
      this.#showLost();
      this.#show(state);
    }
  }

  #handleLogFailure(log: CommandLog, error: unknown): void {
    if (this.#log !== log) {
      return;
    }
    this.#log = null;
    log.abandon();
    if (this.#status === 'running' && !this.#isDraining) {
      this.#status = 'asleep';
      this.#options.logger.info('The idle database connection was closed');
      return;
    }
    this.#lose(error);
  }

  /** Refuses commands until the log can be used again. */
  #lose(error: unknown): void {
    this.#refuseQueue();
    this.#showLost();
    this.#options.logger.error({ err: error }, 'Lost the command log');
    if (['running', 'waking', 'resetting'].includes(this.#status)) {
      this.#status = 'recovering';
      this.#recovery = this.#recover();
    }
  }

  async #recover(): Promise<void> {
    let backoff = MIN_BACKOFF_MS;
    while (this.#status === 'recovering') {
      try {
        await this.#load(this.#options.lockTimeoutMs);
        return;
      } catch (error) {
        if (isUnusable(error)) {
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

  /**
   * Opens the log and brings the state up to its end. A state that is already in
   * memory continues where it stands, if the log confirms it. Otherwise it is rebuilt
   * from the first entry of the season.
   */
  async #load(lockTimeoutMs: number): Promise<void> {
    const { logger } = this.#options;
    const start = performance.now();
    const log = await CommandLog.open({ ...this.#options, lockTimeoutMs }, () => {
      if (this.#status === 'starting') {
        this.#status = 'standby';
        logger.info('Waiting for another instance to stop');
      }
    });
    let finished: SeasonRecord[];
    let state = this.#state;
    let isContinued: boolean;
    let commands = 0;
    try {
      isContinued = this.#isLoaded && (await log.contains(state));
      finished = await log.finishedSeasons(KEPT_SEASONS);
      if (!isContinued) {
        state = new ServerState(finished[0]);
      }
      for await (const entry of log.read(state.exchange.lastSequence)) {
        state.apply(entry);
        commands += 1;
      }
    } catch (error) {
      log.abandon();
      throw error;
    }

    this.#log = log;
    this.#state = state;
    this.#finishedSeasons = finished;
    if (!isContinued) {
      this.#loadedAt = Date.now();
    }
    this.#isLoaded = true;
    if (
      this.#status === 'recovering' ||
      this.#status === 'waking' ||
      STARTING.includes(this.#status)
    ) {
      this.#status = 'running';
    }
    // Whoever watched the same state all the time has missed nothing.
    if (!isContinued || this.#shownSequence !== state.exchange.lastSequence) {
      this.#showLost();
      this.#show(state);
    }
    log.onLoss((error) => {
      this.#handleLogFailure(log, error);
    });
    logger.info(
      {
        season: state.seasonNumber,
        commands,
        durationMs: Math.round(performance.now() - start),
      },
      isContinued ? 'Continued with the command log' : 'Rebuilt state from the command log',
    );
    void this.#deleteOldEntries(log);
    this.#watchSeason();
    this.#sleepLater();
  }

  #fail(error: unknown): void {
    this.#status = 'failed';
    this.#log?.abandon();
    this.#log = null;
    this.#refuseQueue();
    this.#showLost();
    this.#options.onFatal(error);
  }

  #refuseQueue(): void {
    for (const submission of this.#queue.splice(0)) {
      submission.reject(unavailable());
    }
  }
}

/** True if connecting again cannot help. */
const isUnusable = (error: unknown) =>
  error instanceof CorruptLogError || error instanceof InvariantError;

/** Answers an order whose client order ID, or an account whose token, is already taken. */
function answerRepeat({ command, resolve, reject }: Submission, state: ServerState): void {
  if (command.type === 'createAccount') {
    const accountId = state.findAccountId(command.tokenHash);
    const account = accountId === null ? null : state.exchange.account(accountId);
    if (account === null) {
      reject(unavailable()); // The first one of this batch was refused.
    } else {
      resolve({ outcome: { type: 'accountCreated', account }, replayed: true });
    }
    return;
  }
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
