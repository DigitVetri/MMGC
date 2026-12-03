import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

/**
 * Stage 5 contracts: every takeover screen (placeholders until the tracks replace them) for a user who may see it — h1
 * present, not the 404 page, no serious / critical axe violations — light and dark, on every viewport project. Tracks
 * keep it green when they replace a placeholder (an id that does not exist must show an in-page message, not 404).
 */
const ID = '00000000-0000-4000-8000-000000000000';
const GROUPS: { storageState?: string; pages: string[] }[] = [
  // viewMd (default): takeover.view, moneyAtRisk.view, takeover.intelligence.view, lenders.manage
  { pages: ['/takeovers', `/takeovers/${ID}`, '/takeovers/money-at-risk', '/takeovers/intelligence', '/lenders', `/lenders/${ID}`] },
  // Operations: raise and funding
  { storageState: 'e2e/.auth/viewOps.json', pages: ['/takeovers/new', '/takeovers/funding'] },
  // Accounts: MMGC bank accounts (unavailable switch) and go-live takeovers (record)
  { storageState: 'e2e/.auth/viewAccounts.json', pages: ['/accounts/bank-accounts', '/takeovers/opening'] },
];

async function seriousViolations(page: Page) {
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  return r.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id}: ${v.help} (${v.nodes.length}) ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(' | ')}`);
}

for (const theme of ['light', 'dark'] as const) {
  for (const group of GROUPS) {
    test.describe(`stage 5, ${theme} mode${group.storageState ? `, ${group.storageState}` : ''}`, () => {
      if (group.storageState) test.use({ storageState: group.storageState });
      test.beforeEach(async ({ context, baseURL }) => {
        await context.addCookies([{ name: 'theme', value: theme, url: baseURL! }]);
      });
      for (const path of group.pages) {
        test(`accessibility: ${path}`, async ({ page }) => {
          await page.goto(path);
          await expect(page).toHaveURL(new RegExp(`${path.replace(/[/]/g, '\\/')}$`));
          await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
          await expect(page.getByRole('heading', { level: 1, name: 'Page not found' })).toHaveCount(0);
          await expect(page.locator('html')).toHaveClass(new RegExp(`\\b${theme}\\b`));
          expect(await seriousViolations(page)).toEqual([]);
        });
      }
    });
  }
  test.describe(`stage 5, ${theme} mode, no access`, () => {
    test.use({ storageState: 'e2e/.auth/viewOps.json' });
    test('Operations cannot open the intelligence report (MD / OH only)', async ({ page }) => {
      await page.goto('/takeovers/intelligence');
      await expect(page.getByRole('heading', { level: 1, name: 'Page not found' })).toBeVisible();
    });
  });
}
