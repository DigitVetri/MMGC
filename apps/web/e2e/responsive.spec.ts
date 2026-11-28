import { expect, test } from '@playwright/test';

const PAGES = ['/', '/admin/staff', '/admin/settings', '/admin/schemes', '/admin/gold-rates', '/admin/audit', '/account', '/search?q=MD'];

for (const path of PAGES) {
  test(`no sideways scrolling on ${path}`, async ({ page }) => {
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(1);
  });
}

test('navigation fits the screen: sidebar on laptops, menu button on phones and tablets', async ({ page, viewport }) => {
  await page.goto('/');
  if (viewport!.width >= 1024) {
    await expect(page.getByRole('navigation', { name: 'Main' }).first()).toBeVisible();
  } else {
    await page.getByRole('button', { name: 'Open menu' }).click();
    await expect(page.getByRole('link', { name: 'Settings' })).toBeVisible();
    await page.getByRole('button', { name: 'Close menu' }).click();
  }
});

test('staff list: table on wide screens, cards on phones; primary buttons are big enough to tap', async ({ page, viewport }) => {
  await page.goto('/admin/staff');
  const header = page.locator('thead').first();
  if (viewport!.width < 640) await expect(header).toBeHidden();
  else await expect(header).toBeVisible();
  const box = await page.getByRole('link', { name: 'Add staff' }).boundingBox();
  if (viewport!.width < 640) expect(box!.height).toBeGreaterThanOrEqual(44);
});
