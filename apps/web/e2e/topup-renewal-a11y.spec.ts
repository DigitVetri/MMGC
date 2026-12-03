import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { seedTopUpRenewal, topUpDb, type TopUpSeed } from './topup-renewal-seed';

/**
 * Stage 3b track B: the top-up and renewal screens on every viewport project, light and dark — h1, no serious / critical
 * axe violations, no sideways scrolling (tables become cards on phones). Operations raises top-ups and renewals; the MD
 * sees the settings forms.
 */
const { db, pool } = topUpDb();
let seed: TopUpSeed;
test.beforeAll(async () => { seed = await seedTopUpRenewal(db); });
test.afterAll(async () => { await pool.end(); });

async function seriousViolations(page: Page) {
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  return r.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id}: ${v.help} (${v.nodes.length}) ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(' | ')}`);
}

async function check(page: Page, path: string) {
  await page.goto(path);
  await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
  expect(await seriousViolations(page)).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
}

for (const theme of ['light', 'dark'] as const) {
  test.describe(`top-up and renewal screens, ${theme} mode`, () => {
    test.beforeEach(async ({ context, baseURL }) => {
      await context.addCookies([{ name: 'theme', value: theme, url: baseURL! }]);
    });
    test('the settings forms (MD)', async ({ page }) => {
      await check(page, '/admin/settings');
      await expect(page.getByTestId('topup-renewal-settings')).toBeVisible();
    });
    test.describe('Operations', () => {
      test.use({ storageState: 'e2e/.auth/viewOps.json' });
      test('the top-up eligible list', async ({ page }) => { await check(page, '/loans/top-up-eligible'); });
      test('the renewals due list', async ({ page }) => { await check(page, '/loans/renewals-due'); });
      test('a loan’s top-up page, with the figures checked', async ({ page }) => {
        await check(page, `/loans/${seed.topUpLoanId}/top-up`);
        await page.getByLabel('Top-up amount (₹)').fill('1,000');
        await page.getByRole('button', { name: 'Check the figures' }).click();
        await expect(page.getByTestId('topup-check')).toBeVisible();
        expect(await seriousViolations(page)).toEqual([]);
      });
      test('a loan’s renewal page', async ({ page }) => { await check(page, `/loans/${seed.dueLoanId}/renew`); });
      test('the start pages', async ({ page }) => {
        await check(page, '/loans/top-up');
        await check(page, '/loans/renew');
      });
    });
  });
}
