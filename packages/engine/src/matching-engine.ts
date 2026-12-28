import { BookSide } from './book-side.ts';
import type { EngineError } from './errors.ts';
import type { RestingOrder } from './price-level.ts';
import type {
  CancelCommand,
  Command,
  Depth,
  EngineEvent,
  EngineSnapshot,
  MakerCheck,
  OrderCommand,
  RestingOrderView,
  Side,
} from './types.ts';
import { engineError, isValidOrderId, validateCommand } from './validation.ts';

/**
 * Single-symbol limit order book with price-time priority.
 *
 * State depends only on the sequence of submitted commands. The class reads no
 * clock, uses no randomness and performs no I/O.
 *
 * Complexity, with L price levels on a side and M makers matched:
 *
 * - add: O(log L)
 * - match: O(1) per maker, plus O(log L) for each level it empties
 * - cancel: O(1), plus O(log L) if it empties the level
 * - best bid or ask: O(1)
 * - depth of N levels: O(N + log L)
 */
export class MatchingEngine {
  readonly #bids = new BookSide('buy');
  readonly #asks = new BookSide('sell');
  readonly #openOrders = new Map<number, RestingOrder>();
  #lastSequence = 0;
  #lastOrderId = 0;

  /**
   * Applies one command and returns its events in order. Invalid commands yield
   * a single `rejected` event and leave the book unchanged.
   *
   * Matching stops at the first resting order that `mayTradeWith` refuses, and
   * the remainder is cancelled. It cannot rest, as it would cross the book.
   */
  submit(command: Command, mayTradeWith?: MakerCheck): EngineEvent[] {
    const error = validateCommand(command);
    if (error !== null) {
      return [this.#reject(command, error)];
    }
    return command.type === 'cancel' ? this.#cancel(command) : this.#place(command, mayTradeWith);
  }

  get openOrderCount(): number {
    return this.#openOrders.size;
  }

  bestBid(): number | null {
    return this.#bids.best?.price ?? null;
  }

  bestAsk(): number | null {
    return this.#asks.best?.price ?? null;
  }

  /**
   * Visits the resting orders of one side lazily, in the order in which they
   * would be matched. Do not submit commands while iterating.
   */
  orders(side: Side): Iterable<RestingOrderView> {
    return (side === 'buy' ? this.#bids : this.#asks).orders();
  }

  /** Aggregated quantities for up to `maxLevels` prices per side. */
  depth(maxLevels = Number.POSITIVE_INFINITY): Depth {
    return { bids: this.#bids.depth(maxLevels), asks: this.#asks.depth(maxLevels) };
  }

  /** Copies the complete state. O(open orders). */
  snapshot(): EngineSnapshot {
    return {
      lastSequence: this.#lastSequence,
      lastOrderId: this.#lastOrderId,
      bids: this.#bids.snapshot(),
      asks: this.#asks.snapshot(),
    };
  }

  #place(command: OrderCommand, mayTradeWith: MakerCheck | undefined): EngineEvent[] {
    const { type, orderId, side, quantity } = command;
    if (orderId <= this.#lastOrderId) {
      return [
        this.#reject(
          command,
          engineError(
            'ORDER_ID_NOT_INCREASING',
            `Order ID must be greater than ${this.#lastOrderId}`,
          ),
        ),
      ];
    }
    this.#lastOrderId = orderId;

    const price = command.type === 'market' ? null : command.price;
    const events: EngineEvent[] = [
      {
        type: 'accepted',
        sequence: this.#nextSequence(),
        orderId,
        orderType: type,
        side,
        price,
        quantity,
      },
    ];

    const { remaining, isRefused } = this.#match(command, price, mayTradeWith, events);
    if (remaining === 0) {
      return events;
    }

    if (command.type === 'limit' && !isRefused) {
      const own = side === 'buy' ? this.#bids : this.#asks;
      this.#openOrders.set(orderId, own.append(orderId, command.price, remaining));
      events.push({
        type: 'rested',
        sequence: this.#nextSequence(),
        orderId,
        side,
        price: command.price,
        quantity: remaining,
      });
    } else {
      events.push({
        type: 'cancelled',
        sequence: this.#nextSequence(),
        orderId,
        side,
        quantity: remaining,
        reason: isRefused ? 'refusedMaker' : 'unfilled',
      });
    }
    return events;
  }

  /** Trades against the opposite side until nothing is left to trade. */
  #match(
    { orderId: takerOrderId, side: takerSide, quantity }: OrderCommand,
    limit: number | null,
    mayTradeWith: MakerCheck | undefined,
    events: EngineEvent[],
  ): { readonly remaining: number; readonly isRefused: boolean } {
    const opposite = takerSide === 'buy' ? this.#asks : this.#bids;
    let remaining = quantity;

    while (remaining > 0) {
      const level = opposite.best;
      if (level === null) {
        break;
      }
      const { price, head: maker } = level;
      if (limit !== null && (takerSide === 'buy' ? price > limit : price < limit)) {
        break;
      }
      if (maker === null) {
        throw new Error(`Invariant violated: empty price level ${price}`);
      }
      if (mayTradeWith?.(maker.id) === false) {
        return { remaining, isRefused: true };
      }

      const traded = Math.min(remaining, maker.remaining);
      remaining -= traded;
      opposite.reduce(maker, traded);
      if (maker.remaining === 0) {
        opposite.remove(maker);
        this.#openOrders.delete(maker.id);
      }
      events.push({
        type: 'trade',
        sequence: this.#nextSequence(),
        price,
        quantity: traded,
        makerOrderId: maker.id,
        takerOrderId,
        takerSide,
        makerRemaining: maker.remaining,
        takerRemaining: remaining,
      });
    }
    return { remaining, isRefused: false };
  }

  #cancel(command: CancelCommand): EngineEvent[] {
    const { orderId } = command;
    const order = this.#openOrders.get(orderId);
    if (order === undefined) {
      return [
        this.#reject(command, engineError('ORDER_NOT_FOUND', `Order ${orderId} is not open`)),
      ];
    }
    this.#openOrders.delete(orderId);
    (order.side === 'buy' ? this.#bids : this.#asks).remove(order);
    return [
      {
        type: 'cancelled',
        sequence: this.#nextSequence(),
        orderId,
        side: order.side,
        quantity: order.remaining,
        reason: 'requested',
      },
    ];
  }

  #reject(command: unknown, error: EngineError): EngineEvent {
    const orderId = (command as { readonly orderId?: unknown } | null | undefined)?.orderId;
    return {
      type: 'rejected',
      sequence: this.#nextSequence(),
      orderId: isValidOrderId(orderId) ? orderId : null,
      error,
    };
  }

  #nextSequence(): number {
    this.#lastSequence += 1;
    return this.#lastSequence;
  }
}
