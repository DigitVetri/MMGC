import { expect, test } from '@playwright/test';
import { E2E } from './fixtures';
import { loginAs, logout } from './helpers';

test('add this device, then sign in with fingerprint / Face ID — no PIN, no code', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'Virtual authenticator needs Chromium');
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
  });

  await loginAs(page, E2E.pkMd);
  await page.goto('/account');
  await page.getByLabel('Device name').fill('Pooja laptop');
  // D12: the PIN is asked again before a device is added.
  await page.getByRole('button', { name: 'Add this device' }).click();
  await expect(page.getByText('Type your PIN (4 to 6 digits) before adding a device.')).toBeVisible();
  await page.getByLabel('Your PIN').fill('111112');
  await page.getByRole('button', { name: 'Add this device' }).click();
  await expect(page.getByText('Your PIN is not right.')).toBeVisible();
  await page.getByLabel('Your PIN').fill(E2E.pkMd.pin);
  await page.getByRole('button', { name: 'Add this device' }).click();
  await expect(page.getByText('This device can now sign you in.')).toBeVisible();
  await page.reload();
  await expect(page.getByText('Pooja laptop')).toBeVisible();

  await logout(page);
  await page.getByRole('button', { name: 'Sign in with fingerprint / Face ID' }).click();
  await page.waitForURL((u) => u.pathname === '/');
  await expect(page.getByRole('heading', { name: 'My actions' })).toBeVisible();

  // Lost-phone case: an admin resets their 2-step verification, which must also remove the device.
  await logout(page);
  await loginAs(page, E2E.md1);
  await page.goto('/admin/staff?q=Pooja');
  await page.locator('tbody tr').first().click();
  const panel = page.getByRole('dialog');
  await expect(panel.getByText('Fingerprint / Face ID devices: 1')).toBeVisible();
  await panel.getByRole('button', { name: 'Reset 2-step verification' }).click();
  await panel.getByRole('button', { name: 'Yes, reset 2-step' }).click();
  await expect(panel.getByText('2-step verification reset.')).toBeVisible();
  await expect(panel.getByText('Fingerprint / Face ID devices: 0')).toBeVisible();

  await logout(page);
  await page.getByRole('button', { name: 'Sign in with fingerprint / Face ID' }).click();
  await expect(page.getByText('Fingerprint / Face ID sign-in did not work. Use your PIN.')).toBeVisible();
  await expect(page).toHaveURL(/\/login/);
});
