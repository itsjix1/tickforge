import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import type { Browser } from '@playwright/test';
import { startBots, test, watchForErrors, writeHistory, expect } from './support/market.ts';

/** Gitignored. Shows every screen in both languages and three window sizes. */
const DIRECTORY = fileURLToPath(new URL('../../../.tmp/screenshots/', import.meta.url));

const SIZES = {
  desktop: { width: 1440, height: 900 },
  tablet: { width: 900, height: 1100 },
  mobile: { width: 360, height: 740 },
};
const LANGUAGES = {
  en: { start: 'Start with a demo account', skip: 'Skip tour', next: 'Next', buy: 'Place buy order' },
  ar: { start: 'ابدأ بحساب تجريبي', skip: 'تخطَّ الجولة', next: 'التالي', buy: 'تأكيد أمر الشراء' },
};

type Language = keyof typeof LANGUAGES;
type Size = keyof typeof SIZES;

async function visit(browser: Browser, url: string, language: Language, size: Size) {
  const text = LANGUAGES[language];
  const context = await browser.newContext({
    viewport: SIZES[size],
    locale: language,
    deviceScaleFactor: size === 'mobile' ? 2 : 1,
  });
  const page = await context.newPage();
  const errors = watchForErrors(page);
  const save = (name: string) =>
    page.screenshot({ path: `${DIRECTORY}${size}-${language}-${name}.png` });
  /** With a window as high as the page, so that the bottom bar stays at the bottom. */
  const saveWhole = async (name: string) => {
    const height = await page.evaluate(() => document.documentElement.scrollHeight);
    await page.setViewportSize({ width: SIZES[size].width, height });
    await page.waitForTimeout(200);
    await save(name);
    await page.setViewportSize(SIZES[size]);
  };
  await page.goto(url);
  await page.waitForTimeout(300);
  await save('1-welcome');
  await page.getByRole('button', { name: text.start }).click();
  await page.waitForTimeout(1_500);
  await save('2-tour');
  await page.getByRole('button', { name: text.next }).click();
  await page.waitForTimeout(300);
  await save('2-tour-book');
  await page.getByRole('button', { name: text.skip }).click();

  // One order that waits far from the market, and one that trades at once.
  const inputs = page.locator('.order-card input[type=text]');
  await inputs.nth(0).fill('95.50');
  await inputs.nth(1).fill('1200');
  await page.getByRole('button', { name: text.buy }).click();
  await page.waitForTimeout(800);
  await page.locator('.order-card input[value=market]').check({ force: true });
  await inputs.nth(0).fill('25');
  await page.getByRole('button', { name: text.buy }).click();
  await page.waitForTimeout(1_200);
  await page.locator('.order-card input[value=limit]').check({ force: true });
  await page.evaluate(() => {
    scrollTo(0, 0);
  });
  await inputs.nth(1).fill('50');
  await page.waitForTimeout(500);
  await save('3-trade');
  if (size === 'mobile') {
    for (const [index, name] of ['order', 'book', 'trades', 'activity'].entries()) {
      await page.locator('.trade-panels > .tabs button').nth(index).click();
      await page.waitForTimeout(300);
      await saveWhole(`3-trade-${name}`);
    }
  }
  for (const [name, hash] of [
    ['4-portfolio', '#/portfolio'],
    ['5-leaderboard', '#/leaderboard'],
    ['6-help', '#/help'],
  ] as const) {
    await page.locator(`.nav a[href="${hash}"]`).click();
    await page.waitForTimeout(1_200);
    await saveWhole(name);
  }
  expect(errors).toEqual([]);
  await context.close();
}

test('screenshots', async ({ browser, market }) => {
  test.setTimeout(120_000);
  await mkdir(DIRECTORY, { recursive: true });
  await market.stop();
  await writeHistory(market, 240);
  await market.start({ SEASON_LENGTH_MINUTES: '10080' });
  const stopBots = await startBots(market.url);
  try {
    // Gives the bots somebody to trade for before the first picture.
    const watcher = await browser.newPage();
    await watcher.goto(market.url);
    await watcher.getByRole('button', { name: LANGUAGES.en.start }).click();
    await watcher.waitForTimeout(12_000);
    for (const language of ['en', 'ar'] as const) {
      await Promise.all([
        visit(browser, market.url, language, 'desktop'),
        visit(browser, market.url, language, 'mobile'),
        visit(browser, market.url, language, 'tablet'),
      ]);
    }
    await watcher.close();
  } finally {
    await stopBots();
  }
});
