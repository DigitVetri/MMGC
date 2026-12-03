import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { e2eDb } from './payouts-seed';
import { seedServicingLoan, type ServicingLoanSeed } from './part-release-closing-seed';

// Track C screens with real data, on every viewport, light and dark: no serious / critical axe violations, no sideways
// scroll on phones, the h1 present. Operations (viewOps) for part release and closing; Locker for the hand-back.
let s: ServicingLoanSeed;
test.beforeAll(async () => {
  const db = e2eDb();
  s = await seedServicingLoan(db.db);
  await db.pool.end();
});

async function check(page: Page) {
  await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
  await expect(page.getByRole('heading', { level: 1, name: 'Page not found' })).toHaveCount(0);
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  expect(r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${v.id} ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`)).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
}

for (const theme of ['light', 'dark'] as const) {
  test.describe(`part release and closing, ${theme}`, () => {
    test.beforeEach(async ({ context, baseURL }) => { await context.addCookies([{ name: 'theme', value: theme, url: baseURL! }]); });
    test.describe('Operations', () => {
      test.use({ storageState: 'e2e/.auth/viewOps.json' });
      test('close screen', async ({ page }) => {
        await page.goto(`/loans/${s.loanId}/close`);
        await expect(page.getByTestId('closing-quote')).toContainText('₹91,350.00');
        await check(page);
      });
      test('part-release picker with a live quote', async ({ page }) => {
        await page.goto(`/loans/${s.loanId}/part-release`);
        await page.getByLabel(/1\. Chain/).check();
        await expect(page.getByTestId('part-release-quote')).toContainText('₹50,450.00');
        await check(page);
      });
      test('loan page with the part release / close actions', async ({ page }) => {
        await page.goto(`/loans/${s.loanId}`);
        await expect(page.getByRole('heading', { name: 'Part release and closing' })).toBeVisible();
        await check(page);
      });
      test('find a loan to close', async ({ page }) => {
        await page.goto(`/loans/close?q=${encodeURIComponent(s.subHead)}`);
        await check(page);
      });
    });
    test.describe('Locker', () => {
      test.use({ storageState: 'e2e/.auth/locker1.json' });
      test('hand-back screen', async ({ page }) => {
        await page.goto(`/loans/${s.loanId}/hand-back`);
        await check(page);
      });
    });
  });
}
