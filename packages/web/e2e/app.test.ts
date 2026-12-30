import { readFileSync } from 'node:fs';
import type { BrowserContext, Page } from '@playwright/test';
import { expectAccessible } from './support/accessibility.ts';
import { expect, joinMarket, test, watchForErrors, type Market } from './support/market.ts';
import { buildOtherVersion, shellPaths } from './support/versions.ts';

const live = (page: Page) => page.getByText('Live', { exact: true });

/** The first visit stores the files. From then on, the page opens without the server. */
async function waitForStorage(page: Page): Promise<void> {
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
  await expect
    .poll(() => page.evaluate(async () => (await navigator.serviceWorker.ready).active?.state))
    .toBe('activated');
}

/** From the second visit on, the stored files are used. */
async function visitAgain(page: Page): Promise<void> {
  await waitForStorage(page);
  await page.reload();
  await expect(live(page)).toBeVisible();
  expect(await page.evaluate(() => navigator.serviceWorker.controller !== null)).toBe(true);
}

/** Paths and contents of everything that is stored for this page. */
const readStorage = (page: Page) =>
  page.evaluate(async () => {
    const entries: { cache: string; path: string; text: string }[] = [];
    for (const name of await caches.keys()) {
      const cache = await caches.open(name);
      for (const request of await cache.keys()) {
        const { pathname, search } = new URL(request.url);
        const text = (await (await cache.match(request))?.text()) ?? '';
        entries.push({ cache: name, path: pathname + search, text });
      }
    }
    return entries;
  });

async function trade(market: Market): Promise<void> {
  const [seller, buyer] = [await market.openTrader(), await market.openTrader()];
  await seller.limit('sell', 10_020, 50);
  await seller.limit('buy', 9_980, 50);
  await buyer.limit('buy', 10_020, 5);
}

test('has a manifest that the browser accepts for an installation', async ({ page, market }) => {
  await page.goto(market.url);
  const client = await page.context().newCDPSession(page);
  const { url, errors, data } = await client.send('Page.getAppManifest');
  expect(url).toBe(`${market.url}/manifest.webmanifest`);
  expect(errors).toEqual([]);
  const { installabilityErrors } = await client.send('Page.getInstallabilityErrors');
  // The windows of the tests are private, which is the only obstacle.
  expect(
    installabilityErrors.map(({ errorId }) => errorId).filter((id) => id !== 'in-incognito'),
  ).toEqual([]);

  const manifest = JSON.parse(data ?? '') as {
    icons: { src: string; sizes: string; type: string; purpose: string }[];
  };
  expect(manifest).toMatchObject({
    id: '/',
    name: 'Tickforge',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    theme_color: '#121214',
    background_color: '#121214',
  });
  const canvas = await page.evaluate(
    () => getComputedStyle(document.documentElement).backgroundColor,
  );
  expect(canvas).toBe('rgb(18, 18, 20)');
  expect(manifest.icons.map(({ sizes, purpose }) => `${purpose} ${sizes}`).sort()).toEqual([
    'any 192x192',
    'any 512x512',
    'maskable 192x192',
    'maskable 512x512',
  ]);
  for (const { src, sizes, type, purpose } of manifest.icons) {
    const response = await fetch(market.url + src);
    expect(response.headers.get('content-type')).toBe(type);
    const png = Buffer.from(await response.arrayBuffer());
    expect(`${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`, src).toBe(sizes);
    if (purpose === 'maskable') {
      // Every corner is filled, because Android decides about the shape.
      const alpha = await page.evaluate(async (path) => {
        const image = new Image();
        image.src = path;
        await image.decode();
        const { width, height } = image;
        const context = new OffscreenCanvas(width, height).getContext('2d');
        context?.drawImage(image, 0, 0);
        return [
          [0, 0],
          [width - 1, 0],
          [0, height - 1],
          [width - 1, height - 1],
        ].map(([x = 0, y = 0]) => context?.getImageData(x, y, 1, 1).data[3]);
      }, src);
      expect(alpha, src).toEqual([255, 255, 255, 255]);
    }
  }
});

test('stores the files of the page and nothing else', async ({ page, market }) => {
  await trade(market);
  const fromStorage = new Set<string>();
  page.on('response', (response) => {
    if (response.fromServiceWorker()) {
      fromStorage.add(new URL(response.url()).pathname);
    }
  });
  await joinMarket(page, market.url);
  await waitForStorage(page);
  await page.reload();
  await expect(live(page)).toBeVisible();
  await page.getByLabel('Price', { exact: true }).fill('98.00');
  await page.getByLabel('Quantity').fill('10');
  await page.getByRole('button', { name: 'Place buy order' }).click();
  await expect(page.getByText('Order placed: 10 at 98.00')).toBeVisible();
  for (const screen of ['portfolio', 'leaderboard', 'help', 'trade']) {
    await page.locator(`.nav a[href="#/${screen}"]`).click();
    await expect(page.locator('.spinner')).toHaveCount(0);
  }
  await page.evaluate(async () => {
    const paths = ['/v1/book', '/v1/trades', '/v1/leaderboard', '/health', '/licenses.txt', '/sw.js'];
    await Promise.all(paths.map((path) => fetch(path)));
  });

  const stored = await readStorage(page);
  expect(stored.map(({ path }) => path).sort()).toEqual(shellPaths());
  expect(new Set(stored.map(({ cache }) => cache)).size).toBe(1);
  const token = await page.evaluate(() => localStorage.getItem('tickforge.token'));
  expect(token).toMatch(/^tf_/);
  for (const { path, text } of stored) {
    expect(text.includes(token ?? ''), path).toBe(false);
  }
  // Nothing else even passes through it.
  expect(fromStorage).toContain('/');
  expect([...fromStorage].filter((path) => !shellPaths().includes(path))).toEqual([]);
});

test('opens at once while the server is away, without any price', async ({ page, market }) => {
  await trade(market);
  await joinMarket(page, market.url);
  await waitForStorage(page);
  await expect(page.locator('.last-price')).toContainText('100.20');
  const token = await page.evaluate(() => localStorage.getItem('tickforge.token'));

  await market.kill();
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Place an order' })).toBeVisible();
  await expect(page.getByText('Fake money, simulated prices').first()).toBeVisible();
  await expect(page.getByText('Connection lost.')).toBeVisible();
  await expect(live(page)).toBeHidden();
  await expect(page.getByText('100.20')).toHaveCount(0);

  await market.start();
  await expect(live(page)).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('.last-price')).toContainText('100.20');
  await expect(page.locator('.tag')).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem('tickforge.token'))).toBe(token);
});

const OFFLINE = {
  en: {
    start: 'Start with a demo account',
    skip: 'Skip tour',
    label: 'Offline',
    live: 'Live',
    tag: 'Not live',
    since: /You are offline\. The prices below are from \d\d:\d\d and not live\./,
    empty: 'You are offline. The market appears as soon as you are connected again.',
    order: 'You are offline, so no order can be placed.',
    submit: 'Place buy order',
    unavailable: 'Not available offline',
  },
  ar: {
    start: 'ابدأ بحساب تجريبي',
    skip: 'تخطَّ الجولة',
    label: 'غير متصل',
    live: 'مباشر',
    tag: 'غير مباشر',
    since: /لا يوجد اتصال بالإنترنت\. الأسعار أدناه من الساعة \d\d:\d\d وليست مباشرة\./,
    empty: 'لا يوجد اتصال بالإنترنت. سيظهر السوق فور عودة الاتصال.',
    order: 'لا يوجد اتصال بالإنترنت، لذا لا يمكن وضع أي أمر.',
    submit: 'تأكيد أمر الشراء',
    unavailable: 'غير متاح دون اتصال',
  },
};

/** Playwright leaves open connections alone, so the server has to go as well. */
async function goOffline(context: BrowserContext, market: Market): Promise<void> {
  await context.setOffline(true);
  await market.kill();
}

for (const [language, text] of Object.entries(OFFLINE)) {
  test(`never shows old prices as live without a network (${language})`, async ({
    browser,
    market,
  }) => {
    await trade(market);
    const context = await browser.newContext({
      locale: language,
      viewport: { width: 390, height: 844 },
      reducedMotion: 'reduce',
    });
    const page = await context.newPage();
    const errors = watchForErrors(page);
    await page.goto(market.url);
    await page.getByRole('button', { name: text.start }).click();
    await page.getByRole('button', { name: text.skip }).click();
    await waitForStorage(page);
    const status = page.locator('.topbar .status');
    await expect(status).toHaveText(text.live);
    const color = () =>
      page.locator('.last-price').evaluate((element) => getComputedStyle(element).color);
    const liveColor = await color();

    await goOffline(context, market);
    await expect(status).toHaveText(text.label);
    await expect(page.getByText(text.since)).toBeVisible();
    await expect(page.locator('.last-price .tag')).toHaveText(text.tag);
    // With reduced motion, a new color takes effect one frame later.
    await expect.poll(color).not.toBe(liveColor);
    await expectAccessible(page, 'offline with old prices');

    // An order would be sent much later, at a price that nobody could foresee.
    const orders: string[] = [];
    page.on('request', (request) => {
      if (request.method() === 'POST') {
        orders.push(request.url());
      }
    });
    await page.locator('.order-card input[type=text]').last().fill('1');
    await page.locator('.order-card input[type=text]').last().press('Enter');
    await expect(page.getByText(text.order)).toBeVisible();
    await expect(page.getByRole('button', { name: text.submit })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    expect(orders).toEqual([]);

    await page.reload();
    await expect(page.getByText(text.empty)).toBeVisible();
    await expect(page.getByText(text.unavailable).first()).toBeVisible();
    await expect(page.locator('.spinner')).toHaveCount(0);
    await expect(page.locator('.last-price')).toHaveCount(0);
    await expectAccessible(page, 'offline without prices');

    await context.setOffline(false);
    await market.start();
    await expect(status).toHaveText(text.live, { timeout: 20_000 });
    await expect(page.locator('.last-price')).toContainText('100.20');
    await expect(page.locator('.last-price .tag')).toHaveCount(0);
    expect(errors).toEqual([]);
    await context.close();
  });
}

const version = (page: Page) => page.locator('meta[name=test-version]');

/** Restarts the server with another build, as a deployment does. */
async function deploy(page: Page, market: Market, directory: string): Promise<void> {
  await market.kill();
  await expect(live(page)).toBeHidden();
  await market.start({ WEB_ROOT: directory });
  // The page looks for a new version when it is connected again.
  await page.clock.fastForward('00:40');
}

test('offers a new version and waits for the order in progress', async ({ page, market }) => {
  const next = buildOtherVersion();
  try {
    await page.clock.install();
    await joinMarket(page, market.url);
    await visitAgain(page);
    await deploy(page, market, next.directory);
    const prompt = page.getByText('Update available');
    await expect(prompt).toBeVisible({ timeout: 20_000 });
    await expectAccessible(page, 'update');

    // The order is executed, but its answer gets lost.
    let isLost = true;
    await page.route('**/v1/orders', async (route) => {
      const response = await route.fetch();
      await (isLost ? route.abort() : route.fulfill({ response }));
    });
    let loads = 0;
    page.on('load', () => (loads += 1));
    await page.getByLabel('Price', { exact: true }).fill('98.00');
    await page.getByLabel('Quantity').fill('10');
    await page.getByRole('button', { name: 'Place buy order' }).click();
    await expect(page.getByText('No answer yet.')).toBeVisible();
    await page.getByRole('button', { name: 'Update', exact: true }).click();
    await expect(page.getByText('Updating as soon as the result of your order is known')).toBeVisible();
    await page.clock.runFor(8_000);
    expect(loads).toBe(0);
    await expect(version(page)).toHaveCount(0);

    isLost = false;
    await page.clock.runFor(8_000);
    await expect(version(page)).toHaveCount(1);
    await expect(live(page)).toBeVisible();
    await expect(page.getByRole('tab', { name: 'Open orders 1' })).toBeVisible();
    await expect(prompt).toBeHidden();
    const placed = await market.query(
      `SELECT 1 FROM command_log WHERE payload->>'type' = 'placeOrder'`,
    );
    expect(placed).toHaveLength(1);
    // Only the files of the new version are left.
    expect((await readStorage(page)).map(({ path }) => path).sort()).toEqual(shellPaths());
  } finally {
    next.remove();
  }
});

test('keeps the old version for as long as somebody wants it', async ({ page, market }) => {
  const next = buildOtherVersion();
  try {
    await page.clock.install();
    await joinMarket(page, market.url);
    await visitAgain(page);
    await deploy(page, market, next.directory);
    await page.getByRole('button', { name: 'Later' }).click({ timeout: 20_000 });
    await expect(page.getByText('Update available')).toBeHidden();
    await expect(version(page)).toHaveCount(0);
    await expect(live(page)).toBeVisible();

    await page.getByRole('button', { name: 'العربية' }).click();
    await page.reload();
    await expect(page.getByText('يتوفر تحديث')).toBeVisible();
    await expect(version(page)).toHaveCount(0);
    await page.getByRole('button', { name: 'تحديث', exact: true }).click();
    await expect(version(page)).toHaveCount(1);
  } finally {
    next.remove();
  }
});

test('updates a page that was opened for the first time', async ({ page, market }) => {
  const next = buildOtherVersion();
  try {
    await page.clock.install();
    await joinMarket(page, market.url);
    await waitForStorage(page);
    await deploy(page, market, next.directory);
    const update = page.getByRole('button', { name: 'Update', exact: true });
    await update.click({ timeout: 20_000 });
    await expect(version(page)).toHaveCount(1);
    await expect(live(page)).toBeVisible();
    await expect(update).toBeHidden();
    expect((await readStorage(page)).map(({ path }) => path).sort()).toEqual(shellPaths());
  } finally {
    next.remove();
  }
});

test('leaves a stored page that the server does not support any more', async ({ page, market }) => {
  const next = buildOtherVersion();
  try {
    await joinMarket(page, market.url);
    await visitAgain(page);
    await market.kill();
    await page.routeWebSocket(/\/v1\/stream/, (socket) => {
      socket.send(
        JSON.stringify({
          type: 'hello',
          version: 99,
          heartbeatMs: 15_000,
          time: Date.now(),
          season: { number: 1, startedAt: 0, endsAt: null, commandsLeft: null },
        }),
      );
    });
    await market.start({ WEB_ROOT: next.directory });
    // A plain reload would show the stored page again, for ever.
    await page.reload();
    await expect(page.getByText('The market has been updated.')).toBeVisible();
    await expect(version(page)).toHaveCount(0);
    await page.getByRole('button', { name: 'Reload' }).click();
    await expect(version(page)).toHaveCount(1);
  } finally {
    next.remove();
  }
});

test('offers the installation where the browser can ask for it', async ({ page, market }) => {
  const announce = () =>
    page.evaluate(() => {
      const event = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), {
        prompt: () => {
          document.body.dataset.asked = String(Number(document.body.dataset.asked ?? 0) + 1);
          return Promise.resolve({ outcome: 'dismissed' });
        },
      });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    });
  const install = page.getByRole('button', { name: 'Install app' });
  await joinMarket(page, market.url);
  await expect(install).toHaveCount(0);
  expect(await announce()).toBe(true);
  await expect(install).toBeVisible();
  await expectAccessible(page, 'install');
  await install.click();
  await expect(page.locator('body')).toHaveAttribute('data-asked', '1');
  await expect(install).toHaveCount(0);

  await announce();
  await page.getByRole('button', { name: 'Do not offer the app again' }).click();
  await expect(install).toHaveCount(0);
  await page.reload();
  await expect(live(page)).toBeVisible();
  await announce();
  await expect(install).toHaveCount(0);
  // Whoever changes their mind finds it here.
  await page.locator('.nav a[href="#/help"]').click();
  await expect(install).toBeVisible();
});

const IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.2 Mobile/15E148 Safari/604.1';

for (const [language, text] of [
  ['en', { button: 'Install app', name: 'Add Tickforge to your Home Screen', close: 'Close' }],
  ['ar', { button: 'تثبيت التطبيق', name: 'أضف Tickforge إلى الشاشة الرئيسية', close: 'إغلاق' }],
] as const) {
  test(`explains the installation on an iPhone (${language})`, async ({ browser, market }) => {
    const context = await browser.newContext({
      userAgent: IPHONE,
      locale: language,
      hasTouch: true,
      isMobile: true,
      viewport: { width: 390, height: 844 },
      reducedMotion: 'reduce',
    });
    const page = await context.newPage();
    await page.goto(market.url);
    await page.locator('.welcome .button-accent').click();
    await page.locator('.tour button').first().click();
    const offer = page.getByRole('button', { name: text.button });
    await offer.click();
    const dialog = page.getByRole('dialog', { name: text.name });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('listitem')).toHaveCount(3);
    for (const name of ['Share', 'Add to Home Screen', 'Open as Web App']) {
      await expect(dialog).toContainText(name);
    }
    await expectAccessible(page, 'instructions');
    const box = await dialog.boundingBox();
    expect(box?.x).toBeGreaterThanOrEqual(0);
    expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(390);

    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(offer).toBeFocused();
    await offer.click();
    await dialog.getByRole('button', { name: text.close }).click();
    await expect(dialog).toBeHidden();
    await context.close();
  });
}

test('offers nothing inside the installed app', async ({ browser, market }) => {
  const context = await browser.newContext({ userAgent: IPHONE });
  await context.addInitScript(() => {
    Object.defineProperty(navigator, 'standalone', { value: true });
  });
  const page = await context.newPage();
  await joinMarket(page, market.url);
  await page.locator('.nav a[href="#/help"]').click();
  await expect(page.getByRole('button', { name: 'Show the tour again' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Install app' })).toHaveCount(0);
  await context.close();
});

test('runs under a policy without any exception', async ({ page, market }) => {
  const response = await page.goto(market.url);
  const policy = response?.headers()['content-security-policy'] ?? '';
  expect(policy).toContain("default-src 'none'");
  expect(policy).not.toMatch(/unsafe|blob:|data:|\*|https?:/);
  await waitForStorage(page);
  // The stored page has the same policy.
  const stored = await page.reload();
  expect(stored?.fromServiceWorker()).toBe(true);
  expect(stored?.headers()['content-security-policy']).toBe(policy);
  const worker = readFileSync(new URL('../dist/sw.js', import.meta.url), 'utf8');
  expect(worker).not.toMatch(/importScripts|__SHELL__|__VERSION__/);
});
