import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { emiDb, seedEmi, type EmiSeed } from './emi-seed';

/**
 * Stage 3b track E: the EMI screens on every viewport project, light and dark — h1, no serious / critical axe
 * violations, no sideways scrolling (tables become cards on phones).
 */
const { db, pool } = emiDb();
let seed: EmiSeed;
test.beforeAll(async () => { seed = await seedEmi(db); });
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
  test.describe(`EMI screens, ${theme} mode`, () => {
    test.beforeEach(async ({ context, baseURL }) => {
      await context.addCookies([{ name: 'theme', value: theme, url: baseURL! }]);
    });
    test('the loan page of an EMI loan (schedule, dues, foreclosure quote, vehicle)', async ({ page }) => {
      await check(page, `/loans/${seed.pastLoanId}`);
      await expect(page.getByTestId('emi-schedule')).toBeVisible();
      await expect(page.getByTestId('vehicle-section')).toBeVisible();
    });
    test('the EMI overdue list', async ({ page }) => { await check(page, '/loans/emi-overdue'); });
    test('the scheme editor’s EMI section', async ({ page }) => {
      await check(page, `/admin/schemes?open=${seed.schemeId}`);
      await expect(page.getByTestId('emi-scheme-section')).toBeVisible();
    });
    test.describe('Operations', () => {
      test.use({ storageState: 'e2e/.auth/viewOps.json' });
      test('the EMI loan booking form', async ({ page }) => {
        await check(page, `/loans/new/emi?customer=${seed.customerId}`);
        await page.getByRole('radio', { name: 'Bike loan' }).check();
        await expect(page.getByLabel('Registration number')).toBeVisible();
        expect(await seriousViolations(page)).toEqual([]);
      });
    });
  });
}
