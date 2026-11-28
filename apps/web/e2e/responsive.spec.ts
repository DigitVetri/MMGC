import { expect, test } from '@playwright/test';

const PAGES = ['/', '/admin/staff', '/admin/settings', '/admin/schemes', '/admin/gold-rates', '/admin/audit', '/admin/org', '/account', '/search?q=MD'];

for (const path of PAGES) {
  test(`no sideways scrolling on ${path}`, async ({ page }) => {
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(1);
  });
}

test('navigation fits the screen: sidebar on laptops, menu button + closing drawer on phones and tablets', async ({ page, viewport }) => {
  await page.goto('/');
  const menu = page.getByRole('button', { name: 'Open menu' });
  if (viewport!.width >= 1024) {
    await expect(page.getByRole('navigation', { name: 'Main' }).first()).toBeVisible();
    await expect(menu).toBeHidden();
  } else {
    await menu.click();
    await expect(page.getByRole('link', { name: 'Settings' })).toBeVisible();
    await page.getByRole('button', { name: 'Close menu' }).click();
    await expect(page.getByRole('link', { name: 'Settings' })).toBeHidden();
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

test('main actions on each page are at least 44px tall on phones', async ({ page, viewport }) => {
  test.skip(viewport!.width >= 640, 'Phone sizing rule: only applies below 640 px');
  for (const path of ['/admin/staff', '/admin/settings', '/admin/schemes', '/admin/gold-rates', '/admin/audit', '/admin/org', '/account']) {
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    const main = page.locator('main');
    const buttons = main.locator('button[type="submit"], a[href*="open=new"]');
    const n = await buttons.count();
    for (let i = 0; i < n; i++) {
      const b = buttons.nth(i);
      if (!(await b.isVisible())) continue;
      const box = await b.boundingBox();
      expect(box!.height, `${path} button #${i}`).toBeGreaterThanOrEqual(44);
    }
  }
});
