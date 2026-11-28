import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { seedGoldLoanRequest, type SeededRequest } from './workflow-seed';

// Track C screens with content (a request panel open, the chain editor and escalation forms), light and dark, every
// viewport, as the viewing MD (project default storage state).
let r: SeededRequest;
test.beforeAll(async () => { r = await seedGoldLoanRequest('30000000'); });

for (const theme of ['light', 'dark'] as const) {
  test.describe(`workflow screens, ${theme} mode`, () => {
    test.beforeEach(async ({ context, baseURL }) => {
      await context.addCookies([{ name: 'theme', value: theme, url: baseURL! }]);
    });
    for (const path of ['/approvals?view=open&open=REQUEST', '/admin/workflow']) {
      test(`accessibility and layout: ${path.replace('REQUEST', 'id')}`, async ({ page }) => {
        await page.goto(path.replace('REQUEST', r.requestId));
        await expect(page.getByRole('heading', { level: 1, name: path.startsWith('/approvals') ? 'Approvals' : 'Approval chains' })).toBeVisible();
        if (path.startsWith('/approvals')) await expect(page.getByRole('dialog').getByText(r.ref).first()).toBeVisible();
        const scrollW = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        expect(scrollW).toBeLessThanOrEqual(1);
        const res = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
        const bad = res.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical')
          .map((v) => `${v.id}: ${v.help} ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(' | ')}`);
        expect(bad).toEqual([]);
      });
    }
  });
}
