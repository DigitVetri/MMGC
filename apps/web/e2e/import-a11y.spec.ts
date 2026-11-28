import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { ensureImport } from './import-helpers';

async function seriousViolations(page: Page) {
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  return r.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id}: ${v.help} (${v.nodes.length}) ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(' | ')}`);
}

for (const theme of ['light', 'dark'] as const) {
  test.describe(`import screens, ${theme} mode`, () => {
    test.beforeEach(async ({ context, baseURL }) => {
      await context.addCookies([{ name: 'theme', value: theme, url: baseURL! }]);
    });

    test('accessibility: /admin/import (upload + list)', async ({ page }) => {
      await page.goto('/admin/import');
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      expect(await seriousViolations(page)).toEqual([]);
    });

    test('accessibility: mapping step', async ({ page, baseURL }) => {
      const id = await ensureImport(page, baseURL!, 'a11y-mapping');
      await page.goto(`/admin/import/${id}`);
      await expect(page.getByRole('button', { name: 'Confirm mapping' })).toBeVisible();
      expect(await seriousViolations(page)).toEqual([]);
    });

    test('accessibility: report with issues and an open decision form', async ({ page, baseURL }) => {
      test.setTimeout(180_000);
      const id = await ensureImport(page, baseURL!, 'a11y-report', { checked: true, messy: true });
      await page.goto(`/admin/import/${id}?subtotals=all`);
      await expect(page.getByRole('heading', { name: 'Issues' })).toBeVisible();
      await page.locator('summary', { hasText: /^Decide/ }).first().click();
      await page.locator('summary', { hasText: /^Accept all \d+ open/ }).first().click();
      expect(await seriousViolations(page)).toEqual([]);
    });
  });
}
