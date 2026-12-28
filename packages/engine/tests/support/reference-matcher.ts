import type {
  Command,
  EngineErrorCode,
  EngineEvent,
  EngineSnapshot,
  LevelSnapshot,
  MakerCheck,
  OrderCommand,
  Side,
} from '../../src/index.ts';

type WithoutSequence<T> = T extends unknown ? Omit<T, 'sequence'> : never;

interface OpenOrder {
  readonly orderId: number;
  readonly side: Side;
  readonly price: number;
  remaining: number;
}

/**
 * Deliberately naive matcher used as a test oracle. Open orders sit in one
 * array in arrival order, and every step is a full scan. It shares no logic
 * with the engine, only its types.
 */
export class ReferenceMatcher {
  #orders: OpenOrder[] = [];
  #lastSequence = 0;
  #lastOrderId = 0;

  submit(command: Command, mayTradeWith: MakerCheck = () => true): EngineEvent[] {
    return this.#apply(command, mayTradeWith).map((event) => {
      this.#lastSequence += 1;
      return { ...event, sequence: this.#lastSequence };
    });
  }

  snapshot(): EngineSnapshot {
    return {
      lastSequence: this.#lastSequence,
      lastOrderId: this.#lastOrderId,
      bids: this.#levels('buy').sort((a, b) => b.price - a.price),
      asks: this.#levels('sell').sort((a, b) => a.price - b.price),
    };
  }

  #apply(command: Command, mayTradeWith: MakerCheck): WithoutSequence<EngineEvent>[] {
    const { orderId } = command;
    if (!(Number.isInteger(orderId) && orderId > 0)) {
      return [rejection(null, 'INVALID_ORDER_ID')];
    }

    if (command.type === 'cancel') {
      const order = this.#orders.find((candidate) => candidate.orderId === orderId);
      if (order === undefined) {
        return [rejection(orderId, 'ORDER_NOT_FOUND')];
      }
      this.#orders = this.#orders.filter((candidate) => candidate !== order);
      const { side, remaining } = order;
      return [{ type: 'cancelled', orderId, side, quantity: remaining, reason: 'requested' }];
    }

    const { type, side, quantity } = command;
    if (type !== 'market' && !(Number.isInteger(command.price) && command.price > 0)) {
      return [rejection(orderId, 'INVALID_PRICE')];
    }
    if (!(Number.isInteger(quantity) && quantity > 0)) {
      return [rejection(orderId, 'INVALID_QUANTITY')];
    }
    if (orderId <= this.#lastOrderId) {
      return [rejection(orderId, 'ORDER_ID_NOT_INCREASING')];
    }
    this.#lastOrderId = orderId;

    const price = type === 'market' ? null : command.price;
    const events: WithoutSequence<EngineEvent>[] = [
      { type: 'accepted', orderId, orderType: type, side, price, quantity },
    ];

    let remaining = quantity;
    while (remaining > 0) {
      const maker = this.#nextMaker(command);
      if (maker === undefined) {
        break;
      }
      if (!mayTradeWith(maker.orderId)) {
        events.push({
          type: 'cancelled',
          orderId,
          side,
          quantity: remaining,
          reason: 'refusedMaker',
        });
        return events;
      }
      const traded = Math.min(remaining, maker.remaining);
      remaining -= traded;
      maker.remaining -= traded;
      this.#orders = this.#orders.filter((order) => order.remaining > 0);
      events.push({
        type: 'trade',
        price: maker.price,
        quantity: traded,
        makerOrderId: maker.orderId,
        takerOrderId: orderId,
        takerSide: side,
        makerRemaining: maker.remaining,
        takerRemaining: remaining,
      });
    }

    if (remaining > 0 && type === 'limit') {
      this.#orders.push({ orderId, side, price: command.price, remaining });
      events.push({ type: 'rested', orderId, side, price: command.price, quantity: remaining });
    } else if (remaining > 0) {
      events.push({ type: 'cancelled', orderId, side, quantity: remaining, reason: 'unfilled' });
    }
    return events;
  }

  /** Best-priced eligible order; the earliest arrival wins ties. */
  #nextMaker(taker: OrderCommand): OpenOrder | undefined {
    let best: OpenOrder | undefined;
    for (const order of this.#orders) {
      if (order.side === taker.side) {
        continue;
      }
      const buying = taker.side === 'buy';
      if (taker.type !== 'market') {
        const acceptable = buying ? order.price <= taker.price : order.price >= taker.price;
        if (!acceptable) {
          continue;
        }
      }
      if (
        best === undefined ||
        (buying ? order.price < best.price : order.price > best.price)
      ) {
        best = order;
      }
    }
    return best;
  }

  #levels(side: Side): LevelSnapshot[] {
    const orders = this.#orders.filter((order) => order.side === side);
    return [...new Set(orders.map((order) => order.price))].map((price) => ({
      price,
      orders: orders
        .filter((order) => order.price === price)
        .map(({ orderId, remaining }) => ({ orderId, remaining })),
    }));
  }
}

function rejection(
  orderId: number | null,
  code: EngineErrorCode,
): WithoutSequence<EngineEvent> {
  return { type: 'rejected', orderId, error: { code, message: '' } };
}
