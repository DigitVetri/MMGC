import { expect, type Page } from '@playwright/test';
import { authenticator } from 'otplib';
import type { E2EUser } from './fixtures';

const lastStep = new Map<string, number>();

/** A fresh TOTP code. Waits for the next 30 s window if this secret's current code was already used. */
export async function totpCode(secret: string): Promise<string> {
  let step = Math.floor(Date.now() / 30_000);
  if ((lastStep.get(secret) ?? -1) >= step) {
    await new Promise((r) => setTimeout(r, (step + 1) * 30_000 - Date.now() + 250));
    step = Math.floor(Date.now() / 30_000);
  }
  lastStep.set(secret, step);
  return authenticator.generate(secret);
}

export async function login(page: Page, mobile: string, pin: string): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('Mobile number').fill(mobile);
  await page.getByLabel('PIN', { exact: true }).fill(pin);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

export async function loginAs(page: Page, user: E2EUser): Promise<void> {
  await login(page, user.mobile, user.pin);
  if (user.totpSecret) {
    await page.waitForURL('**/login/2fa');
    await page.getByLabel('6-digit code').fill(await totpCode(user.totpSecret));
    await page.getByRole('button', { name: 'Verify' }).click();
  }
  await page.waitForURL((u) => !u.pathname.startsWith('/login') && !u.pathname.startsWith('/account/'));
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
}

export async function logout(page: Page): Promise<void> {
  const signOut = page.getByRole('button', { name: 'Sign out' });
  if (!(await signOut.isVisible())) await page.getByRole('button', { name: 'Open menu' }).click();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await page.waitForURL('**/login');
}
