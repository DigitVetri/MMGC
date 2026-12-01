// T4 pages at every viewport: no sideways scrolling, tables become cards on phones, tap targets ≥ 44px.
import { expect, test } from '@playwright/test';
import { T4, seedT4 } from './t4-seed';

const PAGES = [
  `/customers/${T4.cid}`, `/customers/${T4.cid}?tab=loans`, `/customers/${T4.cid}?tab=notes`, `/customers/${T4.cid}?tab=timeline`,
  '/complaints', '/referrals',
];

test.beforeAll(async () => { await seedT4(); });

for (const path of PAGES) {
  test(`no sideways scrolling on ${path}`, async ({ page }) => {
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(1);
  });
}

test('no sideways scrolling on an imported loan\'s page with its sheet values', async ({ page }) => {
  await page.goto(`/customers/${T4.cid}?tab=loans`);
  await page.getByRole('link', { name: 'GRC 5970' }).click();
  await expect(page.getByRole('region', { name: 'From the imported sheet' })).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(1);
});

test('the loans list is cards on phones; tabs, loan links and submit buttons are big enough to tap', async ({ page, viewport }) => {
  await page.goto(`/customers/${T4.cid}?tab=loans`);
  const header = page.getByRole('table', { name: "This customer's loans" }).locator('thead');
  if (viewport!.width < 640) await expect(header).toBeHidden();
  else await expect(header).toBeVisible();
  test.skip(viewport!.width >= 640, 'Phone sizing rule: only applies below 640 px');
  const targets = [
    page.getByRole('navigation', { name: 'Customer sections' }).getByRole('link').first(),
    page.getByRole('link', { name: 'GRC 5970' }),
  ];
  for (const t of targets) expect((await t.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  for (const path of [`/customers/${T4.cid}?tab=notes`, '/complaints?open=new', '/referrals?open=new']) {
    await page.goto(path);
    const buttons = page.locator('button[type="submit"]');
    const n = await buttons.count();
    for (let i = 0; i < n; i++) {
      const b = buttons.nth(i);
      if (!(await b.isVisible())) continue;
      expect((await b.boundingBox())!.height, `${path} button #${i}`).toBeGreaterThanOrEqual(44);
    }
  }
});
