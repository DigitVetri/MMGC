import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

/**
 * Stage 4 contracts: every custody screen (placeholders until the tracks replace them) for a user who may see it —
 * h1 present, not the 404 page, no serious / critical axe violations — light and dark, on every viewport project.
 * Tracks keep it green when they replace a placeholder (an id that does not exist must show an in-page message, not 404).
 */
const ID = '00000000-0000-4000-8000-000000000000';
const GROUPS: { storageState?: string; pages: string[] }[] = [
  {
    pages: ['/custody', '/custody/lots', `/custody/lots/${ID}`, `/custody/freezes/${ID}`, '/custody/position', '/custody/audits', `/custody/audits/${ID}`,
      '/custody/locations', '/custody/insurance', '/custody/transit'],
  },
  { storageState: 'e2e/.auth/locker1.json', pages: ['/custody/handovers/new', `/custody/handovers/${ID}`, '/custody/opening'] },
  { storageState: 'e2e/.auth/runner.json', pages: ['/field'] },
];

async function seriousViolations(page: Page) {
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  return r.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id}: ${v.help} (${v.nodes.length}) ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(' | ')}`);
}

for (const theme of ['light', 'dark'] as const) {
  for (const group of GROUPS) {
    test.describe(`stage 4, ${theme} mode${group.storageState ? `, ${group.storageState}` : ''}`, () => {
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
  test.describe(`stage 4, ${theme} mode, the runner lands on /field`, () => {
    test.use({ storageState: 'e2e/.auth/runner.json' });
    test('home redirects a field runner to /field', async ({ page }) => {
      await page.goto('/');
      await expect(page).toHaveURL(/\/field$/);
    });
  });
}
