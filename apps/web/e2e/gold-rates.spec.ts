import { expect, test } from '@playwright/test';
import { E2E } from './fixtures';
import { loginAs, logout } from './helpers';

test('one MD proposes, another MD approves; the proposer cannot approve', async ({ page }) => {
  await loginAs(page, E2E.md1);
  await page.getByRole('link', { name: 'Gold rate' }).click();
  await page.getByLabel('Purity').selectOption('916');
  await page.getByLabel('Rate per gram (₹)').fill('7,240');
  await page.getByRole('button', { name: 'Propose rate' }).click();
  await expect(page.getByText('Proposed. A different MD must approve it.')).toBeVisible();
  await expect(page.getByText('Your proposal — another MD must approve')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Approve' })).toHaveCount(0);
  await logout(page);

  await loginAs(page, E2E.md2);
  await expect(page.getByText('Approve today\'s gold rate · 916 · 22K')).toBeVisible();
  await page.getByText('Approve today\'s gold rate · 916 · 22K').click();
  await page.getByRole('button', { name: 'Approve' }).first().click();
  await page.getByRole('button', { name: /^Yes, approve 916 · 22K at ₹7,240/ }).click();
  await expect(page.getByText('Nothing waiting.')).toBeVisible();
  await page.goto('/');
  await expect(page.getByText('₹7,240')).toBeVisible();
});

test('Enter in the reason box does not approve; rejecting needs its own step', async ({ page }) => {
  await loginAs(page, E2E.md1);
  await page.goto('/admin/gold-rates');
  await page.getByLabel('Purity').selectOption('750');
  await page.getByLabel('Rate per gram (₹)').fill('5,400');
  await page.getByRole('button', { name: 'Propose rate' }).click();
  await expect(page.getByText('Proposed. A different MD must approve it.')).toBeVisible();
  await logout(page);

  await loginAs(page, E2E.md2);
  await page.goto('/admin/gold-rates');
  const row = page.getByRole('listitem').filter({ hasText: 'Ordinary' }).filter({ hasText: 'Proposed by' });
  await row.getByRole('button', { name: 'Reject' }).click();
  const reason = row.getByLabel('Reason (optional)');
  await reason.fill('Figure looks wrong');
  await expect(row.getByRole('button', { name: /Yes, approve/ })).toHaveCount(0);
  await reason.press('Enter');
  // Enter rejects (or does nothing); it must never approve.
  await expect(page.getByText('Nothing waiting.')).toBeVisible();
  await page.goto('/');
  await expect(page.getByText('₹5,400')).toHaveCount(0);
  await page.goto('/admin/gold-rates');
  await expect(page.getByRole('row', { name: /Ordinary.*Rejected/ }).first()).toBeVisible();
});

test('search finds staff by name and mobile digits', async ({ page }) => {
  await loginAs(page, E2E.md1);
  await page.keyboard.press('/');
  await page.keyboard.type('Dheepak');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('link', { name: /Dheepak Collector/ })).toBeVisible();
  await page.goto('/search?q=000000004');
  await expect(page.getByRole('link', { name: /Dheepak Collector/ })).toBeVisible();
});
