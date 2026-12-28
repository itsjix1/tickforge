import type { Page } from '@playwright/test';
import { expect, joinMarket, test } from './support/market.ts';

const switchTo = async (page: Page, language: string) => {
  if (language === 'ar') {
    await page.getByRole('button', { name: 'العربية' }).click();
  }
};

for (const { language, start, accounts, order, connections } of [
  {
    language: 'en',
    start: 'Start with a demo account',
    accounts: /^Many accounts were opened from your network\. You can open the next one at \d\d:\d\d\.$/,
    order: 'Not placed: too many requests in a short time. Wait a moment and try again.',
    connections: 'There are too many connections from your network. We will try again in a moment.',
  },
  {
    language: 'ar',
    start: 'ابدأ بحساب تجريبي',
    accounts: /^فُتحت حسابات كثيرة من شبكتك\. يمكنك فتح الحساب التالي عند الساعة \d\d:\d\d\.$/,
    order: 'لم يُوضع الأمر: طلبات كثيرة في وقت قصير. انتظر قليلًا ثم حاول مجددًا.',
    connections: 'عدد الاتصالات من شبكتك كبير جدًا. سنحاول مجددًا بعد لحظات.',
  },
]) {
  test(`explains every limit in plain words (${language})`, async ({ page, market, context }) => {
    await market.stop();
    await market.start({
      RATE_LIMIT_NEW_ACCOUNTS_PER_IP: '1',
      RATE_LIMIT_REQUESTS_PER_ACCOUNT: '6',
      STREAM_MAX_CONNECTIONS_PER_IP: '1',
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await joinMarket(page, market.url);
    await switchTo(page, language);

    const card = page.locator('.order-card');
    await expect(async () => {
      await card.locator('input[type=text]').first().fill('5.00');
      await card.locator('input[type=text]').last().fill('1');
      await card.locator('button[type=submit]').click();
      await expect(card.getByText(order)).toBeVisible({ timeout: 500 });
    }).toPass();

    // A second page of the same network, first with a new visitor.
    const second = await context.newPage();
    await second.goto(market.url);
    await expect(second.getByText(connections)).toBeVisible();
    await page.close();
    await second.evaluate(() => {
      localStorage.clear();
    });
    await second.reload();
    await switchTo(second, language);
    await second.getByRole('button', { name: start }).click();
    await expect(second.getByRole('alert')).toHaveText(accounts);
    await expect(second.getByRole('button', { name: start })).toBeEnabled();
  });
}
