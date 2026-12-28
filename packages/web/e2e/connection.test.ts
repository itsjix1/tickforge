import { StreamClient } from '@tickforge/client';
import { expect, joinMarket, test } from './support/market.ts';

test('recovers from a crash of the server', async ({ page, market }) => {
  const trader = await market.openTrader();
  await joinMarket(page, market.url);
  const form = page.getByRole('region', { name: 'Place an order' });
  const price = form.getByLabel('Price');
  await price.fill('98.00');
  await form.getByLabel('Quantity').fill('100');
  await form.getByRole('button', { name: 'Place buy order' }).click();
  await expect(form.getByText('Order placed: 100 at 98.00')).toBeVisible();

  await market.kill();
  await expect(page.getByText('Connection lost.')).toBeVisible();
  // An order sent now is kept and placed once the server is back.
  await price.fill('97.00');
  await form.getByLabel('Quantity').fill('50');
  await form.getByRole('button', { name: 'Place buy order' }).click();
  await expect(form.getByText('No answer yet.')).toBeVisible();

  await market.start();
  await expect(form.getByText('Order placed: 50 at 97.00')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText('Connection lost.')).toBeHidden();
  await expect(page.getByText('Live', { exact: true })).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Open orders 2' })).toBeVisible();

  // Everything after the restart arrives as well.
  await trader.limit('sell', 9_800, 40);
  await expect(page.getByText('Your order was filled: Bought 40 at 98.00')).toBeVisible();
  await expect(page.getByText('40 / 100')).toBeVisible();
});

test('starts again if the server does not know the account', async ({ page, market }) => {
  await page.goto(market.url);
  await page.evaluate(() => {
    localStorage.setItem('tickforge.token', 'tf_unknown');
  });
  await page.reload();
  await expect(page.getByText('This market does not know your saved account any more.')).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('tickforge.token'))).toBeNull();
  await joinMarket(page, market.url);
  await expect(page.getByText('Live', { exact: true })).toBeVisible();
});

test('counts as a viewer only while the tab is visible', async ({ page, market }) => {
  let viewers = -1;
  const stream = new StreamClient({
    baseUrl: market.url,
    channels: [{ channel: 'viewers' }],
    viewer: false,
    handlers: {
      onViewers: (count) => {
        viewers = count;
      },
    },
  });
  stream.start();
  const setVisibility = (state: string) =>
    page.evaluate((value) => {
      Object.defineProperty(document, 'visibilityState', { value, configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
    }, state);
  try {
    await expect.poll(() => viewers).toBe(0);
    await joinMarket(page, market.url);
    await expect.poll(() => viewers).toBe(1);
    await setVisibility('hidden');
    await expect.poll(() => viewers).toBe(0);
    await setVisibility('visible');
    await expect.poll(() => viewers).toBe(1);
  } finally {
    stream.close();
  }
});

test('updates only what changed, at most once per frame', async ({ page, market }) => {
  const seller = await market.openTrader();
  const buyer = await market.openTrader();
  await seller.limit('sell', 10_000, 1_000);
  await buyer.limit('buy', 10_000, 1);
  await joinMarket(page, market.url);
  await expect(page.getByText('Live', { exact: true })).toBeVisible();
  await page.waitForTimeout(1_000);

  await page.evaluate(() => {
    const counts = { frames: 0, updates: 0, elsewhere: 0 };
    Object.assign(window, { counts });
    requestAnimationFrame(function count() {
      counts.frames += 1;
      requestAnimationFrame(count);
    });
    const observe = (selector: string, run: () => void) => {
      const options = { childList: true, characterData: true, subtree: true };
      for (const element of document.querySelectorAll(selector)) {
        new MutationObserver(run).observe(element, options);
      }
    };
    observe('.trades-card', () => (counts.updates += 1));
    observe('.nav, .topbar, .order-card, .activity-card', () => (counts.elsewhere += 1));
  });
  const trades = 400;
  await Promise.all(
    Array.from({ length: 20 }, async () => {
      for (let sent = 0; sent < trades / 20; sent += 1) {
        await buyer.limit('buy', 10_000, 1);
      }
    }),
  );
  await expect(page.locator('.book-sell').first()).toContainText('599');
  const counts = await page.evaluate(
    () => (window as unknown as { counts: Record<string, number> }).counts,
  );
  expect(counts.updates).toBeGreaterThan(0);
  expect(counts.updates).toBeLessThanOrEqual(counts.frames ?? 0);
  expect(counts.elsewhere).toBe(0);
});
