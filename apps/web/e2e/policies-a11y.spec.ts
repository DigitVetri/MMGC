import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { seedPolicyEvidence } from './policies-seed';

// Track F screens with content — the policies page (a paused policy with its versions, the editor), the daily report
// with an auto-approval and its evidence, the request panel's policy evidence and the Settings slot — light and dark,
// every viewport, as the viewing MD (project default storage state). No serious / critical axe violations, no sideways
// scrolling of the page.
let seeded: Awaited<ReturnType<typeof seedPolicyEvidence>>;
test.beforeAll(async () => { seeded = await seedPolicyEvidence(); });

async function check(page: Page) {
  const scrollW = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(scrollW).toBeLessThanOrEqual(1);
  const res = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  const bad = res.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id}: ${v.help} ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(' | ')}`);
  expect(bad).toEqual([]);
}

for (const theme of ['light', 'dark'] as const) {
  test.describe(`policy screens, ${theme} mode`, () => {
    test.beforeEach(async ({ context, baseURL }) => {
      await context.addCookies([{ name: 'theme', value: theme, url: baseURL! }]);
    });

    test('policies page: a policy card with its versions open, and the editor for a new top-up policy', async ({ page }) => {
      await page.goto('/admin/policies');
      await expect(page.getByRole('heading', { level: 1, name: 'Auto-approval policies' })).toBeVisible();
      await expect(page.getByText(`${seeded.code} · Top-up`)).toBeVisible();
      const card = page.locator('details').filter({ hasText: 'Versions' }).first();
      await card.locator('summary').click();
      const editor = page.getByRole('form', { name: 'New policy' });
      await editor.getByLabel('Kind of policy').selectOption('TOP_UP');
      await expect(editor.getByLabel('Amount below ₹')).toBeVisible();
      await check(page);
    });

    test('daily report with an auto-approval and its evidence open', async ({ page }) => {
      await page.goto('/policies/report');
      await expect(page.getByRole('heading', { level: 1, name: 'Auto-approval report' })).toBeVisible();
      await page.locator('summary', { hasText: `Show what ${seeded.ref} was checked against` }).click();
      await expect(page.getByRole('region', { name: `Show what ${seeded.ref} was checked against` })).toBeVisible();
      await check(page);
    });

    test('request panel shows the policy and its evidence', async ({ page }) => {
      await page.goto(`/approvals?view=open&open=${seeded.requestId}`);
      await expect(page.getByRole('dialog').getByText(`Approved by policy ${seeded.code} v1`)).toBeVisible();
      await check(page);
    });

    test('Settings: the daily report time', async ({ page }) => {
      await page.goto('/admin/settings');
      await expect(page.getByRole('form', { name: 'Auto-approval report' })).toBeVisible();
      await check(page);
    });
  });
}
