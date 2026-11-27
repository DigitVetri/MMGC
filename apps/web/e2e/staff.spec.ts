import { expect, test } from '@playwright/test';
import { E2E } from './fixtures';
import { login, loginAs, logout } from './helpers';

test('IT Admin adds a collector; the starter PIN works once', async ({ page }) => {
  await loginAs(page, E2E.it);
  await page.getByRole('link', { name: 'Staff' }).click();
  await page.getByRole('link', { name: 'Add staff' }).click();
  const panel = page.getByRole('dialog', { name: 'Add staff' });
  await panel.getByLabel('Name').fill('Anand Kumar');
  await panel.getByLabel('Mobile').fill('9843100001');
  await panel.getByLabel('Department').selectOption('COLLECTION');
  await panel.getByRole('checkbox', { name: 'Collection' }).check();
  await expect(panel.getByRole('checkbox', { name: 'Managing Director' })).toBeDisabled();
  await panel.getByRole('button', { name: 'Create staff member' }).click();
  const notice = panel.getByText(/Give this starter PIN to Anand Kumar in person: \d{6}/);
  await expect(notice).toBeVisible();
  const pin = (await notice.textContent())!.match(/(\d{6})/)![1]!;
  await logout(page);
  await login(page, '9843100001', pin);
  await page.waitForURL('**/account/pin');
});

test('the list keeps its place: running numbers, panel, back, arrow keys (F1, F2)', async ({ page }) => {
  await loginAs(page, E2E.md1);
  await page.goto('/admin/staff?sort=name.desc');
  const rows = page.locator('tbody tr');
  await expect(rows.first().locator('td').first()).toHaveText('1');
  await rows.nth(1).click();
  const panel = page.getByRole('dialog');
  await expect(panel).toBeVisible();
  await expect(page).toHaveURL(/open=/);
  const firstTitle = await panel.getByRole('heading', { level: 2 }).textContent();
  await page.keyboard.press('ArrowDown');
  await expect(panel.getByRole('heading', { level: 2 })).not.toHaveText(firstTitle!);
  await expect(rows.nth(2)).toHaveAttribute('data-active', 'true');
  await page.goBack();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page).toHaveURL(/sort=name\.desc/);
});

test('an IT Admin cannot change their own roles or reset an MD', async ({ page }) => {
  await loginAs(page, E2E.it);
  await page.goto('/admin/staff?q=Imran');
  await page.locator('tbody tr').first().click();
  await expect(page.getByText('This is your own account.')).toBeVisible();
  await page.goto('/admin/staff?q=Meena');
  await page.locator('tbody tr').first().click();
  const panel = page.getByRole('dialog');
  await panel.getByRole('button', { name: 'Reset PIN' }).click();
  await panel.getByRole('button', { name: 'Yes, reset their PIN' }).click();
  await expect(panel.getByRole('alert')).toContainText('Only an MD');
});

test('branches and concerns', async ({ page }) => {
  await loginAs(page, E2E.it);
  await page.getByRole('link', { name: 'Branches & concerns' }).click();
  await page.getByLabel('Code').first().fill('cbe2');
  await page.getByLabel('Name').first().fill('Coimbatore Gandhipuram');
  await page.getByRole('button', { name: 'Add branch' }).click();
  await expect(page.getByRole('cell', { name: 'CBE2' })).toBeVisible();
});
