import type { Side } from '@tickforge/engine';
import type { AccountView, OpenOrder, Placement } from './types.ts';

export interface MutableBalance {
  available: number;
  reserved: number;
}

export interface Account {
  readonly id: number;
  readonly cash: MutableBalance;
  readonly asset: MutableBalance;
  /** Resting orders by ID, oldest first. */
  readonly openOrders: Map<number, Order>;
  /** Every remembered order entry by client order ID. */
  readonly placements: Map<string, Placement>;
}

/** An accepted order. Closed orders are kept so that they can be recognised. */
export interface Order {
  readonly id: number;
  readonly account: Account;
  readonly clientOrderId: string;
  readonly side: Side;
  /** Price at which cash is reserved, or `null` for market orders. */
  readonly price: number | null;
  readonly quantity: number;
  remaining: number;
}

export function viewAccount({ id, cash, asset }: Account): AccountView {
  return { accountId: id, cash: { ...cash }, asset: { ...asset } };
}

export function viewOpenOrder(order: Order & { readonly price: number }): OpenOrder {
  return {
    orderId: order.id,
    clientOrderId: order.clientOrderId,
    side: order.side,
    price: order.price,
    quantity: order.quantity,
    remainingQuantity: order.remaining,
  };
}

/** Moves funds from available to reserved. The caller checks the balance. */
export function reserve(balance: MutableBalance, amount: number): void {
  balance.available -= amount;
  balance.reserved += amount;
}

export function release(balance: MutableBalance, amount: number): void {
  balance.reserved -= amount;
  balance.available += amount;
}
