import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { purchaseDb, seedPurchaseA11y, type PurchaseA11ySeed } from './purchase-seed';

/**
 * Stage 3b track D: the gold-purchase screens on every viewport project, light and dark — h1, no serious / critical axe
 * violations, no sideways scrolling (tables become cards on phones). MD (viewMd): stock, a purchase page, the purchase
 * settings; Operations (viewOps): the list, the CID step, the figures, a purchase waiting for its consent.
 */
const { db, pool } = purchaseDb();
let seed: PurchaseA11ySeed;
test.beforeAll(async () => { seed = await seedPurchaseA11y(db); });
test.afterAll(async () => { await pool.end(); });

async function seriousViolations(page: Page, include?: string) {
  const builder = new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']);
  const r = await (include ? builder.include(include) : builder).analyze();
  return r.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id}: ${v.help} (${v.nodes.length}) ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(' | ')}`);
}

async function check(page: Page, path: string, include?: string) {
  await page.goto(path);
  await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
  expect(await seriousViolations(page, include)).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
}

for (const theme of ['light', 'dark'] as const) {
  test.describe(`gold purchase screens, ${theme} mode`, () => {
    test.beforeEach(async ({ context, baseURL }) => {
      await context.addCookies([{ name: 'theme', value: theme, url: baseURL! }]);
    });
    test('the stock list', async ({ page }) => {
      await check(page, '/stock');
      await expect(page.getByText(/\d+ lots? · /)).toBeVisible();
    });
    test('a completed purchase (figures, jewels, consent, slip)', async ({ page }) => {
      await check(page, `/purchases/${seed.completedId}`);
      await expect(page.getByText('Completed — in stock').first()).toBeVisible();
    });
    test('the purchase settings (deductions editor and the three choices)', async ({ page }) => {
      await page.goto('/admin/settings');
      await expect(page.getByTestId('purchase-settings')).toBeVisible();
      expect(await seriousViolations(page, '[data-testid="purchase-settings"]')).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
    });
    test.describe('Operations', () => {
      test.use({ storageState: 'e2e/.auth/viewOps.json' });
      test('the purchase list', async ({ page }) => {
        await check(page, '/purchases');
        await expect(page.getByRole('link', { name: 'Buy gold' }).first()).toBeVisible();
      });
      test('buy gold: the CID step', async ({ page }) => { await check(page, '/purchases/new'); });
      test('buy gold: the figures of an appraisal', async ({ page }) => {
        await check(page, `/purchases/new?customer=${seed.customerId}&appraisal=${seed.appraisalId}`);
        await expect(page.getByRole('button', { name: 'Start the purchase' })).toBeVisible();
      });
      test('a purchase waiting for its signed consent (upload form)', async ({ page }) => {
        await check(page, `/purchases/${seed.draftId}`);
        await expect(page.getByLabel('Photograph the signed form')).toBeVisible();
      });
    });
  });
}
