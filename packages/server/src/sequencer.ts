import { setTimeout as sleep } from 'node:timers/promises';
import {
  InvariantError,
  type Outcome,
  type Placement,
  type PlaceOrderCommand,
} from '@tickforge/exchange';
import { CommandLog, type CommandLogOptions } from './database/command-log.ts';
import { clientOrderIdConflict, outcomeUnknown, queueFull, unavailable } from './errors.ts';
import { CorruptLogError, type LogCommand, type LogEntry } from './log-format.ts';
import { ServerState } from './state.ts';

const MAX_BATCH_SIZE = 1_000;
const MIN_BACKOFF_MS = 50;
const MAX_BACKOFF_MS = 5_000;

export type SequencerStatus = 'running' | 'recovering' | 'stopping' | 'stopped' | 'failed';

export interface SequencerOptions extends CommandLogOptions {
  readonly maxQueue: number;
  /** Called when the state cannot be rebuilt and the process should exit. */
  readonly onFatal: (error: unknown) => void;
}

export interface SubmitResult {
  readonly outcome: Outcome;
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
 */
export class Sequencer {
  readonly #options: SequencerOptions;
  readonly #abortBackoff = new AbortController();
  #status: SequencerStatus = 'running';
  #log: CommandLog | null = null;
  #state = new ServerState();
  #queue: Submission[] = [];
  #inFlight = 0;
  #draining: Promise<void> | null = null;
  #recovery: Promise<void> | null = null;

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
    if (this.#status !== 'running' && this.#status !== 'stopping') {
      throw unavailable();
    }
    return this.#state;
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
      this.#draining ??= this.#drain();
    });
  }

  /** Refuses new commands. Those already accepted are still completed. */
  stopAccepting(): void {
    if (this.#status === 'running' || this.#status === 'recovering') {
      this.#status = 'stopping';
      this.#abortBackoff.abort();
    }
  }

  async close(): Promise<void> {
    this.stopAccepting();
    await this.#recovery;
    await this.#draining;
    await this.#log?.close();
    this.#log = null;
    if (this.#status === 'stopping') {
      this.#status = 'stopped';
    }
  }

  async #drain(): Promise<void> {
    while (this.#queue.length > 0 && this.#log !== null) {
      const batch = this.#queue.splice(0, MAX_BATCH_SIZE);
      this.#inFlight = batch.length;
      await this.#process(batch, this.#log, this.#state);
      this.#inFlight = 0;
    }
    this.#draining = null;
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

    try {
      for (const { submission, entry } of planned) {
        if (entry === null) {
          answerRepeat(submission, state);
        } else {
          submission.resolve({ outcome: state.apply(entry), replayed: false });
        }
      }
    } catch (error) {
      // Already answered submissions ignore this.
      for (const submission of batch) {
        submission.reject(outcomeUnknown());
      }
      this.#fail(error);
    }
  }

  #handleLogFailure(log: CommandLog, error: unknown): void {
    if (this.#log !== log) {
      return;
    }
    this.#log = null;
    log.abandon();
    this.#refuseQueue();
    this.#options.logger.error({ err: error }, 'Lost the command log');
    if (this.#status === 'running') {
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

  /** Opens the log and rebuilds the state from its first entry. */
  async #load(): Promise<void> {
    const start = performance.now();
    const log = await CommandLog.open(this.#options);
    const state = new ServerState();
    try {
      for await (const entry of log.read()) {
        state.apply(entry);
      }
    } catch (error) {
      log.abandon();
      throw error;
    }

    this.#log = log;
    this.#state = state;
    if (this.#status === 'recovering') {
      this.#status = 'running';
    }
    log.onLoss((error) => {
      this.#handleLogFailure(log, error);
    });
    this.#options.logger.info(
      { commands: state.exchange.lastSequence, durationMs: Math.round(performance.now() - start) },
      'Rebuilt state from the command log',
    );
  }

  #fail(error: unknown): void {
    this.#status = 'failed';
    this.#log?.abandon();
    this.#log = null;
    this.#refuseQueue();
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
    resolve({ outcome: { type: 'orderPlaced', placement }, replayed: true });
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
