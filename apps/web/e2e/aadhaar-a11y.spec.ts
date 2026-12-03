// Owner: T1. /aadhaar/scan on every viewport (runs in the matrix projects, signed in as the viewing MD):
// axe in light + dark (empty and with a scanned result), no sideways scrolling, 44 px tap targets on phones.
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { buildSecureQr, qrPng } from '@mmgc/kyc/testing';

async function seriousViolations(page: Page) {
  // Colours are checked at rest: a theme switch or a fade-in caught mid-transition reads as low contrast (flaky in CI).
  await page.addStyleTag({ content: '*, *::before, *::after { transition: none !important; animation: none !important; }' });
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  return r.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id}: ${v.help} (${v.nodes.length}) ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(' | ')}`);
}

async function scanned(page: Page) {
  const { qrText } = await buildSecureQr();
  await page.getByLabel('Upload photo or PDF').setInputFiles({ name: 'qr.png', mimeType: 'image/png', buffer: Buffer.from(await qrPng(qrText)) });
  await expect(page.getByRole('region', { name: 'Details in the QR' })).toBeVisible();
}

for (const theme of ['light', 'dark'] as const) {
  test.describe(`${theme} mode`, () => {
    test.beforeEach(async ({ context, baseURL }) => {
      await context.addCookies([{ name: 'theme', value: theme, url: baseURL! }]);
    });

    test('accessibility: /aadhaar/scan (empty, then with a result)', async ({ page }) => {
      await page.goto('/aadhaar/scan');
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      await expect(page.locator('html')).toHaveClass(new RegExp(`\\b${theme}\\b`));
      expect(await seriousViolations(page)).toEqual([]);
      await scanned(page);
      expect(await seriousViolations(page)).toEqual([]);
    });
  });
}

test('no sideways scrolling on /aadhaar/scan, with and without a result', async ({ page }) => {
  await page.goto('/aadhaar/scan');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(await overflow()).toBeLessThanOrEqual(1);
  await scanned(page);
  expect(await overflow()).toBeLessThanOrEqual(1);
});

test('scanner actions are at least 44px tall on phones', async ({ page, viewport }) => {
  test.skip(viewport!.width >= 640, 'Phone sizing rule: only applies below 640 px');
  await page.goto('/aadhaar/scan');
  for (const target of [page.getByRole('button', { name: 'Scan with camera' }), page.locator('label', { hasText: 'Upload photo or PDF' })]) {
    expect((await target.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  }
  await scanned(page);
  expect((await page.getByRole('button', { name: 'Scan again' }).boundingBox())!.height).toBeGreaterThanOrEqual(44);
});
