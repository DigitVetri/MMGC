import { expect, test } from '@playwright/test';
import { E2E } from './fixtures';
import { login, loginAs, logout, totpCode } from './helpers';

test('a wrong PIN shows a clear error', async ({ page }) => {
  await login(page, E2E.it.mobile, '111112');
  await expect(page.getByRole('alert').filter({ hasText: 'do not match' })).toBeVisible();
});

test('a starter PIN must be changed before anything else', async ({ page }) => {
  await login(page, E2E.collector.mobile, E2E.collector.pin);
  await page.waitForURL('**/account/pin');
  await page.goto('/');
  await page.waitForURL('**/account/pin');
  await page.getByLabel('Starter PIN').fill(E2E.collector.pin);
  await page.getByLabel('New PIN', { exact: true }).fill('123456');
  await page.getByLabel('Type the new PIN again').fill('123456');
  await page.getByRole('button', { name: 'Change PIN' }).click();
  await expect(page.getByText('PIN cannot be a sequence')).toBeVisible();
  await page.getByLabel('Starter PIN').fill(E2E.collector.pin);
  await page.getByLabel('New PIN', { exact: true }).fill('583926');
  await page.getByLabel('Type the new PIN again').fill('583926');
  await page.getByRole('button', { name: 'Change PIN' }).click();
  await page.waitForURL('**/?notice=pinChanged');
  await expect(page.getByText('Your new PIN is saved.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Settings' })).toHaveCount(0);
});

test('an MD signs in with 2-step verification and sees admin menus', async ({ page }) => {
  await loginAs(page, E2E.md1);
  await expect(page.getByRole('heading', { name: 'My actions' })).toBeVisible();
  for (const name of ['Gold rate', 'Staff', 'Settings', 'Audit log']) {
    await expect(page.getByRole('link', { name })).toBeVisible();
  }
});

test('an MD without 2-step verification must set it up first', async ({ page }) => {
  await login(page, E2E.newMd.mobile, E2E.newMd.pin);
  await page.waitForURL('**/account/2fa');
  await page.getByRole('button', { name: 'Show QR code' }).click();
  const secret = (await page.getByTestId('totp-secret').textContent())!.trim();
  await page.getByLabel('6-digit code from the app').fill(await totpCode(secret));
  await page.getByRole('button', { name: 'Turn on' }).click();
  await page.waitForURL('**/?notice=totpOn');
  await expect(page.getByText('2-step verification is on.')).toBeVisible();
});

test('signing out ends the session', async ({ page }) => {
  await loginAs(page, E2E.it);
  await logout(page);
  await page.goto('/');
  await page.waitForURL('**/login');
});

test('a PIN-only session on a 2-step account can never reach any page', async ({ page }) => {
  await login(page, E2E.md2.mobile, E2E.md2.pin);
  await page.waitForURL('**/login/2fa');
  for (const path of ['/', '/account/pin', '/account/2fa', '/admin/settings']) {
    await page.goto(path);
    await page.waitForURL('**/login/2fa');
  }
});

test('an unknown address shows a plain-English page with a way back', async ({ page }) => {
  await loginAs(page, E2E.it);
  const res = await page.goto('/no-such-page');
  expect(res?.status()).toBe(404);
  await expect(page.getByRole('heading', { level: 1, name: 'Page not found' })).toBeVisible();
  await page.getByRole('link', { name: 'Go to My actions' }).click();
  await page.waitForURL((u) => u.pathname === '/');
  await expect(page.getByRole('heading', { name: 'My actions' })).toBeVisible();
});
