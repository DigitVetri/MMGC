import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

/**
 * Stage 3b contracts: every servicing / purchase / EMI / policy screen (placeholders until the tracks replace them) for a
 * user who may see it — h1 present, not the 404 page, no serious / critical axe violations — light and dark, on every
 * viewport project. Tracks keep it green when they replace a placeholder (an id that does not exist shows an in-page
 * message, not 404).
 */
const ID = '00000000-0000-4000-8000-000000000000';
const GROUPS: { storageState?: string; pages: string[] }[] = [
  // The viewing MD.
  { pages: ['/admin/imported-loans', '/stock', '/loans/emi-overdue', '/admin/policies', '/policies/report', `/payments/${ID}`] },
  // Operations.
  {
    storageState: 'e2e/.auth/viewOps.json',
    pages: ['/loans/new', '/payments', '/loans/top-up', '/loans/top-up-eligible', `/loans/${ID}/top-up`, '/loans/renewals-due', '/loans/renew', `/loans/${ID}/renew`,
      '/loans/part-release', `/loans/${ID}/part-release`, '/loans/close', `/loans/${ID}/close`, '/purchases', '/purchases/new', `/purchases/${ID}`, '/loans/new/emi'],
  },
  // Locker (custody.handover.give).
  { storageState: 'e2e/.auth/locker1.json', pages: [`/loans/${ID}/hand-back`] },
];

async function seriousViolations(page: Page) {
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  return r.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id}: ${v.help} (${v.nodes.length}) ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(' | ')}`);
}

for (const theme of ['light', 'dark'] as const) {
  for (const group of GROUPS) {
    test.describe(`stage 3b, ${theme} mode${group.storageState ? `, ${group.storageState}` : ''}`, () => {
      if (group.storageState) test.use({ storageState: group.storageState });
      test.beforeEach(async ({ context, baseURL }) => {
        await context.addCookies([{ name: 'theme', value: theme, url: baseURL! }]);
      });
      for (const path of group.pages) {
        test(`accessibility: ${path}`, async ({ page }) => {
          await page.goto(path);
          await expect(page).toHaveURL(new RegExp(`${path.replace(/[/]/g, '\\/')}$`));
          await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
          await expect(page.getByRole('heading', { level: 1, name: 'Page not found' })).toHaveCount(0);
          await expect(page.locator('html')).toHaveClass(new RegExp(`\\b${theme}\\b`));
          expect(await seriousViolations(page)).toEqual([]);
        });
      }
    });
  }
}

// The servicing rules answered provisionally on 1 Dec 2026 (1.2–1.6; the product owner's answers, waiting for MMGC's
// confirmation) are shown read-only on Settings, marked provisional with their date — never as decided by MMGC.
test('Settings shows the provisional servicing rules, read-only', async ({ page }) => {
  await page.goto('/admin/settings');
  const list = page.getByTestId('provisional-rules');
  await expect(list.getByRole('heading', { name: 'Provisional servicing rules' })).toBeVisible();
  await expect(list.getByRole('listitem')).toHaveCount(5);
  await expect(list.getByText("Set provisionally on 1 Dec 2026 — waiting for MMGC's confirmation.")).toHaveCount(5);
  await expect(list.getByText(/decided/i)).toHaveCount(0);
  await expect(list.locator('input, select, textarea, button')).toHaveCount(0);
  const r = await new AxeBuilder({ page }).include('[data-testid="provisional-rules"]').withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  expect(r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => v.id)).toEqual([]);
});
