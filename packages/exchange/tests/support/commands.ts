import type { Side } from '@tickforge/engine';
import {
  Exchange,
  type ExchangeCommand,
  type OrderType,
  type Outcome,
  type Placement,
  type PlaceOrderCommand,
} from '../../src/index.ts';

export const createAccount = (cash: number, asset: number): ExchangeCommand => ({
  type: 'createAccount',
  cash,
  asset,
});

export const placeOrder = (
  accountId: number,
  clientOrderId: string,
  orderType: OrderType,
  side: Side,
  price: number | null,
  quantity: number,
): PlaceOrderCommand => ({
  type: 'placeOrder',
  accountId,
  clientOrderId,
  orderType,
  side,
  price,
  quantity,
});

export const cancelOrder = (accountId: number, orderId: number): ExchangeCommand => ({
  type: 'cancelOrder',
  accountId,
  orderId,
});

/** Feeds commands to an exchange, numbering them and generating order IDs. */
export class Session {
  readonly exchange: Exchange;

  constructor(exchange = new Exchange()) {
    this.exchange = exchange;
  }

  apply(command: ExchangeCommand): Outcome {
    const sequence = this.exchange.lastSequence + 1;
    return this.exchange.apply({ sequence, timestamp: sequence * 10, command });
  }

  open(cash: number, asset: number): number {
    const outcome = this.apply(createAccount(cash, asset));
    if (outcome.type !== 'accountCreated') {
      throw new Error(`Account was not created: ${JSON.stringify(outcome)}`);
    }
    return outcome.account.accountId;
  }

  place(
    accountId: number,
    orderType: OrderType,
    side: Side,
    price: number | null,
    quantity: number,
    clientOrderId = `order-${this.exchange.lastSequence + 1}`,
  ): Placement {
    const outcome = this.apply(
      placeOrder(accountId, clientOrderId, orderType, side, price, quantity),
    );
    if (outcome.type !== 'orderPlaced') {
      throw new Error(`Order was not placed: ${JSON.stringify(outcome)}`);
    }
    return outcome.placement;
  }

  /** `[cash available, cash reserved, asset available, asset reserved]` */
  balances(accountId: number): number[] {
    const account = this.exchange.account(accountId);
    return account === null
      ? []
      : [
          account.cash.available,
          account.cash.reserved,
          account.asset.available,
          account.asset.reserved,
        ];
  }
}

export function rejectionCode(outcome: Outcome): string | null {
  if (outcome.type === 'rejected') {
    return outcome.rejection.code;
  }
  return outcome.type === 'orderPlaced' ? (outcome.placement.rejection?.code ?? null) : null;
}
