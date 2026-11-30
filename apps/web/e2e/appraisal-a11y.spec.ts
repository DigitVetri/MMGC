import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { IDS, seedA11yAppraisals } from './appraisal-data';

/**
 * Owner: 3a track B. The appraisal screens with real data on all 6 viewports, light and dark: no serious/critical axe
 * violations, no sideways scrolling, and on phones the main buttons are at least 44 px tall.
 */
const GROUPS: { storageState?: string; pages: string[] }[] = [
  { storageState: 'e2e/.auth/viewAppraiser.json', pages: ['/appraisals', `/appraisals/${IDS.draft}`, `/appraisals/${IDS.completed}`] },
  { pages: ['/appraisals/settings'] },
];

async function seriousViolations(page: Page) {
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  return r.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id}: ${v.help} (${v.nodes.length}) ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(' | ')}`);
}

test.beforeAll(async () => { await seedA11yAppraisals(); });

for (const theme of ['light', 'dark'] as const) {
  for (const group of GROUPS) {
    test.describe(`appraisal, ${theme} mode${group.storageState ? `, ${group.storageState}` : ''}`, () => {
      if (group.storageState) test.use({ storageState: group.storageState });
      test.beforeEach(async ({ context, baseURL }) => {
        await context.addCookies([{ name: 'theme', value: theme, url: baseURL! }]);
      });
      for (const path of group.pages) {
        test(`accessible and fits the screen: ${path}`, async ({ page, viewport }) => {
          await page.goto(path);
          await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
          await expect(page.getByRole('heading', { level: 1, name: 'Page not found' })).toHaveCount(0);
          await expect(page.locator('html')).toHaveClass(new RegExp(`\\b${theme}\\b`));
          expect(await seriousViolations(page)).toEqual([]);
          const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
          expect(overflow).toBeLessThanOrEqual(1);
          if (viewport!.width < 640) {
            const buttons = page.locator('main').locator('button[type="submit"], button:has-text("Complete appraisal"), label:has(input[type="file"])');
            for (let i = 0; i < (await buttons.count()); i++) {
              const b = buttons.nth(i);
              if (!(await b.isVisible())) continue;
              expect((await b.boundingBox())!.height, `${path} control #${i}`).toBeGreaterThanOrEqual(44);
            }
          }
        });
      }
    });
  }
}
