import { expectAccessible } from './support/accessibility.ts';
import { expect, joinMarket, test, type Market } from './support/market.ts';

const WEEK_MINUTES = 7 * 24 * 60;

/** Enough for the page and one other trader before the season is over. */
const COMMANDS = 8;

async function startWithSeasons(market: Market): Promise<void> {
  await market.stop();
  await market.start({
    SEASON_LENGTH_MINUTES: String(WEEK_MINUTES),
    SEASON_MAX_COMMANDS: String(COMMANDS),
  });
}

const TEXTS = {
  en: {
    first: 'Season 1',
    second: 'Season 2',
    left: /^\d+ d \d+ h left$/,
    started:
      'Season 2 has begun. Everybody starts again with the same balances. Your account and your name stay.',
    noOrders: 'No open orders. A limit order waits here until somebody trades with it.',
    choose: 'Season',
    ends: /^This season ends on \d\d\/\d\d at \d\d:\d\d, or earlier after 8 more orders and cancellations in the whole market\.$/,
    ended: /^Final result\. This season ended on \d\d\/\d\d at \d\d:\d\d\.$/,
    about: /^The market runs in seasons\./,
  },
  ar: {
    first: 'الموسم 1',
    second: 'الموسم 2',
    left: /^باقٍ \d+ ي \d+ س$/,
    started: 'بدأ الموسم 2. يبدأ الجميع من جديد بالرصيد نفسه، ويبقى حسابك واسمك كما هما.',
    noOrders: 'لا توجد أوامر مفتوحة. ينتظر الأمر محدد السعر هنا حتى يقبله أحد.',
    choose: 'الموسم',
    ends: /^ينتهي هذا الموسم يوم \d\d\/\d\d الساعة \d\d:\d\d، أو قبل ذلك بعد 8 من الأوامر والإلغاءات الإضافية في السوق كله\.$/,
    ended: /^النتيجة النهائية\. انتهى هذا الموسم يوم \d\d\/\d\d الساعة \d\d:\d\d\.$/,
    about: /^يعمل السوق على شكل مواسم\./,
  },
};

for (const [language, width] of [
  ['en', 1440],
  ['ar', 1440],
  ['en', 360],
  ['ar', 360],
] as const) {
  test(`moves to a new season (${language}, ${width} pixels)`, async ({ page, market }) => {
    const text = TEXTS[language];
    await startWithSeasons(market);
    await page.setViewportSize({ width, height: 900 });
    await joinMarket(page, market.url);
    if (language === 'ar') {
      await page.getByRole('button', { name: 'العربية' }).click();
    }
    const season = page.locator('.season:visible');
    await expect(season).toHaveCount(1);
    await expect(season.locator('span').first()).toHaveText(text.first);
    await expect(season.locator('span').last()).toHaveText(text.left);

    // The page buys five units and keeps one order open. Then others fill the log.
    const trader = await market.openTrader();
    await trader.limit('sell', 10_000, 5);
    const card = page.locator('.order-card');
    for (const [price, quantity] of [
      ['100.00', '5'],
      ['50.00', '1'],
    ] as const) {
      await card.locator('input[type=text]').first().fill(price);
      await card.locator('input[type=text]').last().fill(quantity);
      await card.locator('button[type=submit]').click();
      await expect(card.locator('.form-result')).toBeVisible();
    }
    await page.locator('.nav a[href="#/portfolio"]').click();
    // Names are always in Latin letters, unlike the amounts beside them.
    const ownName = page.locator('main bdi').filter({ hasText: /^[A-Z][a-z]+ [A-Z][a-z]+ \d+$/ });
    const name = await ownName.innerText();
    await page.locator('.nav a[href="#/trade"]').click();
    for (let count = 0; count < COMMANDS - 5; count += 1) {
      await trader.limit('sell', 20_000, 1);
    }

    await expect(page.getByText(text.started)).toBeVisible();
    await expect(season.locator('span').first()).toHaveText(text.second);
    await expectAccessible(page, 'the notice');

    // Everything of the old season has gone, without a reload.
    await expect(page.locator('.form-result')).toHaveCount(0);
    await expect(page.locator('.chart-card')).not.toContainText('100.00');
    await page.locator('.nav a[href="#/portfolio"]').click();
    await expect(page.locator('main')).toContainText('1,000,000.00');
    await expect(page.locator('main')).toContainText('10,000');
    await expect(ownName).toHaveText(name);

    await page.locator('.nav a[href="#/leaderboard"]').click();
    await expect(page.getByText(text.ends)).toBeVisible();
    await expect(page.locator('.ranking')).toHaveCount(0);
    await expectAccessible(page, 'the current leaderboard');
    await page.getByLabel(text.choose, { exact: true }).selectOption({ label: text.first });
    await expect(page.getByText(text.ended)).toBeVisible();
    await expect(page.locator('.ranking-own')).toContainText(name);
    await expect(page.locator('.own-rank')).toBeVisible();
    await expectAccessible(page, 'the final leaderboard');
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBe(0);

    await page.locator('.nav a[href="#/help"]').click();
    await expect(page.getByText(text.about)).toBeVisible();

    // The account survives, and the news is told only once.
    await page.reload();
    await expect(season.locator('span').first()).toHaveText(text.second);
    await expect(page.getByText(text.started)).toHaveCount(0);
  });
}

test('tells about a season that began while nobody was there', async ({ page, market }) => {
  await startWithSeasons(market);
  await joinMarket(page, market.url);
  await expect(page.locator('.season:visible')).toContainText('Season 1');
  await page.goto('about:blank');
  const trader = await market.openTrader();
  for (let count = 0; count < COMMANDS - 2; count += 1) {
    await trader.limit('sell', 20_000, 1);
  }
  await page.goto(market.url);
  await expect(page.getByText(TEXTS.en.started)).toBeVisible();
});

test('explains an order that comes too late for its season', async ({ page, market }) => {
  await startWithSeasons(market);
  await joinMarket(page, market.url);
  const trader = await market.openTrader();
  // The server never sees the first attempt, and the season ends before the next one.
  let isFirst = true;
  await page.route('**/v1/orders', async (route) => {
    if (isFirst && route.request().method() === 'POST') {
      isFirst = false;
      for (let count = 0; count < COMMANDS - 2; count += 1) {
        await trader.limit('sell', 20_000, 1);
      }
      await route.abort();
    } else {
      await route.continue();
    }
  });
  const card = page.locator('.order-card');
  await card.locator('input[type=text]').first().fill('50.00');
  await card.locator('input[type=text]').last().fill('1');
  await card.locator('button[type=submit]').click();
  await expect(
    card.getByText('The season of this order has ended, and the order with it.'),
  ).toBeVisible();
});

test('shows no season on a market without them', async ({ page, market }) => {
  await joinMarket(page, market.url);
  await expect(page.locator('.status-live')).toBeVisible();
  await expect(page.locator('.season')).toHaveCount(0);
  await page.locator('.nav a[href="#/leaderboard"]').click();
  await expect(page.getByText('Return since each account was opened.')).toBeVisible();
  await expect(page.locator('select')).toHaveCount(0);
});
