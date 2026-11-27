import { expect, test } from '@playwright/test';
import { E2E } from './fixtures';
import { loginAs } from './helpers';

test('an MD changes LTV bands; it is versioned and audited', async ({ page }) => {
  await loginAs(page, E2E.md1);
  await page.getByRole('link', { name: 'Settings' }).click();
  const card = page.locator('section', { has: page.getByRole('heading', { name: 'Loan-to-value risk bands' }) });
  await card.getByLabel('Safe below (%)').fill('85');
  await card.getByLabel('Watch below (%)').fill('95');
  await card.getByLabel('High below (%) — Critical above').fill('110');
  await card.getByLabel('Reason for this change').fill('Align with proposal');
  await card.getByRole('button', { name: 'Save' }).click();
  await expect(card.getByText('Saved as a new version.')).toBeVisible();
  await expect(card.getByText(/Version 1 · changed by Meena MD/)).toBeVisible();

  await card.getByLabel('Watch below (%)').fill('80');
  await card.getByRole('button', { name: 'Save' }).click();
  await expect(card.getByRole('alert')).toContainText('Safe < Watch < High');

  await page.getByRole('link', { name: 'Audit log' }).click();
  await expect(page.getByText('Audit chain checked: no tampering found.')).toBeVisible();
  await expect(page.getByRole('cell', { name: 'settings.updated' }).first()).toBeVisible();
});

test('an MD creates a 3% monthly gold scheme and adds a new version', async ({ page }) => {
  await loginAs(page, E2E.md1);
  await page.goto('/admin/schemes?open=new');
  const panel = page.getByRole('dialog', { name: 'Add scheme' });
  await panel.getByLabel('Code').fill('GRC-3M');
  await panel.getByLabel('Name').fill('GRC 3% monthly');
  await panel.getByLabel('Concern').selectOption({ label: 'GRC' });
  await panel.getByLabel('Interest rate (%)').fill('3');
  await panel.getByLabel('Minimum days charged').fill('15');
  await panel.getByLabel('Grace days after due date').fill('7');
  await panel.getByLabel('Maximum loan-to-value (%)').fill('75');
  await panel.getByLabel('916 · 22K').fill('6,500');
  await panel.getByRole('button', { name: 'Create scheme' }).click();
  await expect(page.getByRole('cell', { name: 'GRC-3M' })).toBeVisible();
  await page.getByRole('cell', { name: 'GRC-3M' }).click();
  const detail = page.getByRole('dialog', { name: 'GRC 3% monthly' });
  await detail.getByLabel('Interest rate (%)').fill('2.75');
  await detail.getByRole('button', { name: 'Save as version 2' }).click();
  await expect(detail.getByText(/^v2 · Meena MD/)).toBeVisible();
});
