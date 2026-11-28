import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

const PAGES = ['/', '/admin/staff', '/admin/staff?open=new', '/admin/settings', '/admin/schemes', '/admin/gold-rates', '/admin/audit', '/account'];

async function seriousViolations(page: Page) {
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  return r.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id}: ${v.help} (${v.nodes.length}) ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(' | ')}`);
}

for (const theme of ['light', 'dark'] as const) {
  test.describe(`${theme} mode`, () => {
    test.beforeEach(async ({ context, baseURL }) => {
      await context.addCookies([{ name: 'theme', value: theme, url: baseURL! }]);
    });

    for (const path of PAGES) {
      test(`accessibility: ${path}`, async ({ page }) => {
        await page.goto(path);
        await expect(page.getByRole('heading', { level: 1 }).or(page.getByRole('dialog')).first()).toBeVisible();
        await expect(page.locator('html')).toHaveClass(new RegExp(`\\b${theme}\\b`));
        expect(await seriousViolations(page)).toEqual([]);
      });
    }

    test('accessibility: staff panel open on an existing record (every width)', async ({ page }) => {
      await page.goto('/admin/staff');
      const id = await page.locator('[data-row-id]').first().getAttribute('data-row-id');
      expect(id).toBeTruthy();
      await page.goto(`/admin/staff?open=${id}`);
      await expect(page.getByRole('dialog')).toBeVisible();
      expect(await seriousViolations(page)).toEqual([]);
    });

    test('accessibility: phone / tablet menu drawer open', async ({ page, viewport }) => {
      test.skip(viewport!.width >= 1024, 'Not applicable: the sidebar is always visible (no drawer) from 1024 px up');
      await page.goto('/');
      await page.getByRole('button', { name: 'Open menu' }).click();
      await expect(page.getByRole('link', { name: 'Settings' })).toBeVisible();
      expect(await seriousViolations(page)).toEqual([]);
    });

    test('accessibility: login page', async ({ browser, baseURL }) => {
      const ctx = await browser.newContext({ storageState: { cookies: [], origins: [] } });
      await ctx.addCookies([{ name: 'theme', value: theme, url: baseURL! }]);
      const page = await ctx.newPage();
      await page.goto('/login');
      expect(await seriousViolations(page)).toEqual([]);
      await ctx.close();
    });
  });
}
