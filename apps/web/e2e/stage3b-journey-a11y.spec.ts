import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

// H (3b integration): the screens the integration changed, on every viewport, light and dark — Settings with the new
// "Loan closing" rounding setting, the gold-rate page (an MD sets a rate alone), the imported-loans list (one MD
// assigns). No serious / critical axe violations, no sideways scroll on phones, the h1 present. Signed in as the MD.
async function check(page: Page) {
  await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
  await expect(page.getByRole('heading', { level: 1, name: 'Page not found' })).toHaveCount(0);
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  expect(r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${v.id} ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`)).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
}

for (const theme of ['light', 'dark'] as const) {
  test.describe(`3b integration screens, ${theme}`, () => {
    test.beforeEach(async ({ context, baseURL }) => { await context.addCookies([{ name: 'theme', value: theme, url: baseURL! }]); });
    test('settings: the loan closing rounding setting', async ({ page }) => {
      await page.goto('/admin/settings');
      await expect(page.getByTestId('closing-settings')).toBeVisible();
      // Final review P-M19: named in words; the internal key is not shown.
      await expect(page.getByTestId('closing-settings').getByText('closing.roundingTolerancePaise')).toHaveCount(0);
      await check(page);
    });
    test('gold rates', async ({ page }) => {
      await page.goto('/admin/gold-rates');
      await check(page);
    });
    test('imported loans', async ({ page }) => {
      await page.goto('/admin/imported-loans');
      await check(page);
    });
  });
}
