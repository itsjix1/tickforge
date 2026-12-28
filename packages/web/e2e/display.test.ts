import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { expect, joinMarket, test, type Market } from './support/market.ts';

const SCREENS = ['trade', 'portfolio', 'leaderboard', 'help'];
const WCAG = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

/** A market with a book, a trade, and a bot, so that every screen has contents. */
async function fillMarket(market: Market): Promise<void> {
  const [bot, person] = [await market.openTrader(), await market.openTrader()];
  await market.request('POST', '/v1/account/bot', bot.token);
  for (let level = 1; level <= 12; level += 1) {
    await bot.limit('sell', 10_000 + level * 10, 10 * level);
    await bot.limit('buy', 10_000 - level * 10, 10 * level);
  }
  await person.limit('buy', 10_010, 5);
  await person.limit('sell', 9_990, 5);
}

async function show(page: Page, screen: string): Promise<void> {
  await page.locator(`.nav a[href="#/${screen}"]`).click();
  await expect(page.locator('.nav a[aria-current=page]')).toHaveAttribute('href', `#/${screen}`);
  await expect(page.locator('.spinner')).toHaveCount(0);
}

async function expectAccessible(page: Page, what: string): Promise<void> {
  const { violations } = await new AxeBuilder({ page }).withTags(WCAG).analyze();
  const found = violations.map(({ id, nodes }) => `${id}: ${nodes.map((n) => n.html).join('\n')}`);
  expect(found, what).toEqual([]);
}

/** Sizes in pixels of all visible texts below the minimum of 12. */
const findSmallTexts = (page: Page) =>
  page.evaluate(() => {
    const small: string[] = [];
    for (const element of document.querySelectorAll<HTMLElement>('body *')) {
      const hasText = [...element.childNodes].some(
        (node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim() !== '',
      );
      if (hasText && parseFloat(getComputedStyle(element).fontSize) < 12) {
        small.push(element.outerHTML);
      }
    }
    return small;
  });

test('switches to Arabic and back', async ({ page, market }) => {
  await fillMarket(market);
  await joinMarket(page, market.url);
  await page.getByRole('button', { name: 'العربية' }).click();

  const html = page.locator('html');
  await expect(html).toHaveAttribute('dir', 'rtl');
  await expect(html).toHaveAttribute('lang', 'ar');
  await expect(page.getByRole('heading', { name: 'أمر جديد' })).toBeVisible();
  const [nav, content] = [page.locator('.nav'), page.locator('main')];
  expect((await nav.boundingBox())?.x).toBeGreaterThan((await content.boundingBox())?.x ?? 0);
  for (const selector of ['.chart-canvas', '.last-price .num', '.book-price .num']) {
    await expect(page.locator(selector).first()).toHaveCSS('direction', 'ltr');
  }
  await expect(page.getByLabel('السعر', { exact: true })).toHaveCSS('direction', 'ltr');

  await page.reload();
  await expect(html).toHaveAttribute('dir', 'rtl');
  await page.getByRole('button', { name: 'English' }).click();
  await expect(html).toHaveAttribute('dir', 'ltr');
  await expect(page.getByRole('heading', { name: 'Place an order' })).toBeVisible();
});

/**
 * Compares every nested rounded element with the rule, using only what the
 * browser has laid out. Pills and circles are left out.
 */
const findWrongCorners = (page: Page) =>
  page.evaluate(() => {
    const number = (text: string) => parseFloat(text) || 0;
    const radiusOf = (element: Element) => number(getComputedStyle(element).borderStartStartRadius);
    const isPill = (element: Element) => {
      const { borderStartStartRadius: radius } = getComputedStyle(element);
      return radius === '999px' || radius === '50%';
    };
    const rounded = [...document.querySelectorAll('body *')].filter(
      (element) => radiusOf(element) > 0 && !isPill(element) && element.checkVisibility(),
    );
    const wrong: string[] = [];
    let nested = 0;
    for (const element of rounded) {
      const container = element.parentElement?.closest('.card, .tour, .value-card');
      if (container === null || container === undefined) {
        continue;
      }
      nested += 1;
      const style = getComputedStyle(container);
      const outer = number(style.borderStartStartRadius);
      const isMark = element.matches('.swatch, .balance-bar span');
      const [box, around] = [element.getBoundingClientRect(), container.getBoundingClientRect()];
      const distance = isMark
        ? Math.min(box.top - around.top, around.bottom - box.bottom)
        : number(style.borderInlineStartWidth) + number(style.paddingInlineStart);
      const own = number(getComputedStyle(element).getPropertyValue('--own'));
      const progress = Math.min(1, Math.max(0, (distance / outer - 1.25) / 0.75));
      const expected =
        distance <= outer / 2 ? outer - distance : outer / 2 + (own - outer / 2) * progress;
      if (Math.abs(radiusOf(element) - expected) > 0.05) {
        wrong.push(`${element.className}: ${radiusOf(element)} instead of ${expected}`);
      }
    }
    return { nested, wrong };
  });

for (const width of [1440, 900, 360]) {
  test(`has concentric corners at ${width} pixels`, async ({ page, market }) => {
    await fillMarket(market);
    await page.setViewportSize({ width, height: 900 });
    await page.goto(market.url);
    await expect(page.locator('.preview')).toBeVisible();
    expect(await findWrongCorners(page)).toMatchObject({ wrong: [] });
    await page.getByRole('button', { name: 'Start with a demo account' }).click();
    await page.getByRole('button', { name: 'Skip tour' }).click();
    // One order that trades and one that waits, so that every screen has rows.
    for (const price of ['100.20', '90.00']) {
      await page.getByLabel('Price', { exact: true }).fill(price);
      await page.getByLabel('Quantity').fill('5');
      await page.getByRole('button', { name: 'Place buy order' }).click();
      await expect(page.locator('.form-result')).toContainText(/Bought|Order placed/);
    }
    let nested = 0;
    for (const screen of SCREENS) {
      await show(page, screen);
      const tabs = await page.locator('.trade-panels > .tabs button').all();
      for (const tab of [null, ...tabs]) {
        await tab?.click();
        const corners = await findWrongCorners(page);
        expect(corners.wrong, screen).toEqual([]);
        nested += corners.nested;
      }
    }
    expect(nested).toBeGreaterThan(30);
  });
}

test('uses digits of equal width for prices', async ({ page, market }) => {
  await joinMarket(page, market.url);
  const widths = await page.evaluate(async () => {
    await document.fonts.ready;
    const sample = document.createElement('span');
    sample.className = 'num';
    document.body.append(sample);
    const result = Array.from({ length: 10 }, (_, digit) => {
      sample.textContent = String(digit).repeat(20);
      return Math.round(sample.getBoundingClientRect().width);
    });
    sample.remove();
    return result;
  });
  expect(new Set(widths).size).toBe(1);
});

test('fits a window that is 360 pixels wide', async ({ page, market }) => {
  await fillMarket(market);
  await page.setViewportSize({ width: 360, height: 740 });
  await joinMarket(page, market.url);
  const nav = await page.locator('.nav').boundingBox();
  expect((nav?.y ?? 0) + (nav?.height ?? 0)).toBe(740);

  await page.getByRole('tab', { name: 'Book' }).click();
  await page.getByRole('button', { name: 'Use price 100.20' }).click();
  await expect(page.getByRole('tab', { name: 'Order', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(page.getByLabel('Price', { exact: true })).toHaveValue('100.20');
  await page.getByLabel('Quantity').fill('5');
  await page.getByRole('button', { name: 'Place buy order' }).click();
  await expect(page.getByText('Bought 5 at 100.10')).toBeVisible();

  for (const language of ['العربية', 'English']) {
    await page.getByRole('button', { name: language }).click();
    for (const screen of SCREENS) {
      await show(page, screen);
      const tabs = screen === 'trade' ? await page.locator('.trade-panels > .tabs button').all() : [];
      for (const tab of [null, ...tabs]) {
        await tab?.click();
        const width = await page.evaluate(() => document.documentElement.scrollWidth);
        expect(width, `${screen} after ${language}`).toBe(360);
      }
    }
  }
});

/** The sum of all movements that the page made by itself. */
const layoutShift = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<number>((resolve) => {
        let total = 0;
        new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) {
            total += (entry as PerformanceEntry & { value: number }).value;
          }
        }).observe({ type: 'layout-shift', buffered: true });
        setTimeout(() => {
          resolve(total);
        }, 500);
      }),
  );

for (const [width, height] of [
  [1440, 900],
  [390, 844],
] as const) {
  test(`does not jump while it loads in Arabic at ${width} pixels`, async ({ browser, market }) => {
    await fillMarket(market);
    const context = await browser.newContext({ locale: 'ar', viewport: { width, height } });
    const page = await context.newPage();
    await page.goto(market.url);
    await expect(page.locator('.preview')).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    // Up to 0.1 counts as good.
    expect(await layoutShift(page)).toBeLessThan(0.1);
    await context.close();
  });
}

test('shows what is selected in high contrast themes', async ({ page, market }) => {
  await fillMarket(market);
  await joinMarket(page, market.url);
  await page.emulateMedia({ forcedColors: 'active' });
  const background = (selector: string) =>
    page
      .locator(selector)
      .first()
      .evaluate((element) => getComputedStyle(element).backgroundColor);
  for (const [selected, other] of [
    ['.segment-buy span', '.segment-sell span'],
    ['.tabs [aria-selected=true]', '.tabs [aria-selected=false]'],
    ['.nav-link[aria-current=page]', '.nav-link:not([aria-current])'],
  ] as const) {
    expect(await background(selected), selected).not.toBe(await background(other));
  }
});

test('names the screens where nothing can hover', async ({ browser, market }) => {
  const context = await browser.newContext({
    hasTouch: true,
    isMobile: true,
    viewport: { width: 900, height: 1100 },
  });
  const page = await context.newPage();
  await joinMarket(page, market.url);
  for (const label of await page.locator('.nav-label').all()) {
    await expect(label).toHaveCSS('opacity', '1');
    const [text, rail] = [await label.boundingBox(), await page.locator('.nav').boundingBox()];
    expect(text?.x).toBeGreaterThanOrEqual(rail?.x ?? 0);
    expect((text?.x ?? 0) + (text?.width ?? 0)).toBeLessThanOrEqual(rail?.width ?? 0);
  }
  await context.close();
});

test('keeps long quantities away from the cancel button', async ({ page, market }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await joinMarket(page, market.url);
  await page.getByLabel('Price', { exact: true }).fill('0.01');
  await page.getByLabel('Quantity').fill('98765432');
  await page.getByRole('button', { name: 'Place buy order' }).click();
  for (const language of ['العربية', 'English']) {
    await page.locator('.trade-panels > .tabs button').last().click();
    const text = await page.locator('.order-filled').boundingBox();
    const button = await page.locator('.order-row .small-button').boundingBox();
    if (text === null || button === null) {
      throw new Error('The order is not shown');
    }
    const [left, right] = text.x < button.x ? [text, button] : [button, text];
    expect(right.x - (left.x + left.width)).toBeGreaterThanOrEqual(8);
    await page.getByRole('button', { name: language }).click();
  }
});

test('keeps large numbers in the order book apart', async ({ page, market }) => {
  const trader = await market.openTrader();
  await trader.limit('buy', 1, 98_765_432);
  await trader.limit('buy', 2, 300_000);
  await joinMarket(page, market.url);
  const gap = await page
    .locator('.book-row')
    .last()
    .evaluate((row) => {
      const [quantity, total] = [...row.querySelectorAll('.num')]
        .slice(-2)
        .map((number) => number.getBoundingClientRect());
      return (total?.left ?? 0) - (quantity?.right ?? 0);
    });
  expect(gap).toBeGreaterThanOrEqual(5);
});

test('keeps the trademark sign behind the name in Arabic', async ({ page, market }) => {
  await joinMarket(page, market.url);
  await page.getByRole('button', { name: 'العربية' }).click();
  const [name, sign] = await page.locator('.chart-notes a').evaluate((link) => {
    const node = link.firstChild as Text;
    return ['Charts', '\u2122'].map((part) => {
      const range = document.createRange();
      const start = node.data.indexOf(part);
      range.setStart(node, start);
      range.setEnd(node, start + part.length);
      return range.getBoundingClientRect().left;
    });
  });
  expect(sign).toBeGreaterThan(name ?? Infinity);
});

for (const [name, width] of [
  ['desktop', 1440],
  ['mobile', 360],
] as const) {
  test(`is accessible in both languages (${name})`, async ({ page, market }) => {
    await fillMarket(market);
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto(market.url);
    await expect(page.locator('.preview')).toBeVisible();
    await expectAccessible(page, 'welcome');
    await page.getByRole('button', { name: 'Start with a demo account' }).click();
    await expect(page.locator('.spinner')).toHaveCount(0);
    await expectAccessible(page, 'tour');
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Place buy order' }).click();
    await expect(page.getByText('Enter a quantity.')).toBeVisible();

    for (const language of ['en', 'ar']) {
      for (const screen of SCREENS) {
        await show(page, screen);
        await expectAccessible(page, `${screen} (${language})`);
        expect(await findSmallTexts(page)).toEqual([]);
      }
      if (width === 360) {
        await show(page, 'trade');
        for (const tab of await page.locator('.trade-panels > .tabs button').all()) {
          await tab.click();
          await expectAccessible(page, `panel (${language})`);
        }
      }
      await page.getByRole('button', { name: /العربية|English/ }).click();
    }
  });
}
