import type { Side } from '@tickforge/engine';
import type { AccountView, ExchangeCommand } from '../../src/index.ts';

interface Holder {
  readonly id: number;
  cash: number;
  asset: number;
  readonly usedIds: Set<string>;
}

interface Resting {
  readonly id: number;
  readonly holder: Holder;
  readonly side: Side;
  readonly price: number;
  remaining: number;
}

/**
 * Deliberately simple model used to check the real exchange. It stores only
 * total balances and derives every reservation from the open orders.
 */
export class ReferenceExchange {
  readonly #holders = new Map<number, Holder>();
  #open: Resting[] = [];

  apply(sequence: number, command: ExchangeCommand): void {
    if (command.type === 'createAccount') {
      this.#holders.set(sequence, {
        id: sequence,
        cash: command.cash,
        asset: command.asset,
        usedIds: new Set(),
      });
      return;
    }
    if (command.type === 'cancelOrder') {
      this.#open = this.#open.filter(
        (order) => order.id !== command.orderId || order.holder.id !== command.accountId,
      );
      return;
    }

    const holder = this.#holders.get(command.accountId);
    if (holder === undefined || holder.usedIds.has(command.clientOrderId)) {
      return;
    }
    holder.usedIds.add(command.clientOrderId);

    const { side, price, quantity } = command;
    const matching = this.#matching(side, price);
    const ownOrder =
      command.allowSelfTrade === true ? -1 : matching.findIndex((maker) => maker.holder === holder);
    const makers = ownOrder === -1 ? matching : matching.slice(0, ownOrder);
    const { cash, asset } = this.view(holder);
    if (side === 'sell' ? quantity > asset.available : this.#cost(command, makers) > cash.available) {
      return;
    }

    let remaining = quantity;
    for (const maker of makers) {
      const traded = Math.min(remaining, maker.remaining);
      const [buyer, seller] =
        side === 'buy' ? [holder, maker.holder] : [maker.holder, holder];
      buyer.cash -= maker.price * traded;
      seller.cash += maker.price * traded;
      seller.asset -= traded;
      buyer.asset += traded;
      maker.remaining -= traded;
      remaining -= traded;
    }
    this.#open = this.#open.filter((order) => order.remaining > 0);
    if (remaining > 0 && ownOrder === -1 && command.orderType === 'limit' && price !== null) {
      this.#open.push({ id: sequence, holder, side, price, remaining });
    }
  }

  accounts(): AccountView[] {
    return Array.from(this.#holders.values(), (holder) => this.view(holder));
  }

  openOrders(accountId: number): [orderId: number, remaining: number][] {
    return this.#open
      .filter((order) => order.holder.id === accountId)
      .map((order) => [order.id, order.remaining]);
  }

  view(holder: Holder): AccountView {
    const own = this.#open.filter((order) => order.holder === holder);
    const sum = (side: Side, value: (order: Resting) => number) =>
      own.filter((order) => order.side === side).reduce((total, order) => total + value(order), 0);
    const cash = sum('buy', (order) => order.price * order.remaining);
    const asset = sum('sell', (order) => order.remaining);
    return {
      accountId: holder.id,
      cash: { available: holder.cash - cash, reserved: cash },
      asset: { available: holder.asset - asset, reserved: asset },
    };
  }

  #cost(order: { price: number | null; quantity: number }, makers: readonly Resting[]): number {
    if (order.price !== null) {
      return order.price * order.quantity;
    }
    let cost = 0;
    let remaining = order.quantity;
    for (const maker of makers) {
      const traded = Math.min(remaining, maker.remaining);
      cost += maker.price * traded;
      remaining -= traded;
    }
    return cost;
  }

  /** Opposite orders the price allows, in price-time priority. */
  #matching(side: Side, price: number | null): Resting[] {
    const direction = side === 'buy' ? 1 : -1;
    return this.#open
      .filter((order) => order.side !== side)
      .filter((order) => price === null || direction * (price - order.price) >= 0)
      .sort((a, b) => direction * (a.price - b.price) || a.id - b.id);
  }
}
