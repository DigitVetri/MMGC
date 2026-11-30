// Owner: 3a track F. The journey and loan screens with real (seeded) data on every screen size, light and dark:
// an h1, no serious/critical axe violations, no sideways scrolling, 44 px tap targets (buttons and links) on phones.
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { retireGoldLoanSeed, seedGoldLoan, type GoldLoanSeed } from './gold-loan-seed';

let seed: GoldLoanSeed;
test.beforeAll(async () => { seed = await seedGoldLoan(); });
test.afterAll(async () => { await retireGoldLoanSeed(seed); });

async function seriousViolations(page: Page) {
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  return r.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id}: ${v.help} (${v.nodes.length}) ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(' | ')}`);
}

/** On phones every button and link in the page body is at least 44 px tall. */
async function tapTargets(page: Page, where: string) {
  if (page.viewportSize()!.width >= 640) return;
  for (const el of await page.locator('main button:visible, main a:visible').all()) {
    expect((await el.boundingBox())!.height, `${where}: ${(await el.textContent())?.trim()}`).toBeGreaterThanOrEqual(44);
  }
}

async function check(page: Page, path: string) {
  await page.goto(path);
  await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
  await expect(page.getByRole('heading', { level: 1, name: 'Page not found' })).toHaveCount(0);
  expect(await seriousViolations(page)).toEqual([]);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow, `${path} scrolls sideways`).toBeLessThanOrEqual(1);
  await tapTargets(page, path);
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
      test('every choice step', async ({ page }) => {
        await page.goto(`/loans/new?appraisal=${seed.appraisalId}`);
        await page.evaluate(() => { try { localStorage.clear(); } catch { /* blocked */ } });
        await page.reload();
        const steps = { 'Choose a scheme': 'Scheme', 'How much does the customer need?': 'Amount', Documents: 'Documents', 'Check and submit': 'Review' };
        for (const [heading, step] of Object.entries(steps)) {
          await expect(page.getByRole('heading', { name: heading })).toBeVisible();
          await expect(page.getByRole('navigation', { name: 'Gold loan steps' }).locator('[aria-current="step"]')).toHaveText(new RegExp(step));
          if (heading === 'How much does the customer need?') await page.getByLabel('Loan amount (₹)').fill('50,000');
          // The one step indicator marks the live step.
          await expect(page.getByRole('navigation', { name: 'Gold loan steps' }).locator('[aria-current="step"]')).toHaveCount(1);
          expect(await seriousViolations(page)).toEqual([]);
          await tapTargets(page, heading);
          if (heading !== 'Check and submit') await page.getByRole('button', { name: 'Continue' }).click();
        }
      });
    });
    test.describe('as the viewing MD', () => {
      test('loans list, panel and loan page', async ({ page }) => {
        await check(page, '/loans');
        await check(page, `/loans?open=${seed.loanId}`);
        await check(page, `/loans/${seed.loanId}`);
        // The seeded loan's scheme is bookable, so the interest engine (track A) works the amount out: the drawer is always there.
        await expect(page.getByText(/The amount due (cannot|could not) be worked out/)).toHaveCount(0);
        await page.getByRole('button', { name: 'Explain this amount' }).click();
        await expect(page.getByRole('dialog', { name: 'How the amount is worked out' })).toBeVisible();
        expect(await seriousViolations(page)).toEqual([]);
      });
    });
  });
}
