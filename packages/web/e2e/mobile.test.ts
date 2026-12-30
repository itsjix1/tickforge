import { StreamClient } from '@tickforge/client';
import { devices, type Browser, type Page } from '@playwright/test';
import { expect, joinMarket, test, type Market } from './support/market.ts';

const SCREENS = ['trade', 'portfolio', 'leaderboard', 'help'];

async function openPhone(browser: Browser, market: Market, width = 390): Promise<Page> {
  const { userAgent } = devices['Pixel 7'];
  const context = await browser.newContext({
    userAgent,
    hasTouch: true,
    isMobile: true,
    viewport: { width, height: 844 },
    locale: 'en',
  });
  const page = await context.newPage();
  await joinMarket(page, market.url);
  return page;
}

test('has targets for fingers and opens the right keyboard', async ({ browser, market }) => {
  const trader = await market.openTrader();
  for (let level = 1; level <= 8; level += 1) {
    await trader.limit('sell', 10_000 + level * 10, 10);
    await trader.limit('buy', 10_000 - level * 10, 10);
  }
  const page = await openPhone(browser, market, 360);
  const [price, quantity] = [page.getByLabel('Price', { exact: true }), page.getByLabel('Quantity')];
  await expect(price).toHaveAttribute('inputmode', 'decimal');
  await expect(price).toHaveAttribute('enterkeyhint', 'next');
  await expect(quantity).toHaveAttribute('inputmode', 'numeric');
  await expect(quantity).toHaveAttribute('enterkeyhint', 'send');
  await price.fill('90.00');
  await quantity.fill('5');
  await page.getByRole('button', { name: 'Place buy order' }).click();
  await expect(page.getByText('Order placed: 5 at 90.00')).toBeVisible();

  const findSmall = () =>
    page.evaluate(() => {
      const small: string[] = [];
      const targets = 'button, select, input[type=text], .segment, .nav-link, .about-actions a';
      for (const element of document.querySelectorAll<HTMLElement>(targets)) {
        // A price can be chosen anywhere in its row. Rows are many, so they are lower.
        const row = element.closest<HTMLElement>('.book-row');
        const { width, height } = (row ?? element).getBoundingClientRect();
        if (element.checkVisibility() && (width < 44 || height < (row === null ? 44 : 36))) {
          small.push(`${element.className} ${element.textContent}: ${width} x ${height}`);
        }
        // Below this size an iPhone zooms in.
        if (element.matches('input, select') && parseFloat(getComputedStyle(element).fontSize) < 16) {
          small.push(`${element.tagName}: text`);
        }
      }
      return small;
    });
  for (const language of ['العربية', 'English']) {
    await page.getByRole('button', { name: language }).click();
    for (const screen of SCREENS) {
      await page.locator(`.nav a[href="#/${screen}"]`).click();
      await expect(page.locator('.spinner')).toHaveCount(0);
      const tabs = screen === 'trade' ? await page.locator('.trade-panels > .tabs button').all() : [];
      for (const tab of [null, ...tabs]) {
        await tab?.click();
        expect(await findSmall(), screen).toEqual([]);
        expect(await page.evaluate(() => document.documentElement.scrollWidth), screen).toBe(360);
      }
    }
    await page.locator('.nav a[href="#/trade"]').click();
  }
  await page.context().close();
});

test('neither reloads when pulled down nor zooms by accident', async ({ browser, market }) => {
  const page = await openPhone(browser, market);
  const root = page.locator('html');
  await expect(root).toHaveCSS('overscroll-behavior-y', 'none');
  await expect(root).toHaveCSS('touch-action', 'manipulation');
  // Zooming on purpose must stay possible.
  const viewport = await page.locator('meta[name=viewport]').getAttribute('content');
  expect(viewport).toContain('viewport-fit=cover');
  expect(viewport).not.toMatch(/user-scalable|maximum-scale/);
  await page.context().close();
});

interface Insets {
  readonly top: number;
  readonly bottom: number;
  readonly left: number;
  readonly right: number;
}

/** What the notch, the gesture bar or the navigation covers at the end of the page. */
const findCovered = (page: Page, insets: Insets) =>
  page.evaluate(({ top, bottom, left, right }) => {
    scrollTo(0, document.documentElement.scrollHeight);
    const found: string[] = [];
    const nav = document.querySelector('.nav')?.getBoundingClientRect();
    const isBar = innerWidth < 720;
    for (const element of document.querySelectorAll('.nav-link, main .card, main h1')) {
      const box = element.getBoundingClientRect();
      const isWrong =
        box.left < left ||
        box.right > innerWidth - right ||
        (element.matches('.nav-link') && (box.top < top || box.bottom > innerHeight - bottom)) ||
        // Everything can be scrolled out from under the bar.
        (isBar && !element.matches('.nav-link') && box.bottom > (nav?.top ?? 0));
      if (isWrong && !element.matches('.visually-hidden')) {
        found.push(`${element.className}: ${JSON.stringify(box)}`);
      }
    }
    // The bar reaches the edge of the screen, and only its contents stay above.
    if (isBar && nav?.bottom !== innerHeight) {
      found.push(`nav ends at ${nav?.bottom}`);
    }
    return found;
  }, insets);

for (const [name, size, insets] of [
  ['upright', { width: 390, height: 844 }, { top: 47, bottom: 34, left: 0, right: 0 }],
  ['on its side', { width: 844, height: 390 }, { top: 0, bottom: 21, left: 47, right: 47 }],
] as const) {
  test(`stays clear of the notch and the gesture bar (${name})`, async ({ browser, market }) => {
    const page = await openPhone(browser, market);
    await page.setViewportSize(size);
    const client = await page.context().newCDPSession(page);
    await client.send('Emulation.setSafeAreaInsetsOverride', {
      insets: { ...insets, bottomMax: insets.bottom },
    });
    for (const language of ['العربية', 'English']) {
      await page.getByRole('button', { name: language }).click();
      for (const screen of SCREENS) {
        await page.locator(`.nav a[href="#/${screen}"]`).click();
        await expect(page.locator('.spinner')).toHaveCount(0);
        // Data that arrives late makes the page longer, so every attempt scrolls again.
        await expect
          .poll(() => findCovered(page, insets), { message: `${screen} after ${language}` })
          .toEqual([]);
        await page.evaluate(() => {
          scrollTo(0, 0);
        });
        const top = await page.locator('.topbar').boundingBox();
        expect(top?.y).toBeGreaterThanOrEqual(insets.top);
        // Hidden until it has the focus, also below a notch.
        const skip = await page.locator('.skip-link').boundingBox();
        expect((skip?.y ?? 0) + (skip?.height ?? 0)).toBeLessThanOrEqual(0);
      }
    }
    await page.context().close();
  });
}

test('closes the tour on request of the system and stays on the screen', async ({
  browser,
  market,
}) => {
  const page = await openPhone(browser, market);
  await page.locator('.nav a[href="#/help"]').click();
  await page.getByRole('button', { name: 'Show the tour again' }).click();
  const tour = page.getByRole('dialog', { name: 'Short tour' });
  await expect(tour).toBeVisible();
  const entries = await page.evaluate(() => history.length);
  // Android's back button and Escape are the same request to a page.
  expect(await page.evaluate(() => 'CloseWatcher' in window)).toBe(true);
  await page.keyboard.press('Escape');
  await expect(tour).toBeHidden();
  expect(new URL(page.url()).hash).toBe('#/trade');
  expect(await page.evaluate(() => history.length)).toBe(entries);
  await page.goBack();
  expect(new URL(page.url()).hash).toBe('#/help');
  await page.context().close();
});

test('scrolls the page with a finger on the chart', async ({ browser, market }) => {
  const page = await openPhone(browser, market);
  const chart = await page.locator('.chart-canvas').boundingBox();
  const client = await page.context().newCDPSession(page);
  const [x, y] = [(chart?.x ?? 0) + 150, (chart?.y ?? 0) + 200];
  await client.send('Input.synthesizeScrollGesture', { x, y, yDistance: -150, speed: 600 });
  expect(await page.evaluate(() => scrollY)).toBeGreaterThan(50);
  await page.context().close();
});

const setVisibility = (page: Page, state: 'hidden' | 'visible') =>
  page.evaluate((value) => {
    Object.defineProperty(document, 'visibilityState', { value, configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
  }, state);

test('is live again at once after the phone slept', async ({ page, market }) => {
  await page.clock.install();
  const connections: string[] = [];
  page.on('websocket', (socket) => {
    if (socket.url().endsWith('/v1/stream')) {
      connections.push(socket.url());
    }
  });
  let viewers = -1;
  const stream = new StreamClient({
    baseUrl: market.url,
    channels: [{ channel: 'viewers' }],
    viewer: false,
    handlers: { onViewers: (count) => (viewers = count) },
  });
  stream.start();
  try {
    await joinMarket(page, market.url);
    const live = page.getByText('Live', { exact: true });
    await expect(live).toBeVisible();
    await expect.poll(() => viewers).toBe(1);
    connections.length = 0;

    // The clock goes on, but no timer runs while a phone keeps the page frozen.
    await setVisibility(page, 'hidden');
    await expect.poll(() => viewers).toBe(0);
    await page.clock.setSystemTime(Date.now() + 5 * 60_000);
    await setVisibility(page, 'visible');
    await expect(live).toBeVisible();
    await expect.poll(() => viewers).toBe(1);
    expect(connections).toHaveLength(1);
    await expect(page.locator('.banner')).toHaveCount(0);

    // A page that keeps running in the background ends its connection after a minute.
    await setVisibility(page, 'hidden');
    await page.clock.runFor('01:20');
    await expect(page.locator('.topbar .status')).toHaveText('Paused');
    connections.length = 0;
    await page.clock.runFor('10:00');
    expect(connections).toEqual([]);
    await expect.poll(() => viewers).toBe(0);
    await setVisibility(page, 'visible');
    await page.clock.runFor(100);
    await expect(live).toBeVisible();
    await expect.poll(() => viewers).toBe(1);
    expect(connections).toHaveLength(1);
  } finally {
    stream.close();
  }
});
