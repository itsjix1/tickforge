import type { Account, Book } from '@tickforge/client';
import { describe, expect, it } from 'vitest';
import {
  checkTicket,
  largestQuantity,
  parsePrice,
  parseQuantity,
  shareOf,
  walkBook,
  type Ticket,
} from '../src/lib/order-ticket.ts';

const level = (price: number, quantity: number) => ({ price, quantity, orderCount: 1 });
const book: Book = {
  bids: [level(9_990, 5), level(9_980, 10)],
  asks: [level(10_010, 4), level(10_020, 6)],
};
const empty: Book = { bids: [], asks: [] };
const account = (cash: number, asset: number): Account => ({
  accountId: 1,
  cash: { available: cash, reserved: 500 },
  asset: { available: asset, reserved: 50 },
});
const ticket = (change: Partial<Ticket>): Ticket => ({
  side: 'buy',
  type: 'limit',
  price: '100.80',
  quantity: '10',
  ...change,
});

describe('parsePrice', () => {
  it.each([
    ['100.80', 10_080],
    ['100.8', 10_080],
    ['100', 10_000],
    ['100.', 10_000],
    ['.05', 5],
    [' 1,234,567.89 ', 123_456_789],
    ['0.29', 29],
    ['١٠٠٫٨٠', 10_080],
    ['۱۰۰', 10_000],
    ['10000000', 1_000_000_000],
  ])('reads %s', (text, ticks) => {
    expect(parsePrice(text)).toEqual({ value: ticks, error: null });
  });

  it.each([
    ['', 'priceMissing'],
    ['.', 'priceInvalid'],
    ['abc', 'priceInvalid'],
    ['-5', 'priceInvalid'],
    ['1e5', 'priceInvalid'],
    // A decimal comma must not turn into a price a hundred times too high.
    ['100,80', 'priceInvalid'],
    ['100.805', 'priceDecimals'],
    ['0', 'priceRange'],
    ['10000000.01', 'priceRange'],
  ])('refuses "%s"', (text, error) => {
    expect(parsePrice(text)).toEqual({ value: null, error });
  });
});

it('reads whole quantities only', () => {
  expect(parseQuantity('1,000').value).toBe(1_000);
  expect(parseQuantity('٢٥').value).toBe(25);
  expect(parseQuantity('').error).toBe('quantityMissing');
  expect(parseQuantity('1.5').error).toBe('quantityInvalid');
  expect(parseQuantity('0').error).toBe('quantityRange');
  expect(parseQuantity('500000001').error).toBe('quantityRange');
});

describe('checkTicket', () => {
  it('builds a limit order with an exact estimate', () => {
    expect(checkTicket(ticket({}), account(100_800, 0), empty)).toEqual({
      priceError: null,
      quantityError: null,
      estimate: { total: 100_800n, fillable: 10, worstPrice: 10_080 },
      order: { type: 'limit', side: 'buy', price: 10_080, quantity: 10 },
    });
  });

  it('builds a market order without a price, whatever the price field holds', () => {
    const check = checkTicket(ticket({ type: 'market', price: 'x' }), account(1_000_000, 0), book);
    expect(check.order).toEqual({ type: 'market', side: 'buy', quantity: 10 });
    expect(check.estimate).toEqual({
      total: BigInt(4 * 10_010 + 6 * 10_020),
      fillable: 10,
      worstPrice: 10_020,
    });
  });

  it('counts only available funds and reports what is missing', () => {
    expect(checkTicket(ticket({}), account(100_799, 0), empty).quantityError).toBe('notEnoughCash');
    const sell = ticket({ side: 'sell' });
    expect(checkTicket(sell, account(0, 9), empty).quantityError).toBe('notEnoughAsset');
    expect(checkTicket(sell, account(0, 10), empty).order).not.toBeNull();
  });

  it('reports both fields and never builds an order with an error', () => {
    const check = checkTicket(ticket({ price: '', quantity: '' }), null, book);
    expect(check).toMatchObject({
      priceError: 'priceMissing',
      quantityError: 'quantityMissing',
      order: null,
    });
    const market = ticket({ type: 'market' });
    expect(checkTicket(market, null, empty).quantityError).toBe('nobodySells');
    expect(checkTicket({ ...market, side: 'sell' }, null, empty).quantityError).toBe('nobodyBuys');
    const huge = ticket({ price: '10000000', quantity: '500000000' });
    expect(checkTicket(huge, null, empty).quantityError).toBe('orderTooLarge');
  });
});

it('shows how much of a market order the book can fill', () => {
  expect(walkBook(book.bids, 100)).toEqual({
    total: BigInt(5 * 9_990 + 10 * 9_980),
    fillable: 15,
    worstPrice: 9_980,
  });
});

describe('quantity shortcuts', () => {
  it('never exceed what the account can pay for', () => {
    const rich = account(100_799, 7);
    expect(largestQuantity(ticket({}), rich, book)).toBe(9);
    expect(largestQuantity(ticket({ price: '' }), rich, book)).toBeNull();
    expect(largestQuantity(ticket({ side: 'sell' }), rich, book)).toBe(7);
    // Four at 100.10 leave 607.59, enough for six at 100.20.
    expect(largestQuantity(ticket({ type: 'market' }), rich, book)).toBe(10);
    expect(largestQuantity(ticket({ type: 'market' }), account(50_060, 0), book)).toBe(5);
    expect(largestQuantity(ticket({ type: 'market', side: 'sell' }), account(0, 99), book)).toBe(15);
    expect(largestQuantity(ticket({ type: 'market' }), rich, empty)).toBe(0);
  });

  it('round down, but not to nothing', () => {
    expect([25, 50, 75, 100].map((percent) => shareOf(10, percent))).toEqual([2, 5, 7, 10]);
    expect(shareOf(1, 25)).toBe(1);
    expect(shareOf(0, 100)).toBe(0);
  });
});
