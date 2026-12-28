import type { Page } from '@playwright/test';
import { expect, joinMarket, test, watchForErrors } from './support/market.ts';

const form = (page: Page) => page.getByRole('region', { name: 'Place an order' });
const activity = (page: Page) => page.getByRole('region', { name: 'My activity' });
const book = (page: Page) => page.getByRole('table', { name: 'Order book' });

async function placeLimit(page: Page, side: 'Buy' | 'Sell', price: string, quantity: string) {
  await form(page).getByRole('radio', { name: side }).check({ force: true });
  await form(page).getByRole('radio', { name: 'Limit' }).check({ force: true });
  await form(page).getByLabel('Price').fill(price);
  await form(page).getByLabel('Quantity').fill(quantity);
  await form(page).getByRole('button', { name: `Place ${side.toLowerCase()} order` }).click();
}

test('opens an account, places a limit order and cancels it', async ({ page, market }) => {
  await page.goto(market.url);
  await expect(page.getByText('Fake money, simulated prices')).toBeVisible();
  await page.getByRole('button', { name: 'Start with a demo account' }).click();

  const tour = page.getByRole('dialog', { name: 'Short tour' });
  for (const heading of ['The price over time', 'Who wants to trade', 'Place your order']) {
    await expect(tour.getByRole('heading', { name: heading })).toBeFocused();
    await tour.getByRole('button', { name: 'Next' }).click();
  }
  await tour.getByRole('button', { name: 'Start trading' }).click();
  await expect(tour).toBeHidden();
  await expect(page.getByText('No open orders. Place a limit order to be the first.')).toBeVisible();

  await placeLimit(page, 'Buy', '100.80', '1000');
  await expect(form(page).getByText('Order placed: 1,000 at 100.80')).toBeVisible();
  await expect(form(page).getByText('899,200.00')).toBeVisible();
  await expect(book(page).getByRole('button', { name: 'Use price 100.80' })).toBeVisible();
  await expect(activity(page).getByRole('tab', { name: 'Open orders 1' })).toBeVisible();

  await page.getByRole('link', { name: 'Portfolio' }).click();
  await expect(page.getByText('100,800.00')).toBeVisible();
  await expect(
    page.getByText('Your total appears after the first trade, when there is a price.'),
  ).toBeVisible();
  await page.getByRole('link', { name: 'Trade' }).click();

  await activity(page).getByRole('button', { name: 'Cancel: Buy 1,000 at 100.80' }).click();
  await expect(page.getByText('Order cancelled')).toBeVisible();
  await expect(activity(page).getByText('No open orders.')).toBeVisible();
  await expect(form(page).getByText('1,000,000.00')).toBeVisible();

  await page.reload();
  await expect(activity(page).getByText('No open orders.')).toBeVisible();
  await expect(tour).toBeHidden();
});

test('fills a market order and shows the result', async ({ page, market }) => {
  const trader = await market.openTrader();
  await trader.limit('sell', 10_000, 10);
  await trader.limit('sell', 10_100, 50);
  await joinMarket(page, market.url);

  await form(page).getByRole('radio', { name: 'Market' }).check({ force: true });
  await form(page).getByLabel('Quantity').fill('100');
  await expect(form(page).getByText('The book can fill only 60 right now.')).toBeVisible();
  await form(page).getByLabel('Quantity').fill('20');
  await expect(form(page).getByText('2,010.00')).toBeVisible();
  await expect(form(page).getByText('100.50')).toBeVisible();
  await form(page).getByRole('button', { name: 'Place buy order' }).click();
  await expect(form(page).getByText('Bought 20 at 100.50')).toBeVisible();

  await activity(page).getByRole('tab', { name: 'My fills' }).click();
  await expect(activity(page).getByRole('row')).toHaveCount(3);
  await expect(page.getByRole('region', { name: 'Recent trades' }).getByText('101.00')).toBeVisible();

  // 997,990.00 in cash and 10,020 units, still valued at 100.00 after a small trade.
  await page.getByRole('link', { name: 'Portfolio' }).click();
  await expect(page.getByText('1,999,990.00')).toBeVisible();

  // Once most of the recent volume was traded at 101.00, so is the portfolio.
  const buyer = await market.openTrader();
  await trader.limit('sell', 10_100, 3_000);
  await buyer.limit('buy', 10_100, 3_000);
  await expect(page.getByText('2,010,010.00')).toBeVisible();
  await expect(page.getByText('+10,010.00')).toBeVisible();
  await expect(page.getByText('(+0.50%)')).toBeVisible();
});

test('explains mistakes before an order is sent', async ({ page, market }) => {
  const trader = await market.openTrader();
  await trader.limit('sell', 10_080, 5);
  await trader.limit('buy', 9_920, 5);
  await joinMarket(page, market.url);
  const submit = form(page).getByRole('button', { name: /^Place (buy|sell) order$/ });

  await book(page).getByRole('button', { name: 'Use price 100.80' }).click();
  await expect(form(page).getByLabel('Price')).toHaveValue('100.80');
  await submit.click();
  await expect(form(page).getByText('Enter a quantity.')).toBeVisible();
  await expect(form(page).getByLabel('Quantity')).toBeFocused();

  await form(page).getByRole('button', { name: 'Max' }).click();
  await expect(form(page).getByLabel('Quantity')).toHaveValue('9920');
  await form(page).getByLabel('Quantity').fill('9921');
  await expect(form(page).getByText('This costs more than your available cash.')).toBeVisible();
  await form(page).getByLabel('Price').fill('100.805');
  await expect(form(page).getByText('Use at most two decimals.')).toBeVisible();
  await submit.click();
  await expect(form(page).getByLabel('Price')).toBeFocused();
  expect(await market.query(`SELECT FROM command_log WHERE payload->>'accountId' <> '1'`)).toEqual([]);
});

test('works with the keyboard alone', async ({ page, market }) => {
  const trader = await market.openTrader();
  await trader.limit('sell', 10_080, 5);
  await trader.limit('buy', 9_920, 5);
  await joinMarket(page, market.url);

  await book(page).getByRole('button', { name: 'Use price 100.80' }).focus();
  await page.keyboard.press('ArrowDown');
  await expect(book(page).getByRole('button', { name: 'Use price 99.20' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(form(page).getByLabel('Price')).toHaveValue('99.20');

  await form(page).getByRole('radio', { name: 'Buy' }).focus();
  await page.keyboard.press('ArrowRight');
  await expect(form(page).getByRole('radio', { name: 'Sell' })).toBeChecked();
  await form(page).getByLabel('Quantity').focus();
  await page.keyboard.type('5');
  await page.keyboard.press('Enter');
  await expect(form(page).getByText('Sold 5 at 99.20')).toBeVisible();
});

test('lets two people trade with each other', async ({ page, browser, market }) => {
  const other = await (await browser.newContext()).newPage();
  const errors = watchForErrors(other);
  await joinMarket(page, market.url);
  await joinMarket(other, market.url);

  await placeLimit(page, 'Sell', '101.50', '30');
  await other.getByRole('button', { name: 'Use price 101.50' }).click();
  await form(other).getByLabel('Quantity').fill('12');
  await form(other).getByRole('button', { name: 'Place buy order' }).click();
  await expect(form(other).getByText('Bought 12 at 101.50')).toBeVisible();

  await expect(page.getByText('Your order was filled: Sold 12 at 101.50')).toBeVisible();
  await expect(activity(page).getByText('12 / 30')).toBeVisible();
  for (const visitor of [page, other]) {
    await visitor.getByRole('link', { name: 'Leaderboard' }).click();
    const people = visitor.getByRole('region', { name: 'People' });
    await expect(people.getByRole('row')).toHaveCount(3);
    await expect(people.getByText('You', { exact: true })).toHaveCount(1);
    await expect(visitor.getByText('No bot has traded yet.')).toBeVisible();
  }
  expect(errors).toEqual([]);
  await other.context().close();
});

for (const reloads of [false, true]) {
  const title = reloads ? 'after a reload' : 'by asking again';
  test(`finds out what became of an order without an answer ${title}`, async ({ page, market }) => {
    await joinMarket(page, market.url);
    const sent: string[] = [];
    let isAnswerLost = true;
    await page.route('**/v1/orders', async (route) => {
      const { clientOrderId } = route.request().postDataJSON() as { clientOrderId: string };
      sent.push(clientOrderId);
      if (isAnswerLost) {
        // The market executes the order, but the page never hears about it.
        await route.fetch();
        await route.abort();
      } else {
        await route.continue();
      }
    });
    await placeLimit(page, 'Buy', '99.00', '7');
    await expect(form(page).getByText('We are asking again with the same order ID')).toBeVisible();
    isAnswerLost = false;
    if (reloads) {
      await page.reload();
    }
    await expect(form(page).getByText('Order placed: 7 at 99.00')).toBeVisible();
    expect(sent.length).toBeGreaterThan(1);
    expect(new Set(sent).size).toBe(1);
    expect(
      await market.query(`SELECT FROM command_log WHERE payload->>'type' = 'placeOrder'`),
    ).toHaveLength(1);
  });
}

for (const { language, sell, buy, submit, partly, nothing } of [
  {
    language: 'en',
    sell: 'Sell',
    buy: 'Buy',
    submit: 'Place buy order',
    partly:
      'Bought 2 at 100.00. 3 cancelled, because your own order was next in the book. You cannot trade with yourself.',
    nothing: '4 cancelled, because your own order was next in the book. You cannot trade with yourself.',
  },
  {
    language: 'ar',
    sell: 'بيع',
    buy: 'شراء',
    submit: 'تأكيد أمر الشراء',
    partly:
      'اشتريت 2 بسعر 100.00. أُلغي 3 لأن الأمر التالي في الدفتر هو أمرك. لا يمكنك التداول مع نفسك.',
    nothing: 'أُلغي 4 لأن الأمر التالي في الدفتر هو أمرك. لا يمكنك التداول مع نفسك.',
  },
]) {
  test(`explains why an order cannot trade with an own order (${language})`, async ({ page, market }) => {
    const trader = await market.openTrader();
    await trader.limit('sell', 10_000, 2);
    await page.setViewportSize({ width: 390, height: 844 });
    await joinMarket(page, market.url);
    if (language === 'ar') {
      await page.getByRole('button', { name: 'العربية' }).click();
    }
    const place = async (side: string, price: string, quantity: string) => {
      const area = page.locator('.order-card');
      await area.getByRole('radio', { name: side, exact: true }).check({ force: true });
      await area.locator('input[type=text]').first().fill(price);
      await area.locator('input[type=text]').last().fill(quantity);
      await area.locator('button[type=submit]').click();
    };
    await place(sell, '101.00', '5');
    await expect(page.locator('.form-result')).toContainText('101.00');
    await place(buy, '105.00', '5');
    await expect(page.getByText(partly)).toBeVisible();
    await place(buy, '105.00', '4');
    await expect(page.getByText(nothing)).toBeVisible();
    await expect(page.getByRole('button', { name: submit })).toBeVisible();
  });
}
