import type { HttpClient, OrderRequest } from '@tickforge/client';
import { Slice } from '../lib/slice.ts';
import { loadPendingOrder, savePendingOrder } from '../lib/storage.ts';
import { newClientOrderId, submitOrder, type Submission } from '../lib/submit-order.ts';

export interface DeskState {
  /** `unknown` means that an answer is missing and the order is sent again. */
  readonly phase: 'idle' | 'sending' | 'unknown';
  /** Order in progress, or the one that `submission` belongs to. */
  readonly order: OrderRequest | null;
  readonly submission: Submission | null;
}

const IDLE: DeskState = { phase: 'idle', order: null, submission: null };

/**
 * Places one order at a time and keeps asking until its outcome is certain, also
 * after a change of the screen or a reload of the page.
 */
export class OrderDesk {
  readonly state = new Slice<DeskState>(IDLE);
  readonly #http: HttpClient;
  readonly #onUnauthorized: () => void;
  readonly #seasonNumber: () => number | null;
  #abort = new AbortController();

  constructor(
    http: HttpClient,
    onUnauthorized: () => void,
    seasonNumber: () => number | null,
  ) {
    this.#http = http;
    this.#seasonNumber = seasonNumber;
    this.#onUnauthorized = onUnauthorized;
  }

  /** Returns false if another order is still in progress. */
  submit(order: Omit<OrderRequest, 'clientOrderId' | 'season'>): boolean {
    if (this.state.latest.phase !== 'idle') {
      return false;
    }
    const season = this.#seasonNumber();
    void this.#run(
      { ...order, clientOrderId: newClientOrderId(), ...(season !== null && { season }) },
      'sending',
    );
    return true;
  }

  /** Continues with an order from before the page was reloaded. */
  resume(): void {
    this.#abort = new AbortController();
    const order = loadPendingOrder();
    if (order !== null) {
      void this.#run(order, 'unknown');
    }
  }

  close(): void {
    this.#abort.abort();
    this.state.set(IDLE);
  }

  clearResult(): void {
    if (this.state.latest.phase === 'idle' && this.state.latest.submission !== null) {
      this.state.set(IDLE);
    }
  }

  /**
   * For a new season, in which accepted orders do not exist any more. A refusal
   * stays, because it may explain just that.
   */
  clearAccepted(): void {
    if (this.state.latest.submission?.type === 'accepted') {
      this.clearResult();
    }
  }

  async #run(order: OrderRequest, phase: 'sending' | 'unknown'): Promise<void> {
    const { signal } = this.#abort;
    // Saved first, so that a reload at any moment cannot forget the ID.
    savePendingOrder(order);
    this.state.set({ phase, order, submission: null });
    let submission: Submission;
    try {
      submission = await submitOrder(this.#http, order, {
        signal,
        onUnknown: () => {
          this.state.set({ phase: 'unknown', order, submission: null });
        },
      });
    } catch (error) {
      if (signal.aborted) {
        return;
      }
      throw error;
    }
    if (signal.aborted) {
      return;
    }
    savePendingOrder(null);
    this.state.set({ phase: 'idle', order, submission });
    if (submission.type === 'refused' && submission.status === 401) {
      this.#onUnauthorized();
    }
  }
}
