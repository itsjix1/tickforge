import { MatchingEngine, type Depth, type MakerCheck, type TradeEvent } from '@tickforge/engine';
import {
  release,
  reserve,
  viewAccount,
  viewOpenOrder,
  type Account,
  type Order,
} from './account.ts';
import { InvariantError, rejection, type Rejection, type RejectionCode } from './errors.ts';
import type {
  AccountView,
  CancelOrderCommand,
  CreateAccountCommand,
  ExchangeSnapshot,
  Execution,
  OpenOrder,
  OrderView,
  Outcome,
  Placement,
  PlaceOrderCommand,
  SequencedCommand,
  Trade,
} from './types.ts';
import { isAmount, validateOrder } from './validation.ts';

/** Number of trades kept for `recentTrades`. */
export const MAX_RECENT_TRADES = 1_000;

export interface ExchangeLimits {
  readonly maxAccounts: number;
  /** Accepted orders over the lifetime of the exchange, open or closed. */
  readonly maxOrders: number;
}

/**
 * A JavaScript Map throws beyond 2^24 entries. Rejecting earlier keeps a logged
 * command from ever failing to apply. Changing these values changes how old
 * logs replay.
 */
const DEFAULT_LIMITS: ExchangeLimits = { maxAccounts: 1_000_000, maxOrders: 16_000_000 };

/** Where the numbers of an earlier exchange ended. New ones continue from there. */
export interface ExchangeOrigin {
  readonly lastSequence: number;
  readonly lastTradeId: number;
}

const BEGINNING: ExchangeOrigin = { lastSequence: 0, lastTradeId: 0 };

/**
 * Accounts and settlement around the matching engine, for one cash/asset pair.
 *
 * State depends only on the sequence of applied commands. The class reads no
 * clock, uses no randomness and performs no I/O.
 *
 * Every balance is a safe integer: balances are never negative and their sum
 * equals the issued supply, which is itself kept within the safe range.
 *
 * An account cannot trade with itself. If an order would match a resting order of
 * its own account, the rest of it is cancelled and the resting order stays. The
 * exception are commands with `allowSelfTrade`. There the account pays itself, so
 * its totals do not change and the reservations of both orders are consumed.
 */
export class Exchange {
  readonly #limits: ExchangeLimits;
  readonly #engine = new MatchingEngine();
  readonly #accounts = new Map<number, Account>();
  readonly #orders = new Map<number, Order>();
  readonly #trades: Trade[] = [];
  readonly #firstSequence: number;
  #lastSequence: number;
  #lastTradeId: number;
  #cashSupply = 0;
  #assetSupply = 0;

  constructor(limits: ExchangeLimits = DEFAULT_LIMITS, origin: ExchangeOrigin = BEGINNING) {
    this.#limits = limits;
    this.#firstSequence = origin.lastSequence + 1;
    this.#lastSequence = origin.lastSequence;
    this.#lastTradeId = origin.lastTradeId;
  }

  get lastSequence(): number {
    return this.#lastSequence;
  }

  /** Trades are numbered consecutively, from 1 unless there was an earlier exchange. */
  get lastTradeId(): number {
    return this.#lastTradeId;
  }

  /**
   * Applies the next command of the log. Commands that break a rule are
   * rejected and change no balance and no order.
   *
   * @throws {InvariantError} if the sequence has a gap or the state is
   * inconsistent. The instance must then be discarded.
   */
  apply({ sequence, timestamp, command }: SequencedCommand): Outcome {
    this.skip(sequence);

    switch (command.type) {
      case 'createAccount':
        return this.#createAccount(sequence, command);
      case 'placeOrder':
        return this.#placeOrder(sequence, timestamp, command);
      case 'cancelOrder':
        return this.#cancelOrder(command);
      default:
        return reject('INVALID_COMMAND', 'Unknown command type');
    }
  }

  /**
   * Uses up the next sequence number without a command, for entries of the log
   * that concern only the program around the exchange.
   *
   * @throws {InvariantError} if the sequence has a gap.
   */
  skip(sequence: number): void {
    if (sequence !== this.#lastSequence + 1) {
      throw new InvariantError(`Expected sequence ${this.#lastSequence + 1}, got ${sequence}`);
    }
    this.#lastSequence = sequence;
  }

  account(accountId: number): AccountView | null {
    const account = this.#accounts.get(accountId);
    return account === undefined ? null : viewAccount(account);
  }

  /** An order that was accepted at some point, or `null`. */
  order(orderId: number): OrderView | null {
    const order = this.#orders.get(orderId);
    return order === undefined
      ? null
      : {
          orderId,
          accountId: order.account.id,
          clientOrderId: order.clientOrderId,
          side: order.side,
          price: order.price,
          quantity: order.quantity,
          remainingQuantity: order.remaining,
        };
  }

  /** An account's resting orders with an ID above `afterOrderId`, oldest first. */
  openOrders(accountId: number, limit: number, afterOrderId = 0): OpenOrder[] {
    const result: OpenOrder[] = [];
    for (const order of this.#accounts.get(accountId)?.openOrders.values() ?? []) {
      if (result.length >= limit) {
        break;
      }
      if (order.id > afterOrderId && isPriced(order)) {
        result.push(viewOpenOrder(order));
      }
    }
    return result;
  }

  /** The original result of an order entry, or `null` if the ID is unused. */
  findPlacement(accountId: number, clientOrderId: string): Placement | null {
    return this.#accounts.get(accountId)?.placements.get(clientOrderId) ?? null;
  }

  depth(maxLevels: number): Depth {
    return this.#engine.depth(maxLevels);
  }

  /** Newest first, up to `MAX_RECENT_TRADES`. */
  recentTrades(limit: number): Trade[] {
    const count = Math.min(limit, MAX_RECENT_TRADES);
    return count <= 0 ? [] : this.#trades.slice(-count).reverse();
  }

  /** Copies the complete state. O(accounts + orders). */
  snapshot(): ExchangeSnapshot {
    return {
      lastSequence: this.#lastSequence,
      lastTradeId: this.#lastTradeId,
      cashSupply: this.#cashSupply,
      assetSupply: this.#assetSupply,
      orderCount: this.#orders.size,
      accounts: Array.from(this.#accounts.values(), (account) => ({
        ...viewAccount(account),
        openOrders: this.openOrders(account.id, Number.POSITIVE_INFINITY),
        placements: [...account.placements.values()],
      })),
      recentTrades: this.recentTrades(MAX_RECENT_TRADES),
      engine: this.#engine.snapshot(),
    };
  }

  #createAccount(sequence: number, command: CreateAccountCommand): Outcome {
    const { cash, asset, accountId = sequence } = command;
    if (accountId !== sequence && !this.#isEarlierAccountId(accountId)) {
      return reject('INVALID_COMMAND', 'Only an unused ID from before can be kept');
    }
    if (!isAmount(cash) || !isAmount(asset)) {
      return reject('INVALID_AMOUNT', 'Opening balances must be non-negative safe integers');
    }
    if (this.#accounts.size >= this.#limits.maxAccounts) {
      return reject('CAPACITY_REACHED', 'The exchange cannot hold more accounts');
    }
    if (
      cash > Number.MAX_SAFE_INTEGER - this.#cashSupply ||
      asset > Number.MAX_SAFE_INTEGER - this.#assetSupply
    ) {
      return reject('SUPPLY_EXCEEDED', 'Opening balances would exceed the maximum supply');
    }
    this.#cashSupply += cash;
    this.#assetSupply += asset;
    const account: Account = {
      id: accountId,
      cash: { available: cash, reserved: 0 },
      asset: { available: asset, reserved: 0 },
      openOrders: new Map(),
      placements: new Map(),
    };
    this.#accounts.set(accountId, account);
    return { type: 'accountCreated', account: viewAccount(account) };
  }

  /** Such an ID can never be the sequence number of a command of this exchange. */
  #isEarlierAccountId(accountId: number): boolean {
    return (
      Number.isSafeInteger(accountId) &&
      accountId > 0 &&
      accountId < this.#firstSequence &&
      !this.#accounts.has(accountId)
    );
  }

  #placeOrder(orderId: number, timestamp: number, command: PlaceOrderCommand): Outcome {
    const account = this.#accounts.get(command.accountId);
    if (account === undefined) {
      return reject('ACCOUNT_NOT_FOUND', `Account ${command.accountId} does not exist`);
    }
    const invalid = validateOrder(command);
    if (invalid !== null && invalid.code !== 'NOTIONAL_TOO_LARGE') {
      return { type: 'rejected', rejection: invalid };
    }
    if (account.placements.has(command.clientOrderId)) {
      return reject('DUPLICATE_CLIENT_ORDER_ID', 'Client order ID was already used');
    }
    if (this.#orders.size >= this.#limits.maxOrders) {
      return reject('CAPACITY_REACHED', 'The exchange cannot hold more orders');
    }

    // From here on the result is remembered, including business rejections.
    const refusal = invalid ?? this.#reserveFunds(account, command);
    const { status, cancelReason, executions }: ExecutionResult =
      refusal === null
        ? this.#execute(orderId, timestamp, account, command)
        : { status: 'rejected' as const, executions: [] };
    const placement: Placement = {
      ...describePlacement(orderId, command, status, executions, refusal),
      ...(cancelReason !== undefined && { cancelReason }),
    };
    account.placements.set(command.clientOrderId, placement);
    return { type: 'orderPlaced', placement, executions };
  }

  /** Reserves the most the order can cost, or explains why it cannot. */
  #reserveFunds(account: Account, command: PlaceOrderCommand): Rejection | null {
    const { side, price, quantity } = command;
    if (side === 'sell') {
      if (quantity > account.asset.available) {
        return rejection('INSUFFICIENT_ASSET', 'Quantity exceeds the available asset balance');
      }
      reserve(account.asset, quantity);
      return null;
    }
    const cost =
      price === null
        ? this.#marketBuyCost(account, command)
        : price * quantity;
    if (cost > account.cash.available) {
      return rejection('INSUFFICIENT_CASH', 'Order cost exceeds the available cash balance');
    }
    reserve(account.cash, cost);
    return null;
  }

  /**
   * Exact cost of filling as much of the order as the book offers. Stops once the
   * account cannot pay, which also keeps the sum within safe range.
   */
  #marketBuyCost(account: Account, command: PlaceOrderCommand): number {
    const mayTradeWith = this.#makerCheck(account, command);
    let cost = 0;
    let remaining = command.quantity;
    for (const maker of this.#engine.orders('sell')) {
      if (mayTradeWith?.(maker.orderId) === false) {
        break;
      }
      const filled = Math.min(remaining, maker.remaining);
      cost += maker.price * filled;
      remaining -= filled;
      if (remaining === 0 || cost > account.cash.available) {
        break;
      }
    }
    return cost;
  }

  /** Keeps an account from trading with itself. */
  #makerCheck(account: Account, { allowSelfTrade }: PlaceOrderCommand): MakerCheck | undefined {
    return allowSelfTrade === true
      ? undefined
      : (makerOrderId) => this.#orders.get(makerOrderId)?.account !== account;
  }

  #execute(
    orderId: number,
    timestamp: number,
    account: Account,
    command: PlaceOrderCommand,
  ): ExecutionResult {
    const { clientOrderId, orderType, side, price, quantity } = command;
    const order: Order = {
      id: orderId,
      account,
      clientOrderId,
      side,
      price,
      quantity,
      remaining: quantity,
    };
    this.#orders.set(orderId, order);

    const events = this.#engine.submit(
      price === null
        ? { type: 'market', orderId, side, quantity }
        : { type: orderType === 'ioc' ? 'ioc' : 'limit', orderId, side, price, quantity },
      this.#makerCheck(account, command),
    );

    const executions: Execution[] = [];
    let status: Placement['status'] = 'filled';
    let cancelReason: Placement['cancelReason'];
    for (const event of events) {
      switch (event.type) {
        case 'accepted':
          break;
        case 'trade':
          executions.push(this.#settle(order, event, timestamp));
          break;
        case 'rested':
          account.openOrders.set(orderId, order);
          status = 'open';
          break;
        case 'cancelled':
          releaseRemainder(order);
          status = 'cancelled';
          if (event.reason === 'refusedMaker') {
            cancelReason = 'selfTrade';
          }
          break;
        case 'rejected':
          throw new InvariantError(`Engine rejected order ${orderId}: ${event.error.code}`);
      }
    }
    return { status, cancelReason, executions };
  }

  /** Exchanges cash for assets between the taker and the resting order. */
  #settle(taker: Order, trade: TradeEvent, timestamp: number): Execution {
    const maker = this.#orders.get(trade.makerOrderId);
    if (maker === undefined) {
      throw new InvariantError(`Order ${trade.makerOrderId} traded but is unknown`);
    }
    const { price, quantity } = trade;
    const [buy, sell] = taker.side === 'buy' ? [taker, maker] : [maker, taker];
    const reservedPrice = buy.price ?? price;

    buy.account.cash.reserved -= reservedPrice * quantity;
    buy.account.cash.available += (reservedPrice - price) * quantity;
    sell.account.asset.reserved -= quantity;
    buy.account.asset.available += quantity;
    sell.account.cash.available += price * quantity;

    taker.remaining = trade.takerRemaining;
    maker.remaining = trade.makerRemaining;
    if (maker.remaining === 0) {
      maker.account.openOrders.delete(maker.id);
    }

    this.#lastTradeId += 1;
    const settled: Trade = {
      tradeId: this.#lastTradeId,
      price,
      quantity,
      takerSide: trade.takerSide,
      timestamp,
    };
    this.#trades.push(settled);
    // Trimmed in bulk, so that the cost per trade stays constant.
    if (this.#trades.length >= 2 * MAX_RECENT_TRADES) {
      this.#trades.splice(0, this.#trades.length - MAX_RECENT_TRADES);
    }
    return { trade: settled, makerOrderId: maker.id };
  }

  #cancelOrder({ accountId, orderId }: CancelOrderCommand): Outcome {
    const order = this.#orders.get(orderId);
    // Other accounts' orders look the same as orders that never existed.
    if (order?.account.id !== accountId) {
      return reject('ORDER_NOT_FOUND', `Order ${orderId} does not exist`);
    }
    if (!order.account.openOrders.delete(orderId)) {
      return reject('ORDER_NOT_OPEN', `Order ${orderId} is already filled or cancelled`);
    }
    const [event] = this.#engine.submit({ type: 'cancel', orderId });
    if (event?.type !== 'cancelled' || event.quantity !== order.remaining) {
      throw new InvariantError(`Engine did not cancel open order ${orderId}`);
    }
    const cancelledQuantity = order.remaining;
    releaseRemainder(order);
    return { type: 'orderCancelled', cancellation: { orderId, cancelledQuantity } };
  }
}

interface ExecutionResult {
  readonly status: Placement['status'];
  readonly cancelReason?: Placement['cancelReason'] | undefined;
  readonly executions: readonly Execution[];
}

function reject(code: RejectionCode, message: string): Outcome {
  return { type: 'rejected', rejection: rejection(code, message) };
}

function isPriced(order: Order): order is Order & { readonly price: number } {
  return order.price !== null;
}

/** Returns what the unfilled part had reserved and closes the order. */
function releaseRemainder(order: Order): void {
  if (order.side === 'sell') {
    release(order.account.asset, order.remaining);
  } else if (order.price !== null) {
    release(order.account.cash, order.price * order.remaining);
  }
  // A market buy reserves only the cost of its fills, so nothing is left.
  order.remaining = 0;
}

function describePlacement(
  orderId: number,
  command: PlaceOrderCommand,
  status: Placement['status'],
  executions: readonly Execution[],
  refusal: Rejection | null,
): Placement {
  const { clientOrderId, orderType, side, price, quantity } = command;
  const fills = executions.map(({ trade }) => ({
    tradeId: trade.tradeId,
    price: trade.price,
    quantity: trade.quantity,
  }));
  return {
    orderId,
    clientOrderId,
    type: orderType,
    side,
    price,
    quantity,
    status,
    filledQuantity: fills.reduce((total, fill) => total + fill.quantity, 0),
    fills,
    rejection: refusal,
  };
}
