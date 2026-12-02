// Owner: 3b track A. Accessibility and layout of the track's screens on real data, every viewport, light and dark: the
// "Take a payment" panel on a loan, the split after "Show the split", today's receipts, a receipt, an imported loan
// waiting for its scheme, the imported-loans list, and the customer's credit card (Money tab). No serious or critical
// axe violations, no sideways scrolling, touch targets come from the shared components (≥ 44 px).
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { retirePayments, seedPaymentOn, seedPayments, type PaymentsSeed } from './payments-seed';

let seed: PaymentsSeed;
let paymentId: string;
test.beforeAll(async () => {
  seed = await seedPayments();
  paymentId = await seedPaymentOn(seed);
});
test.afterAll(async () => { await retirePayments(seed); });

async function check(page: Page) {
  await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
  await expect(page.getByRole('heading', { level: 1, name: 'Page not found' })).toHaveCount(0);
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  const serious = r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id}: ${v.help} (${v.nodes.length}) ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(' | ')}`);
  expect(serious).toEqual([]);
  const sideways = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(sideways).toBeLessThanOrEqual(1);
}

for (const theme of ['light', 'dark'] as const) {
  test.describe(`payments, ${theme} mode, Operations`, () => {
    test.use({ storageState: 'e2e/.auth/viewOps.json' });
    test.beforeEach(async ({ context, baseURL }) => {
      await context.addCookies([{ name: 'theme', value: theme, url: baseURL! }]);
    });
    test('the loan’s payment panel, before and after "Show the split"', async ({ page }) => {
      await page.goto(`/loans/${seed.loanId}`);
      const panel = page.getByRole('region', { name: 'Take a payment' });
      await expect(panel).toBeVisible();
      await check(page);
      await panel.getByLabel('Amount received (₹)').fill('1000');
      await panel.getByRole('button', { name: 'Show the split' }).click();
      await expect(panel.getByRole('region', { name: 'How this payment is split' })).toBeVisible();
      await check(page);
    });
    test('today’s receipts and one receipt', async ({ page }) => {
      await page.goto('/payments');
      await check(page);
      await page.goto(`/payments/${paymentId}`);
      await expect(page.getByRole('heading', { level: 1, name: /^Receipt EPAY-R\d+$/ })).toBeVisible();
      await check(page);
    });
  });

  test.describe(`payments, ${theme} mode, MD`, () => {
    test.beforeEach(async ({ context, baseURL }) => {
      await context.addCookies([{ name: 'theme', value: theme, url: baseURL! }]);
    });
    test('an imported loan waiting for its scheme, and the imported-loans list', async ({ page }) => {
      await page.goto(`/loans/${seed.importedLoanId}`);
      await expect(page.getByText(/has no scheme yet/)).toBeVisible();
      await check(page);
      await page.goto(`/admin/imported-loans?loan=${seed.importedLoanId}`);
      await expect(page.getByRole('heading', { level: 1, name: 'Imported loans' })).toBeVisible();
      await check(page);
    });
    test('the customer’s credit card (Money tab)', async ({ page }) => {
      await page.goto(`/customers/${seed.cid}?tab=money`);
      await expect(page.getByRole('heading', { name: 'Customer credit' })).toBeVisible();
      await check(page);
    });
  });
}
