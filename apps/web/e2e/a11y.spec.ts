import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

const PAGES = ['/', '/admin/staff', '/admin/staff?open=new', '/admin/settings', '/admin/schemes', '/admin/gold-rates', '/admin/audit', '/account'];

async function seriousViolations(page: Page) {
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  return r.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id}: ${v.help} (${v.nodes.length}) ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(' | ')}`);
}

for (const path of PAGES) {
  test(`accessibility: ${path}`, async ({ page }) => {
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1 }).or(page.getByRole('dialog')).first()).toBeVisible();
    expect(await seriousViolations(page)).toEqual([]);
  });
}

test('accessibility: staff side panel open on a record', async ({ page, viewport }) => {
  test.skip(viewport!.width < 640, 'Phones open the record full-screen; covered by the staff page scan');
  await page.goto('/admin/staff');
  await page.locator('[data-row-id]').first().click();
  await expect(page.getByRole('dialog')).toBeVisible();
  expect(await seriousViolations(page)).toEqual([]);
});

test('accessibility: phone / tablet menu drawer open', async ({ page, viewport }) => {
  test.skip(viewport!.width >= 1024, 'The sidebar is always visible on laptops');
  await page.goto('/');
  await page.getByRole('button', { name: 'Open menu' }).click();
  await expect(page.getByRole('link', { name: 'Settings' })).toBeVisible();
  expect(await seriousViolations(page)).toEqual([]);
});

test('accessibility: login page', async ({ browser }) => {
  const ctx = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  const page = await ctx.newPage();
  await page.goto('/login');
  expect(await seriousViolations(page)).toEqual([]);
  await ctx.close();
});
