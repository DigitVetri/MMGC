import { expect, test, type Page } from '@playwright/test';
import { ensureImport } from './import-helpers';

async function noSidewaysScroll(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(1);
}

async function bigEnoughOnPhones(page: Page, width: number) {
  if (width >= 640) return;
  const buttons = page.locator('main').locator('button[type="submit"], summary, a[download]');
  const n = await buttons.count();
  for (let i = 0; i < n; i++) {
    const b = buttons.nth(i);
    if (!(await b.isVisible())) continue;
    const box = await b.boundingBox();
    expect(box!.height, `control #${i}`).toBeGreaterThanOrEqual(44);
  }
}

test('import list fits the screen; upload button is big enough to tap', async ({ page, viewport }) => {
  await page.goto('/admin/import');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await noSidewaysScroll(page);
  await bigEnoughOnPhones(page, viewport!.width);
});

test('mapping step and report fit the screen (tables become cards on phones)', async ({ page, viewport, baseURL }) => {
  test.setTimeout(180_000);
  const mapping = await ensureImport(page, baseURL!, 'responsive-mapping');
  await page.goto(`/admin/import/${mapping}`);
  await expect(page.getByRole('button', { name: 'Confirm mapping' })).toBeVisible();
  await noSidewaysScroll(page);
  await bigEnoughOnPhones(page, viewport!.width);
  const report = await ensureImport(page, baseURL!, 'responsive-report', { checked: true, messy: true });
  await page.goto(`/admin/import/${report}?subtotals=all`);
  await expect(page.getByRole('heading', { name: 'Issues' })).toBeVisible();
  await noSidewaysScroll(page);
  await bigEnoughOnPhones(page, viewport!.width);
  const header = page.locator('section', { hasText: 'Per-customer subtotal check' }).locator('thead').first();
  if (viewport!.width < 640) await expect(header).toBeHidden();
  else await expect(header).toBeVisible();
});
