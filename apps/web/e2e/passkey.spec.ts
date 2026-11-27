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

  await loginAs(page, E2E.md2);
  await page.goto('/account');
  await page.getByLabel('Device name').fill('Karthik laptop');
  await page.getByRole('button', { name: 'Add this device' }).click();
  await expect(page.getByText('This device can now sign you in.')).toBeVisible();
  await page.reload();
  await expect(page.getByText('Karthik laptop')).toBeVisible();

  await logout(page);
  await page.getByRole('button', { name: 'Sign in with fingerprint / Face ID' }).click();
  await page.waitForURL((u) => u.pathname === '/');
  await expect(page.getByRole('heading', { name: 'My actions' })).toBeVisible();
});
