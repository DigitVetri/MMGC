// Owner: 3a track A. The scheme editor (config v2) open in its panel, with the live sample filled, on every screen size.
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

for (const theme of ['light', 'dark'] as const) {
  test(`accessibility: scheme editor with a sample (${theme})`, async ({ page, context, baseURL }) => {
    await context.addCookies([{ name: 'theme', value: theme, url: baseURL! }]);
    await page.goto('/admin/schemes?open=new');
    const panel = page.getByRole('dialog', { name: 'Add scheme' });
    await expect(panel).toBeVisible();
    await panel.getByRole('group', { name: 'The interest rate is', exact: true }).getByLabel('Per month', { exact: true }).check();
    await panel.getByLabel('Penal rate (%)').fill('2');
    await panel.getByRole('button', { name: 'Create scheme' }).click();
    await expect(panel.getByText('Choose how a monthly rate is turned into a daily charge.')).toBeVisible();
    const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
    const bad = r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical')
      .map((v) => `${v.id}: ${v.help} ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(' | ')}`);
    expect(bad).toEqual([]);
    // No sideways scroll at this width.
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  });
}
