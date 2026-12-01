import { expect, test } from '@playwright/test';
import { E2E } from './fixtures';
import { login, loginAs, logout } from './helpers';

test('IT Admin adds a collector; the starter PIN works once', async ({ page }, testInfo) => {
  const mobile = `9843100${String(1 + testInfo.retry).padStart(3, '0')}`;
  await loginAs(page, E2E.it);
  await page.getByRole('link', { name: 'Staff' }).click();
  await page.getByRole('link', { name: 'Add staff' }).click();
  const panel = page.getByRole('dialog', { name: 'Add staff' });
  await panel.getByLabel('Name').fill('Anand Kumar');
  await panel.getByLabel('Mobile').fill(mobile);
  await panel.getByLabel('Department', { exact: true }).selectOption('COLLECTION');
  await panel.getByRole('checkbox', { name: 'Collection' }).check();
  await expect(panel.getByRole('checkbox', { name: 'Managing Director' })).toBeDisabled();
  // Every role that needs 2-step (and IT Admin) is MD-only to give.
  for (const name of ['Operational Head', 'Appraiser', 'Accounts', 'Compliance', 'IT Admin']) {
    await expect(panel.getByRole('checkbox', { name, exact: true })).toBeDisabled();
  }
  await expect(panel.getByText('Only an MD can give or change the MD, OH, Appraiser, Accounts, Compliance, IT Admin or HR Admin roles.')).toBeVisible();
  await panel.getByRole('button', { name: 'Create staff member' }).click();
  const notice = panel.getByText(/Give this starter PIN to Anand Kumar in person: \d{6}/);
  await expect(notice).toBeVisible();
  const pin = (await notice.textContent())!.match(/(\d{6})/)![1]!;
  await logout(page);
  await login(page, mobile, pin);
  await page.waitForURL('**/account/pin');
});

test('the list keeps its place: panel, back, arrow keys; no running number column', async ({ page }) => {
  await loginAs(page, E2E.md1);
  await page.goto('/admin/staff?sort=name.desc');
  const rows = page.locator('tbody tr');
  await expect(page.getByRole('columnheader', { name: '#' })).toHaveCount(0);
  await rows.nth(1).click();
  const panel = page.getByRole('dialog');
  await expect(panel).toBeVisible();
  await expect(page).toHaveURL(/open=/);
  await expect(panel.getByRole('heading', { level: 2 })).not.toHaveText('');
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
  await expect(page.getByRole('dialog').getByRole('heading', { name: 'Roles', exact: true })).toHaveCount(0);
  await expect(page.getByRole('dialog').getByRole('button', { name: 'Save roles' })).toHaveCount(0);
  await page.goto('/admin/staff?q=Meena');
  await page.locator('tbody tr').first().click();
  const panel = page.getByRole('dialog');
  await panel.getByRole('button', { name: 'Reset PIN' }).click();
  await panel.getByRole('button', { name: 'Yes, reset their PIN' }).click();
  await expect(panel.getByRole('alert')).toContainText('Only an MD');
});

test('a server error keeps what was typed in the create form', async ({ page }) => {
  await loginAs(page, E2E.it);
  await page.goto('/admin/staff?open=new');
  const panel = page.getByRole('dialog', { name: 'Add staff' });
  await panel.getByLabel('Name').fill('Duplicate Person');
  await panel.getByLabel('Mobile').fill(E2E.collector.mobile);
  await panel.getByLabel('Department', { exact: true }).selectOption('COLLECTION');
  await panel.getByRole('checkbox', { name: 'Collection' }).check();
  await panel.getByRole('button', { name: 'Create staff member' }).click();
  await expect(panel.getByText(/already|exists|in use/i).first()).toBeVisible();
  await expect(panel.getByLabel('Name')).toHaveValue('Duplicate Person');
  await expect(panel.getByLabel('Mobile')).toHaveValue(E2E.collector.mobile);
  await expect(panel.getByLabel('Department', { exact: true })).toHaveValue('COLLECTION');
  await expect(panel.getByRole('checkbox', { name: 'Collection' })).toBeChecked();
});

test('branches and concerns', async ({ page }, testInfo) => {
  const code = `cbe${2 + testInfo.retry}`;
  await loginAs(page, E2E.it);
  await page.getByRole('link', { name: 'Branches & concerns' }).click();
  await page.getByLabel('Code').first().fill(code);
  await page.getByLabel('Name').first().fill(`Coimbatore Gandhipuram ${code}`);
  await page.getByRole('button', { name: 'Add branch' }).click();
  const row = page.getByRole('row', { name: new RegExp(code, 'i') });
  await expect(row).toBeVisible();
  await row.click();
  const panel = page.getByRole('dialog', { name: `Coimbatore Gandhipuram ${code}` });
  await expect(panel).toBeVisible();
  await expect(page).toHaveURL(/open=branch%3A/);
  await panel.getByLabel('Address').fill('Gandhipuram');
  await panel.getByRole('button', { name: 'Save' }).click();
  await expect(panel.getByText('Saved')).toBeVisible();
});
