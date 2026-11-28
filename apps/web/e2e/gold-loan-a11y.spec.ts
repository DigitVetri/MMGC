// Owner: 3a track F. The journey and loan screens with real (seeded) data on every screen size, light and dark:
// an h1, no serious/critical axe violations, no sideways scrolling, 44 px tap targets on phones.
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { seedGoldLoan, type GoldLoanSeed } from './gold-loan-seed';

let seed: GoldLoanSeed;
test.beforeAll(async () => { seed = await seedGoldLoan(); });

async function seriousViolations(page: Page) {
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  return r.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id}: ${v.help} (${v.nodes.length}) ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(' | ')}`);
}

async function check(page: Page, path: string) {
  await page.goto(path);
  await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
  await expect(page.getByRole('heading', { level: 1, name: 'Page not found' })).toHaveCount(0);
  expect(await seriousViolations(page)).toEqual([]);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow, `${path} scrolls sideways`).toBeLessThanOrEqual(1);
}

for (const theme of ['light', 'dark'] as const) {
  test.describe(`gold loan screens, ${theme}`, () => {
    test.beforeEach(async ({ context, baseURL }) => {
      await context.addCookies([{ name: 'theme', value: theme, url: baseURL! }]);
    });
    test.describe('as Operations', () => {
      test.use({ storageState: 'e2e/.auth/viewOps.json' });
      test('journey screens', async ({ page }) => {
        for (const path of ['/loans/new', '/loans/new?service=gold', `/loans/new?customer=${seed.customerId}`, `/loans/new?appraisal=${seed.appraisalId}`]) {
          await check(page, path);
        }
      });
      test('every choice step', async ({ page, viewport }) => {
        await page.goto(`/loans/new?appraisal=${seed.appraisalId}`);
        await page.evaluate(() => { try { localStorage.clear(); } catch { /* blocked */ } });
        await page.reload();
        for (const heading of ['Choose a scheme', 'How much does the customer need?', 'Documents', 'Check and submit']) {
          await expect(page.getByRole('heading', { name: heading })).toBeVisible();
          if (heading === 'How much does the customer need?') await page.getByLabel('Loan amount (₹)').fill('50,000');
          expect(await seriousViolations(page)).toEqual([]);
          if (viewport!.width < 640) {
            for (const b of await page.locator('main button:visible').all()) {
              expect((await b.boundingBox())!.height, `${heading}: ${await b.textContent()}`).toBeGreaterThanOrEqual(44);
            }
          }
          if (heading !== 'Check and submit') await page.getByRole('button', { name: 'Continue' }).click();
        }
      });
    });
    test.describe('as the viewing MD', () => {
      test('loans list, panel and loan page', async ({ page }) => {
        await check(page, '/loans');
        await check(page, `/loans?open=${seed.loanId}`);
        await check(page, `/loans/${seed.loanId}`);
        // The explanation drawer exists once the interest engine (track A) works out the amount.
        const explain = page.getByRole('button', { name: 'Explain this amount' });
        if (await explain.isVisible()) {
          await explain.click();
          await expect(page.getByRole('dialog', { name: 'How the amount is worked out' })).toBeVisible();
          expect(await seriousViolations(page)).toEqual([]);
        }
      });
    });
  });
}
