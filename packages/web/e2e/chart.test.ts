import type { Page } from '@playwright/test';
import { expect, test } from './support/market.ts';

interface DrawnLabels {
  count: number;
  readonly clipped: string[];
}

/**
 * Compares every text on the price scale with the edges of its canvas while it is drawn.
 * The scale is the narrow canvas to the right of the chart.
 */
const watchPriceLabels = (page: Page) =>
  page.addInitScript(() => {
    const labels: DrawnLabels = { count: 0, clipped: [] };
    Object.assign(window, { priceLabels: labels });
    const prototype = CanvasRenderingContext2D.prototype;
    // eslint-disable-next-line @typescript-eslint/unbound-method -- Called with its context.
    const fillText = prototype.fillText;
    prototype.fillText = function (text, x, y, maxWidth) {
      if (/^\d[\d,]*\.\d\d$/.test(text) && this.canvas.closest('.chart-canvas') !== null) {
        const box = this.measureText(text);
        const { a, d, e, f } = this.getTransform();
        const [left, right] = [x - box.actualBoundingBoxLeft, x + box.actualBoundingBoxRight];
        const [top, bottom] = [y - box.actualBoundingBoxAscent, y + box.actualBoundingBoxDescent];
        labels.count += 1;
        if (
          left * a + e < 0 ||
          right * a + e > this.canvas.width ||
          top * d + f < 0 ||
          bottom * d + f > this.canvas.height
        ) {
          labels.clipped.push(`${text} from ${top.toFixed(1)} to ${bottom.toFixed(1)}`);
        }
      }
      if (maxWidth === undefined) {
        fillText.call(this, text, x, y);
      } else {
        fillText.call(this, text, x, y, maxWidth);
      }
    };
  });

/** Waits until the chart has been drawn again. */
const nextFrame = (page: Page) =>
  page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve))));

const priceLabels = (page: Page) =>
  page.evaluate(() => (window as unknown as { priceLabels: DrawnLabels }).priceLabels);

const LANGUAGES = {
  en: { start: 'Start with a demo account', skip: 'Skip tour' },
  ar: { start: 'ابدأ بحساب تجريبي', skip: 'تخطَّ الجولة' },
};

for (const [name, viewport, deviceScaleFactor] of [
  ['desktop', { width: 1440, height: 900 }, 1],
  // A phone with 1080 x 2400 pixels.
  ['mobile', { width: 412, height: 915 }, 2.625],
] as const) {
  for (const [locale, text] of Object.entries(LANGUAGES)) {
    test(`never cuts off a price label (${name}, ${locale})`, async ({ browser, market }) => {
      const [seller, buyer] = [await market.openTrader(), await market.openTrader()];
      const context = await browser.newContext({ locale, viewport, deviceScaleFactor });
      const page = await context.newPage();
      await watchPriceLabels(page);
      await page.goto(market.url);
      await page.getByRole('button', { name: text.start }).click();
      await page.getByRole('button', { name: text.skip }).click();

      // Every new high moves the labels a little, so that some come close to the edges.
      for (let price = 10_000; price <= 10_500; price += 20) {
        await seller.limit('sell', price, 1);
        await buyer.limit('buy', price, 1);
        await expect(page.locator('.last-price .num')).toHaveText((price / 100).toFixed(2));
        await nextFrame(page);
      }
      const { count, clipped } = await priceLabels(page);
      // At least the latest price and one more for each of the 26 trades.
      expect(count).toBeGreaterThan(50);
      expect.soft(clipped).toEqual([]);

      // The label of the pointer, all the way from the upper edge to the lower one.
      const box = await page.locator('.chart-canvas').boundingBox();
      const [x, top, height] = [(box?.x ?? 0) + 100, box?.y ?? 0, box?.height ?? 0];
      for (let y = 1; y < height; y += y < 20 || y > height - 60 ? 2 : 20) {
        await page.mouse.move(x, top + y);
        await nextFrame(page);
      }
      const all = await priceLabels(page);
      expect(all.count).toBeGreaterThan(count);
      expect(all.clipped.slice(clipped.length)).toEqual([]);
      await context.close();
    });
  }
}
