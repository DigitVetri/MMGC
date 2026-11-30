import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

/**
 * Stage 3a screens as an empty or not-found state (no data). Runs on all 6 viewports, light and dark. The filled
 * screens are checked by stage3a-journey-a11y.spec.ts (light, and dark on the main screens). Each page is opened by a
 * user who may see it: the viewing MD (project default) or a Stage 3a viewer whose session stage3a-auth.setup.ts saved.
 */
const ID = '00000000-0000-4000-8000-000000000000';
const GROUPS: { storageState?: string; pages: string[] }[] = [
  { pages: ['/loans', `/loans/${ID}`, '/approvals', '/accounts/ledger', '/admin/workflow', '/admin/templates'] },
  { storageState: 'e2e/.auth/viewOps.json', pages: ['/loans/new'] },
  { storageState: 'e2e/.auth/viewAppraiser.json', pages: ['/appraisals', `/appraisals/${ID}`] },
  { storageState: 'e2e/.auth/viewAccounts.json', pages: ['/accounts/payouts'] },
];

async function seriousViolations(page: Page) {
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  return r.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id}: ${v.help} (${v.nodes.length}) ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(' | ')}`);
}

for (const theme of ['light', 'dark'] as const) {
  for (const group of GROUPS) {
    test.describe(`stage 3a, ${theme} mode${group.storageState ? `, ${group.storageState}` : ''}`, () => {
      if (group.storageState) test.use({ storageState: group.storageState });
      test.beforeEach(async ({ context, baseURL }) => {
        await context.addCookies([{ name: 'theme', value: theme, url: baseURL! }]);
      });
      for (const path of group.pages) {
        test(`accessibility: ${path}`, async ({ page }) => {
          await page.goto(path);
          await expect(page).toHaveURL(new RegExp(`${path.replace(/[/]/g, '\\/')}$`));
          // The screen itself, not the 404 page a missing permission shows (tracks may replace a placeholder freely).
          await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
          await expect(page.getByRole('heading', { level: 1, name: 'Page not found' })).toHaveCount(0);
          await expect(page.locator('html')).toHaveClass(new RegExp(`\\b${theme}\\b`));
          expect(await seriousViolations(page)).toEqual([]);
        });
      }
    });
  }
}
