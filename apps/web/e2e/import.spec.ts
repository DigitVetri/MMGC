import { expect, test, type Page } from '@playwright/test';
import { E2E } from './fixtures';
import { loginAs } from './helpers';
import { XLSX_MIME, importSheet } from './import-fixtures';

async function uploadThroughForm(page: Page, bytes: Buffer, name: string) {
  await page.goto('/admin/import');
  await expect(page.getByRole('heading', { level: 1, name: 'Import from Excel' })).toBeVisible();
  await page.getByLabel('Excel (.xlsx) or CSV file').setInputFiles({ name, mimeType: XLSX_MIME, buffer: bytes });
  await page.getByRole('button', { name: 'Upload and read' }).click();
  await page.waitForURL(/\/admin\/import\/[0-9a-f-]{36}$/);
}

test('MD imports a synthetic sheet end to end: map, check, decide, accept, commit, post-commit check', async ({ page }) => {
  test.setTimeout(240_000);
  await loginAs(page, E2E.md1);
  await uploadThroughForm(page, await importSheet('journey'), 'MASTER DATA.xlsx');
  const url = page.url();

  // Sheets were detected; the data sheet is ticked, other sheets are not.
  await expect(page.getByText(/MASTER: header on row 1/)).toBeVisible();
  await expect(page.getByLabel('Import sheet “MASTER”')).toBeChecked();
  await expect(page.getByLabel('Import sheet “FOLLOW BY”')).not.toBeChecked();
  await expect(page.getByLabel('Field for column “Pending principal” on sheet “MASTER”')).toHaveValue('pendingPrincipal');
  await expect(page.getByText('The AI helper is switched off', { exact: false })).toBeVisible();

  await page.getByLabel('Balances as of').fill('2026-11-27');

  // Minor 8: the sheet has no branch column, so the branch is chosen (never assumed).

  await page.getByLabel('Branch for customers without a branch').selectOption('HO');
  await page.getByRole('button', { name: 'Confirm mapping' }).click();
  await expect(page.getByText('Mapping confirmed. Run the checks next.')).toBeVisible();

  await page.getByRole('button', { name: 'Run the checks' }).click();
  await expect(page.getByRole('heading', { name: 'Report' })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole('heading', { name: 'Per-customer subtotal check' })).toBeVisible();
  await expect(page.getByText(/subtotals match to the paisa/)).toBeVisible();

  // The sheet's "DHEEPAK" is not a staff member: link it as an alias.
  const issues = page.locator('table').filter({ hasText: 'Staff name not known' });
  await issues.locator('summary', { hasText: /^Decide/ }).first().click();
  await page.getByLabel('This name means a staff member').check();
  await page.getByLabel('Staff member', { exact: true }).selectOption({ label: 'Dheepak Collector' });
  await page.getByRole('button', { name: 'Save decision' }).click();
  await expect(page.getByText(/Linked to Dheepak Collector/)).toBeVisible();

  // Excel report download.
  const href = await page.getByRole('link', { name: 'Download the report (Excel)' }).getAttribute('href');
  const res = await page.request.get(href!);
  expect(res.status()).toBe(200);
  expect(res.headers()['content-type']).toContain('spreadsheetml');

  await page.getByRole('button', { name: 'Dry run (nothing is saved)' }).click();
  await expect(page.getByText(/Dry run: 3 customers and 6 loans would be created; every customer total matches the sheet/)).toBeVisible();

  await page.getByRole('button', { name: 'Accept the report' }).click();
  await page.getByRole('button', { name: 'Yes, accept: nothing blocking is left' }).click();
  await expect(page.getByRole('button', { name: 'Commit the import' })).toBeVisible();
  await page.getByRole('button', { name: 'Commit the import' }).click();
  await page.getByRole('button', { name: /Yes, create 3 customers and 6 loans/ }).click();
  await expect(page.getByText(/every customer’s total in the database matches the sheet to the paisa/)).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText('3 customers, 6 loans and 1 staff alias were created.')).toBeVisible();

  // The same file again opens the committed import instead of starting over.
  await uploadThroughForm(page, await importSheet('journey'), 'again.xlsx');
  expect(page.url()).toBe(url);
  await expect(page.getByText('Committed', { exact: true }).first()).toBeVisible();
});

test('blocking issues stop the accept until a person decides', async ({ page }) => {
  test.setTimeout(180_000);
  await loginAs(page, E2E.md1);
  await uploadThroughForm(page, await importSheet('blockers', { messy: true }), 'messy.xlsx');
  await page.getByLabel('Balances as of').fill('2026-11-27');
  // Minor 8: the sheet has no branch column, so the branch is chosen (never assumed).
  await page.getByLabel('Branch for customers without a branch').selectOption('HO');
  await page.getByRole('button', { name: 'Confirm mapping' }).click();
  await expect(page.getByText('Mapping confirmed. Run the checks next.')).toBeVisible();
  await page.getByRole('button', { name: 'Run the checks' }).click();
  await expect(page.getByText(/blocking issues need a decision before an MD can accept/)).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole('button', { name: 'Accept the report' })).toHaveCount(0);
  await expect(page.getByText('subtotal does not match', { exact: false }).first()).toBeVisible();

  // Filter to blocking issues only; the URL carries only the filter, no personal data.
  await page.getByLabel('Severity').selectOption('BLOCKER');
  await page.getByRole('button', { name: 'Filter', exact: true }).click();
  await expect(page).toHaveURL(/severity=BLOCKER/);
  const rows = page.locator('tbody tr').filter({ hasText: 'Blocking' });
  expect(await rows.count()).toBeGreaterThan(0);
});
