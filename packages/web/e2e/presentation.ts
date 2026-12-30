import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import type { Browser, Page } from '@playwright/test';
import { startBots, test, writeHistory } from './support/market.ts';

/**
 * Makes the pictures of the README, the preview image of shared links, and the icons
 * that cannot be vector graphics. The results are committed.
 */
const path = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));
const dataUrl = (type: string, content: Buffer) =>
  `data:${type};base64,${content.toString('base64')}`;

const LOGO_BACKGROUND = '#1b1b1f';
const readLogo = async () =>
  dataUrl('image/svg+xml', await readFile(path('../src/assets/icon.svg')));

/** Much smaller than PNG, with no visible difference. */
async function saveAsWebp(browser: Browser, png: Buffer, file: string): Promise<void> {
  // A page of the market does not allow images from elsewhere.
  const page = await browser.newPage();
  const url = await page.evaluate(async (source) => {
    const image = new Image();
    image.src = source;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    canvas.getContext('2d')?.drawImage(image, 0, 0);
    return canvas.toDataURL('image/webp', 0.86);
  }, dataUrl('image/png', png));
  await page.close();
  await writeFile(path(`../../../docs/images/${file}`), Buffer.from(url.split(',')[1] ?? '', 'base64'));
}

async function openMarket(
  browser: Browser,
  url: string,
  { locale, width, height, scale }: { locale: string; width: number; height: number; scale: number },
): Promise<Page> {
  const context = await browser.newContext({
    viewport: { width, height },
    locale,
    deviceScaleFactor: scale,
  });
  const page = await context.newPage();
  await page.goto(url);
  await page.locator('.welcome .button-accent').click();
  await page.locator('.tour button').first().click();
  return page;
}

async function placeOrders(page: Page): Promise<void> {
  const inputs = page.locator('.order-card input[type=text]');
  const submit = page.locator('.order-card button[type=submit]');
  await page.locator('.order-card input[value=market]').check({ force: true });
  await inputs.nth(0).fill('60');
  await submit.click();
  await page.waitForTimeout(1_000);
  await page.locator('.order-card input[value=limit]').check({ force: true });
  for (const [price, quantity] of [
    ['98.50', '120'],
    ['97.80', '300'],
  ] as const) {
    await inputs.nth(0).fill(price);
    await inputs.nth(1).fill(quantity);
    await submit.click();
    await page.waitForTimeout(1_000);
  }
}

/** An icon file that contains one PNG. */
function icon(png: Buffer, size: number): Buffer {
  const header = Buffer.alloc(22);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(1, 4);
  header.writeUInt8(size, 6);
  header.writeUInt8(size, 7);
  header.writeUInt16LE(1, 10);
  header.writeUInt16LE(32, 12);
  header.writeUInt32LE(png.length, 14);
  header.writeUInt32LE(header.length, 18);
  return Buffer.concat([header, png]);
}

test('pictures', async ({ browser, market }) => {
  test.setTimeout(120_000);
  await market.stop();
  await writeHistory(market, 240, 20);
  await market.start({ SEASON_LENGTH_MINUTES: '10080' });
  const stopBots = startBots(market.url);
  let trade: Buffer;
  try {
    const desktop = { locale: 'en', width: 1440, height: 900, scale: 1 };
    const phone = { locale: 'ar', width: 390, height: 844, scale: 2 };
    const [page, mobile] = await Promise.all([
      openMarket(browser, market.url, desktop),
      openMarket(browser, market.url, phone),
    ]);
    await page.waitForTimeout(15_000);
    await placeOrders(page);
    // The notices of the orders would cover the page.
    await page.waitForTimeout(9_000);
    trade = await page.screenshot();
    await mobile.evaluate(() => {
      scrollTo(0, 0);
    });
    await mobile.waitForTimeout(500);
    await saveAsWebp(browser, trade, 'trade.webp');
    await saveAsWebp(browser, await mobile.screenshot(), 'mobile-arabic.webp');
    await page.locator('.nav a[href="#/leaderboard"]').click();
    await page.waitForTimeout(1_500);
    await saveAsWebp(browser, await page.screenshot(), 'leaderboard.webp');
  } finally {
    await stopBots();
  }

  const logo = await readLogo();
  const font = dataUrl(
    'font/woff2',
    await readFile(
      path(
        '../../../node_modules/@fontsource-variable/hanken-grotesk/files/hanken-grotesk-latin-wght-normal.woff2',
      ),
    ),
  );
  const context = await browser.newContext({ viewport: { width: 1200, height: 630 } });
  const canvas = await context.newPage();
  await canvas.setContent(`<!doctype html><style>
    @font-face { font-family: Hanken; src: url(${font}); font-weight: 100 900; }
    body { margin: 0; width: 1200px; height: 630px; overflow: hidden; position: relative;
      background: #121214; color: #f3f2f7; font-family: Hanken; }
    .text { position: absolute; left: 64px; top: 64px; width: 420px; }
    .brand { display: flex; align-items: center; gap: 16px; font-size: 34px; font-weight: 650; }
    .brand img { width: 60px; }
    h1 { margin: 72px 0 24px; font-size: 60px; line-height: 1.08; font-weight: 650;
      letter-spacing: -0.02em; }
    p { margin: 0; font-size: 28px; line-height: 1.4; color: #a5a3b0; }
    .screen { position: absolute; left: 540px; top: 64px; width: 1040px; border-radius: 18px;
      border: 1px solid #303038; }
    </style>
    <div class="text"><div class="brand"><img src="${logo}" />Tickforge</div>
    <h1>A live market with fake money</h1>
    <p>Place orders, watch the book and see how prices form.</p></div>
    <img class="screen" src="${dataUrl('image/png', trade)}" />`);
  await canvas.evaluate(() => document.fonts.ready);
  await canvas.screenshot({ path: path('../public/preview.png') });

  await context.close();
});

test('icons', async ({ browser }) => {
  const logo = await readLogo();
  const canvas = await browser.newPage();
  /** `share` is the width of the logo compared to the icon. */
  const draw = async (size: number, share: number, background: string) => {
    await canvas.setViewportSize({ width: size, height: size });
    await canvas.setContent(
      `<!doctype html><style>body { margin: 0; height: 100vh; display: grid; place-items: center;
       background: ${background}; } img { display: block; width: ${share * 100}vw; }</style>
       <img src="${logo}" />`,
    );
    return canvas.screenshot({ omitBackground: true });
  };
  const save = (name: string, png: Buffer) => writeFile(path(`../public/${name}`), png);
  await save('favicon.ico', icon(await draw(32, 1, 'transparent'), 32));
  // Phones round the corners by themselves, on a background without transparency.
  await save('apple-touch-icon.png', await draw(180, 1, LOGO_BACKGROUND));
  for (const size of [192, 512]) {
    await save(`icon-${size}.png`, await draw(size, 1, 'transparent'));
    // Android cuts out any shape, but never less than the circle over 80% of the width.
    await save(`icon-maskable-${size}.png`, await draw(size, 0.8, LOGO_BACKGROUND));
  }
  await canvas.close();
});
