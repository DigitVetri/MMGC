// Owner: T3. The documents view in the viewport matrix (6 sizes × light/dark): axe, no sideways scroll, tap sizes.
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { E2E } from './fixtures';
import { seedCustomer } from './documents-seed';

const CID = 'CID9201';
const PATH = `/customers/${CID}/documents`;

test.beforeAll(async () => {
  await seedCustomer({ cid: CID, branch: 'HO', fullName: 'Meena Raj', whatsapp: '9876500002', withDocumentBy: E2E.viewMd.mobile });
});

async function seriousViolations(page: Page) {
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  return r.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id}: ${v.help} (${v.nodes.length}) ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(' | ')}`);
}

async function openEverything(page: Page) {
  await page.goto(PATH);
  await expect(page.getByRole('heading', { level: 1, name: 'Documents' })).toBeVisible();
  await page.getByRole('button', { name: 'Upload a document' }).click();
  await page.getByRole('button', { name: /Details of PAN card/ }).click();
  await expect(page.getByRole('button', { name: 'Confirm details' })).toBeVisible();
}

for (const theme of ['light', 'dark'] as const) {
  test(`accessibility: document checklist settings (${theme})`, async ({ page, context, baseURL }) => {
    await context.addCookies([{ name: 'theme', value: theme, url: baseURL! }]);
    await page.goto('/admin/document-checklists');
    await expect(page.getByRole('heading', { level: 1, name: 'Document checklists' })).toBeVisible();
    expect(await seriousViolations(page)).toEqual([]);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(1);
  });

  test(`accessibility: documents view, everything open (${theme})`, async ({ page, context, baseURL }) => {
    await context.addCookies([{ name: 'theme', value: theme, url: baseURL! }]);
    await openEverything(page);
    await expect(page.locator('html')).toHaveClass(new RegExp(`\\b${theme}\\b`));
    expect(await seriousViolations(page)).toEqual([]);
  });
}

test('documents view: no sideways scrolling and big enough tap targets on phones', async ({ page, viewport }) => {
  await openEverything(page);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(1);
  if (viewport!.width >= 640) return;
  const targets = page.locator('main').locator('button, a[class*="rounded-lg"], label:has(input[type="radio"])');
  const n = await targets.count();
  for (let i = 0; i < n; i++) {
    const b = targets.nth(i);
    if (!(await b.isVisible())) continue;
    const box = await b.boundingBox();
    expect(box!.height, `target #${i}: ${await b.textContent()}`).toBeGreaterThanOrEqual(44);
  }
});
