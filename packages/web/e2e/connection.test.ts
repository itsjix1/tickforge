import { StreamClient } from '@tickforge/client';
import { Client } from 'pg';
import { expect, joinMarket, test, type Market } from './support/market.ts';

/** Keeps the server from its database, as if that took long to wake up. */
async function delayDatabase(market: Market): Promise<() => Promise<void>> {
  const client = new Client(market.databaseUrl);
  await client.connect();
  const lock = `SELECT classid, objid, pg_terminate_backend(pid)
     FROM pg_locks WHERE locktype = 'advisory' AND granted
     AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`;
  const { rows } = await client.query<{ classid: string; objid: string }>(lock);
  const [held] = rows;
  if (held === undefined) {
    throw new Error('The server holds no lock');
  }
  const key = (BigInt(held.classid) << 32n) | BigInt(held.objid);
  await client.query('SELECT pg_advisory_lock($1::bigint)', [String(key)]);
  return () => client.end();
}

const WAKING = 'The market is waking up. This takes a moment, and orders wait until it is ready.';

test('shows that the market wakes up while an order waits for the database', async ({
  page,
  market,
}) => {
  await joinMarket(page, market.url);
  const form = page.getByRole('region', { name: 'Place an order' });
  const release = await delayDatabase(market);
  // Nobody has to know about it before an order is placed.
  await page.waitForTimeout(500);
  await expect(page.getByText('Live', { exact: true })).toBeVisible();

  await form.getByLabel('Price').fill('98.00');
  await form.getByLabel('Quantity').fill('10');
  await form.getByRole('button', { name: 'Place buy order' }).click();
  await expect(page.getByText(WAKING)).toBeVisible();
  await expect(page.getByText('Waking up', { exact: true })).toBeVisible();
  await release();
  await expect(form.getByText('Order placed: 10 at 98.00')).toBeVisible();
  await expect(page.getByText(WAKING)).toBeHidden();
  await expect(page.getByText('Live', { exact: true })).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Open orders 1' })).toBeVisible();
});

test('opens an account by itself once the market is ready', async ({ page, market }) => {
  const release = await delayDatabase(market);
  await market.kill();
  const starting = market.start();
  await expect(async () => {
    await page.goto(market.url);
  }).toPass();
  await page.getByRole('button', { name: 'Start with a demo account' }).click();
  await expect(page.getByText('The market is waking up. Your account opens by itself')).toBeVisible();
  await release();
  await starting;
  await page.getByRole('button', { name: 'Skip tour' }).click();
  await expect(page.getByText('Live', { exact: true })).toBeVisible();
  expect(await market.query('SELECT sequence FROM command_log')).toHaveLength(1);
});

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

test('pauses a page that nobody uses, and keeps the server awake for one that is read', async ({
  page,
  market,
}) => {
  await page.clock.install();
  await joinMarket(page, market.url);
  await expect(page.getByText('Live', { exact: true })).toBeVisible();
  const signals: string[] = [];
  page.on('request', (request) => {
    if (request.url().endsWith('/health')) {
      signals.push(request.url());
    }
  });
  await page.clock.runFor('05:30');
  await expect.poll(() => signals.length).toBe(1);
  await expect(page.getByText('Live', { exact: true })).toBeVisible();

  const connections: string[] = [];
  page.on('websocket', (socket) => connections.push(socket.url()));
  await page.clock.runFor('05:00');
  await expect(page.getByText('Paused, because this page was not used')).toBeVisible();
  await expect(page.getByText('Paused', { exact: true })).toBeVisible();
  // It must not even try to connect, because that would wake a sleeping server up.
  connections.length = 0;
  signals.length = 0;
  await page.clock.runFor('30:00');
  expect([...connections, ...signals]).toEqual([]);

  await page.mouse.move(200, 200);
  await expect(page.getByText('Live', { exact: true })).toBeVisible();
  await expect(page.getByText('Paused, because this page was not used')).toBeHidden();
  expect(connections).toHaveLength(1);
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
