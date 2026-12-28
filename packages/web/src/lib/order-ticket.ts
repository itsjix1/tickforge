import type { Account, Book, OrderRequest, PriceLevel, Side } from '@tickforge/client';

/** Limits of the exchange. */
export const MAX_PRICE = 1_000_000_000;
export const MAX_QUANTITY = 500_000_000;

export type TicketType = 'limit' | 'market';

/** What the user has entered, exactly as typed. */
export interface Ticket {
  readonly side: Side;
  readonly type: TicketType;
  readonly price: string;
  readonly quantity: string;
}

export type PriceError = 'priceMissing' | 'priceInvalid' | 'priceDecimals' | 'priceRange';
export type QuantityError =
  | 'quantityMissing'
  | 'quantityInvalid'
  | 'quantityRange'
  | 'notEnoughCash'
  | 'notEnoughAsset'
  | 'orderTooLarge'
  | 'nobodySells'
  | 'nobodyBuys';

type Parsed<Error> =
  | { readonly value: number; readonly error: null }
  | { readonly value: null; readonly error: Error };

const refuse = <Error>(error: Error) => ({ value: null, error });

/** Arabic keyboards produce other digits and separators. */
function normalize(text: string): string {
  return text
    .trim()
    .replace(/[\u0660-\u0669]/g, (digit) => String(digit.charCodeAt(0) - 0x0660))
    .replace(/[\u06f0-\u06f9]/g, (digit) => String(digit.charCodeAt(0) - 0x06f0))
    .replaceAll('\u066b', '.')
    .replaceAll('\u066c', ',');
}

/** Commas are accepted only where they group thousands, never as a decimal point. */
function withoutGroups(text: string): string {
  return /^\d{1,3}(,\d{3})+(\.\d*)?$/.test(text) ? text.replaceAll(',', '') : text;
}

/** `100.8` becomes 10080 ticks, without floating point numbers. */
export function parsePrice(text: string): Parsed<PriceError> {
  const plain = withoutGroups(normalize(text));
  if (plain === '') {
    return refuse('priceMissing');
  }
  const match = /^(\d*)(?:\.(\d*))?$/.exec(plain);
  const whole = match?.[1] ?? '';
  const fraction = match?.[2] ?? '';
  if (match === null || whole + fraction === '') {
    return refuse('priceInvalid');
  }
  if (fraction.length > 2) {
    return refuse('priceDecimals');
  }
  const value = Number(whole + fraction.padEnd(2, '0'));
  return value < 1 || value > MAX_PRICE ? refuse('priceRange') : { value, error: null };
}

export function parseQuantity(text: string): Parsed<QuantityError> {
  const plain = withoutGroups(normalize(text));
  if (plain === '') {
    return refuse('quantityMissing');
  }
  if (!/^\d+$/.test(plain)) {
    return refuse('quantityInvalid');
  }
  const value = Number(plain);
  return value < 1 || value > MAX_QUANTITY ? refuse('quantityRange') : { value, error: null };
}

export interface Estimate {
  /** For a limit buy the most it can cost, for a limit sell the least it brings. */
  readonly total: bigint;
  /** For market orders, what the visible book can fill. */
  readonly fillable: number;
  /** Price of the last level a market order would reach. */
  readonly worstPrice: number;
}

/** Fills a market order from the levels it would meet, best price first. */
export function walkBook(levels: readonly PriceLevel[], quantity: number): Estimate {
  let total = 0n;
  let fillable = 0;
  let worstPrice = 0;
  for (const level of levels) {
    if (fillable === quantity) {
      break;
    }
    const filled = Math.min(quantity - fillable, level.quantity);
    total += BigInt(level.price) * BigInt(filled);
    fillable += filled;
    worstPrice = level.price;
  }
  return { total, fillable, worstPrice };
}

const oppositeSide = (book: Book, side: Side) => (side === 'buy' ? book.asks : book.bids);

export interface TicketCheck {
  readonly priceError: PriceError | null;
  readonly quantityError: QuantityError | null;
  readonly estimate: Estimate | null;
  /** Complete except for the ID, or `null` if something is wrong. */
  readonly order: Omit<OrderRequest, 'clientOrderId'> | null;
}

/** Applies the rules of the exchange in advance. The server has the last word. */
export function checkTicket(ticket: Ticket, account: Account | null, book: Book): TicketCheck {
  const { side, type } = ticket;
  const isMarket = type === 'market';
  const price = isMarket ? { value: null, error: null } : parsePrice(ticket.price);
  const quantity = parseQuantity(ticket.quantity);
  const failed = (quantityError: QuantityError | null, estimate: Estimate | null = null) => ({
    priceError: price.error,
    quantityError,
    estimate,
    order: null,
  });
  if (quantity.value === null) {
    return failed(quantity.error);
  }
  if (!isMarket && price.value === null) {
    return failed(null);
  }

  const estimate =
    price.value === null
      ? walkBook(oppositeSide(book, side), quantity.value)
      : {
          total: BigInt(price.value) * BigInt(quantity.value),
          fillable: quantity.value,
          worstPrice: price.value,
        };
  if (estimate.fillable === 0) {
    return failed(side === 'buy' ? 'nobodySells' : 'nobodyBuys');
  }
  if (estimate.total > BigInt(Number.MAX_SAFE_INTEGER)) {
    return failed('orderTooLarge', estimate);
  }
  if (account !== null) {
    if (side === 'buy' && estimate.total > BigInt(account.cash.available)) {
      return failed('notEnoughCash', estimate);
    }
    if (side === 'sell' && quantity.value > account.asset.available) {
      return failed('notEnoughAsset', estimate);
    }
  }
  return {
    priceError: null,
    quantityError: null,
    estimate,
    order: {
      type,
      side,
      quantity: quantity.value,
      ...(price.value !== null && { price: price.value }),
    },
  };
}

/** The largest quantity the account can pay for, or `null` without a valid price. */
export function largestQuantity(ticket: Ticket, account: Account, book: Book): number | null {
  if (ticket.type === 'limit') {
    if (ticket.side === 'sell') {
      return Math.min(account.asset.available, MAX_QUANTITY);
    }
    const { value } = parsePrice(ticket.price);
    return value === null ? null : Math.min(Math.floor(account.cash.available / value), MAX_QUANTITY);
  }
  if (ticket.side === 'sell') {
    const offered = book.bids.reduce((total, level) => total + level.quantity, 0);
    return Math.min(account.asset.available, offered, MAX_QUANTITY);
  }
  let budget = account.cash.available;
  let quantity = 0;
  for (const { price, quantity: offered } of book.asks) {
    const affordable = Math.min(offered, Math.floor(budget / price));
    quantity += affordable;
    budget -= affordable * price;
    if (affordable < offered) {
      break;
    }
  }
  return Math.min(quantity, MAX_QUANTITY);
}

/** A share of the largest quantity, at least one if anything is possible. */
export function shareOf(largest: number, percent: number): number {
  return largest === 0 ? 0 : Math.max(1, Math.floor((largest * percent) / 100));
}
