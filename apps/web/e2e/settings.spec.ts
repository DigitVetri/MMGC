import { expect, test, type Locator } from '@playwright/test';
import { E2E } from './fixtures';
import { loginAs } from './helpers';

// Reruns without a database reset (retries) must still pass: never assume absolute versions or codes.
const run = Date.now().toString(36).toUpperCase();

/** The version number shown in a settings card ("Version 3 · changed by ..."), or 0 while it uses the default. */
async function versionOf(card: Locator): Promise<number> {
  const text = (await card.getByText(/^(Version \d+ · changed by|Using the default value)/).textContent()) ?? '';
  return Number(/Version (\d+)/.exec(text)?.[1] ?? 0);
}

test('an MD changes LTV bands; it is versioned and audited', async ({ page }) => {
  await loginAs(page, E2E.md1);
  await page.getByRole('link', { name: 'Settings' }).click();
  const card = page.locator('section', { has: page.getByRole('heading', { name: 'Loan-to-value risk bands' }) });
  const before = await versionOf(card);
  await card.getByLabel('Safe below (%)').fill('85');
  await card.getByLabel('Watch below (%)').fill('95');
  await card.getByLabel('High below (%) — Critical above').fill('110');
  await card.getByLabel('Reason for this change').fill('Align with proposal');
  await card.getByRole('button', { name: 'Save' }).click();
  await expect(card.getByText('Saved as a new version.')).toBeVisible();
  await expect(card.getByText(new RegExp(`Version ${before + 1} · changed by Meena MD`))).toBeVisible();

  await card.getByLabel('Watch below (%)').fill('80');
  await card.getByRole('button', { name: 'Save' }).click();
  await expect(card.getByRole('alert')).toContainText('Safe < Watch < High');

  await page.getByRole('link', { name: 'Audit log' }).click();
  // D10: the chain is checked by the nightly worker job; the page shows its last result (usually none yet in E2E).
  await expect(page.getByText(/^(The nightly audit check has not run yet\.|Nightly audit check on .*: no tampering found\.)/)).toBeVisible();
  await expect(page.getByRole('cell', { name: 'settings.updated' }).first()).toBeVisible();
});

test('purity and loan-series edits show fresh rows after save and survive a second save', async ({ page }) => {
  await loginAs(page, E2E.md1);
  await page.goto('/admin/settings');

  // Purities: rename the last label, save, save again untouched, reload.
  const pur = page.locator('section', { has: page.getByRole('heading', { name: 'Gold purities' }) });
  const label = `Ordinary ${run}`;
  const purBefore = await versionOf(pur);
  await pur.getByLabel('Label').last().fill(label);
  await pur.getByRole('button', { name: 'Save' }).click();
  await expect(pur.getByText(new RegExp(`Version ${purBefore + 1} · changed by`))).toBeVisible();
  await expect(pur.getByLabel('Label').last()).toHaveValue(label);
  await pur.getByRole('button', { name: 'Save' }).click();
  await expect(pur.getByText(new RegExp(`Version ${purBefore + 2} · changed by`))).toBeVisible();
  await page.reload();
  await expect(pur.getByLabel('Label').last()).toHaveValue(label);

  // Loan series: add a row, save, save again untouched, reload.
  const ser = page.locator('section', { has: page.getByRole('heading', { name: 'Loan number series' }) });
  const prefix = `E${run}`.slice(0, 6);
  const rowsBefore = await ser.getByLabel('Prefix').count();
  const serBefore = await versionOf(ser);
  await ser.getByRole('button', { name: 'Add series' }).click();
  await ser.getByLabel('Prefix').last().fill(prefix);
  await ser.getByRole('button', { name: 'Save' }).click();
  await expect(ser.getByText(new RegExp(`Version ${serBefore + 1} · changed by`))).toBeVisible();
  await expect(ser.getByLabel('Prefix')).toHaveCount(rowsBefore + 1);
  await expect(ser.getByLabel('Prefix').last()).toHaveValue(prefix);
  await ser.getByRole('button', { name: 'Save' }).click();
  await expect(ser.getByText(new RegExp(`Version ${serBefore + 2} · changed by`))).toBeVisible();
  await page.reload();
  await expect(ser.getByLabel('Prefix')).toHaveCount(rowsBefore + 1);
  await expect(ser.getByLabel('Prefix').last()).toHaveValue(prefix);
});

test('a whole-number field rejects 1.5 in plain English', async ({ page }) => {
  await loginAs(page, E2E.md1);
  await page.goto('/admin/settings');
  const sla = page.locator('section', { has: page.getByRole('heading', { name: 'Time limits' }) });
  await sla.getByLabel('OH approval (hours)').fill('1.5');
  await sla.getByRole('button', { name: 'Save' }).click();
  await expect(sla.getByRole('alert')).toContainText('OH approval (hours) must be a whole number');
});

test('a save on top of a newer save from another tab is refused, not silently overwritten', async ({ page, context }) => {
  await loginAs(page, E2E.md1);
  await page.goto('/admin/settings');
  const other = await context.newPage();
  await other.goto('/admin/settings');
  const sla = (p: typeof page) => p.locator('section', { has: p.getByRole('heading', { name: 'Time limits' }) });
  await sla(page).getByLabel('MD approval (hours)').fill('30');
  await sla(page).getByRole('button', { name: 'Save' }).click();
  await expect(sla(page).getByText('Saved as a new version.')).toBeVisible();
  await sla(other).getByLabel('MD approval (hours)').fill('36');
  await sla(other).getByRole('button', { name: 'Save' }).click();
  await expect(sla(other).getByRole('alert')).toContainText('Someone else changed this since you opened it. Reload to see the latest, then try again.');
  await other.reload();
  await expect(sla(other).getByLabel('MD approval (hours)')).toHaveValue('30');
  await other.close();
});

test('an MD creates a 3% monthly gold scheme and adds a new version', async ({ page }) => {
  const code = `GRC-${run}`;
  await loginAs(page, E2E.md1);
  await page.goto('/admin/schemes?open=new');
  const panel = page.getByRole('dialog', { name: 'Add scheme' });
  await panel.getByLabel('Code').fill(code);
  await panel.getByLabel('Name').fill(`GRC 3% ${run}`);
  await panel.getByLabel('Concern').selectOption({ label: 'GRC' });
  await panel.getByLabel('Interest rate (%)').fill('3');
  await panel.getByLabel('Minimum days charged').fill('15');
  await panel.getByLabel('Grace days after due date').fill('7');
  await panel.getByLabel('Maximum loan-to-value (%)').fill('75');

  // A bad per-purity rate is reported next to that purity's input.
  await panel.getByLabel('Ordinary').fill('abc');
  await panel.getByLabel('916 · 22K').fill('6,500');
  await panel.getByRole('button', { name: 'Create scheme' }).click();
  await expect(panel.getByLabel('Ordinary')).toHaveAccessibleDescription(/\S/);
  await expect(panel.getByLabel('916 · 22K')).not.toHaveAttribute('aria-invalid', 'true');
  await panel.getByLabel('Ordinary').fill('');

  await panel.getByRole('button', { name: 'Create scheme' }).click();
  await page.getByRole('cell', { name: code, exact: true }).click();
  const detail = page.getByRole('dialog', { name: `GRC 3% ${run}` });
  await expect(detail.getByRole('button', { name: 'Save as version 2' })).toBeVisible();
  await detail.getByLabel('Interest rate (%)').fill('2.75');
  await detail.getByRole('button', { name: 'Save as version 2' }).click();
  await expect(detail.getByText('Saved.')).toBeVisible();
  await expect(detail.getByRole('button', { name: 'Save as version 3' })).toBeVisible();
  await expect(detail.getByText(/^v2 · Meena MD/)).toBeVisible();
  await expect(detail.getByText(/2\.75% \/ month/)).toBeVisible();
});
