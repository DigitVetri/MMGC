// T4 pages in the viewport x theme accessibility matrix (signed in as the viewing MD).
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { T4, seedT4 } from './t4-seed';

const PAGES = [
  `/customers/${T4.cid}`, `/customers/${T4.cid}?tab=loans`, `/customers/${T4.cid}?tab=documents`, `/customers/${T4.cid}?tab=notes`,
  `/customers/${T4.cid}?tab=timeline`, `/customers/${T4.cid}?tab=money`, '/customers/CID9999',
  '/complaints', '/complaints?open=new', '/referrals', '/referrals?open=new',
];

async function seriousViolations(page: Page) {
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  return r.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id}: ${v.help} (${v.nodes.length}) ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(' | ')}`);
}

test.beforeAll(async () => { await seedT4(); });

for (const theme of ['light', 'dark'] as const) {
  test.describe(`T4 ${theme} mode`, () => {
    test.beforeEach(async ({ context, baseURL }) => {
      await context.addCookies([{ name: 'theme', value: theme, url: baseURL! }]);
    });

    for (const path of PAGES) {
      test(`accessibility: ${path}`, async ({ page }) => {
        await page.goto(path);
        await expect(page.getByRole('heading', { level: 1 }).or(page.getByRole('dialog')).first()).toBeVisible();
        await expect(page.locator('html')).toHaveClass(new RegExp(`\\b${theme}\\b`));
        expect(await seriousViolations(page)).toEqual([]);
      });
    }

    test('accessibility: an imported loan\'s page with its "From the imported sheet" section', async ({ page }) => {
      await page.goto(`/customers/${T4.cid}?tab=loans`);
      await page.getByRole('link', { name: 'GRC 5970' }).click();
      await expect(page.getByRole('region', { name: 'From the imported sheet' })).toBeVisible();
      expect(await seriousViolations(page)).toEqual([]);
    });

    test('accessibility: the nominee editor open', async ({ page }) => {
      await page.goto(`/customers/${T4.cid}`);
      await page.getByRole('button', { name: 'Edit nominees' }).click();
      await page.getByRole('button', { name: 'Add nominee' }).click();
      expect(await seriousViolations(page)).toEqual([]);
    });
  });
}
