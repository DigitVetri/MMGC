import { expect, test } from '@playwright/test';
import { E2E } from './fixtures';
import { loginAs, logout } from './helpers';

test('one MD sets the rate alone: it applies at once and every MD is told (product owner 3 Dec)', async ({ page }) => {
  await loginAs(page, E2E.md1);
  await page.getByRole('link', { name: 'Gold rate' }).click();
  await page.getByLabel('Purity').selectOption('916');
  await page.getByLabel('Rate per gram (₹)').fill('7,240');
  await page.getByRole('button', { name: 'Propose rate' }).click();
  await expect(page.getByText('Set. The rate applies at once; every MD is told.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Approve' })).toHaveCount(0);
  await logout(page);

  await loginAs(page, E2E.md2);
  await expect(page.getByText(/An MD set the 916 · 22K gold rate for \d+ \w{3} \d{4} at ₹7,240\. It applies at once\./).first()).toBeVisible();
  await expect(page.getByText('₹7,240').first()).toBeVisible();
});

test('an OH proposes; an MD approves; the OH cannot approve', async ({ page }) => {
  await loginAs(page, E2E.oh);
  await page.goto('/admin/gold-rates');
  await page.getByLabel('Purity').selectOption('916');
  await page.getByLabel('Rate per gram (₹)').fill('7,300');
  await page.getByRole('button', { name: 'Propose rate' }).click();
  await expect(page.getByText('Proposed. A different MD must approve it.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Approve' })).toHaveCount(0);
  await logout(page);

  await loginAs(page, E2E.md2);
  await page.goto('/admin/gold-rates');
  const row = page.getByRole('listitem').filter({ hasText: '₹7,300' }).filter({ hasText: 'Proposed by' }).first();
  await row.getByRole('button', { name: 'Approve' }).click();
  await page.getByRole('button', { name: /^Yes, approve 916 · 22K at ₹7,300/ }).click();
  await page.goto('/');
  await expect(page.getByText('₹7,300').first()).toBeVisible();
});

test('the approver sees the change from the current rate, with a warning when it is big', async ({ page }) => {
  await loginAs(page, E2E.oh);
  await page.goto('/admin/gold-rates');
  await page.getByLabel('Purity').selectOption('916');
  // The current 916 rate is ₹7,300 (the OH's proposal approved above): +5 % is ₹7,665.
  await page.getByLabel('Rate per gram (₹)').fill('7,665');
  await page.getByRole('button', { name: 'Propose rate' }).click();
  await expect(page.getByText('Change from current rate: +5%')).toBeVisible();
  await logout(page);

  await loginAs(page, E2E.md2);
  await page.goto('/admin/gold-rates');
  const row = page.getByRole('listitem').filter({ hasText: '₹7,665' }).filter({ hasText: 'Proposed by' }).first();
  await expect(row.getByText('Change from current rate: +5%')).toBeVisible();
  await expect(row.getByText('This is a big change. Check the figure carefully before you approve it.')).toBeVisible();
  await expect(row.getByRole('button', { name: 'Approve' })).toBeVisible();
  await row.getByRole('button', { name: 'Reject' }).click();
  await row.getByRole('button', { name: 'Reject this rate' }).click();
  await expect(page.getByRole('listitem').filter({ hasText: '₹7,665' }).filter({ hasText: 'Proposed by' })).toHaveCount(0);
});

test('Enter in the reason box does not approve; rejecting needs its own step', async ({ page }) => {
  await loginAs(page, E2E.oh);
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
  // The text never goes in the URL (POST); the page's own box searches too.
  expect(page.url()).not.toContain('Dheepak');
  await page.locator('#search-page-q').fill('000000004');
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await expect(page.getByRole('link', { name: /Dheepak Collector/ })).toBeVisible();
  expect(page.url()).not.toContain('000000004');
});
