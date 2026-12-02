import { expect, test, type Page } from '@playwright/test';
import { E2E } from './fixtures';
import { loginAs, logout } from './helpers';
import { seedGoldLoanRequest } from './workflow-seed';

// Track C: the approval chain on the Approvals screen, and the MD's chain / escalation settings.
// Reruns without a database reset must pass: every request is seeded fresh; versions are never assumed.

async function openRequest(page: Page, ref: string, view: 'mine' | 'open' = 'mine') {
  await page.goto(`/approvals?view=${view}`);
  await page.getByText(ref, { exact: true }).click();
  const panel = page.getByRole('dialog');
  await expect(panel.getByRole('heading', { name: new RegExp(ref) })).toBeVisible();
  return panel;
}

test('appraiser checks, OH approves; the request moves to the payout', async ({ page }) => {
  const r = await seedGoldLoanRequest('10000000');
  await loginAs(page, E2E.appraiser);
  let panel = await openRequest(page, r.ref);
  await expect(panel.getByText('Appraiser check · Waiting for Appraiser')).toBeVisible();
  await panel.getByRole('button', { name: 'Approve', exact: true }).click();
  await panel.getByRole('button', { name: 'Yes, approve' }).click();
  await expect(panel.getByText('OH approval · Waiting for Operational Head')).toBeVisible();
  await logout(page);

  await loginAs(page, E2E.oh);
  panel = await openRequest(page, r.ref);
  await panel.getByRole('button', { name: 'Approve', exact: true }).click();
  await panel.getByRole('button', { name: 'Yes, approve' }).click();
  await expect(panel.getByText('Prepare payout · Waiting for Accounts')).toBeVisible();
  await expect(panel.getByRole('link', { name: 'Open Payouts' })).toBeVisible();
});

test('a request sent back with a reason is sent again by its raiser', async ({ page }) => {
  const r = await seedGoldLoanRequest('10000000');
  await loginAs(page, E2E.appraiser);
  let panel = await openRequest(page, r.ref);
  await panel.getByRole('button', { name: 'Send back' }).click();
  await panel.getByRole('button', { name: 'Yes, send back' }).click();
  await expect(panel.getByRole('alert')).toContainText('Give a reason');
  await panel.getByLabel('Reason').fill('Photo of the chain is missing');
  await panel.getByRole('button', { name: 'Send back' }).click();
  await panel.getByRole('button', { name: 'Yes, send back' }).click();
  await expect(panel.getByText('Photo of the chain is missing')).toBeVisible();
  await expect(panel.getByText('Sent back', { exact: true }).first()).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Approve', exact: true })).toHaveCount(0);
  await logout(page);

  await loginAs(page, E2E.operations);
  await expect(page.getByRole('link', { name: new RegExp(`${r.ref}: .*sent back at Appraiser check`) })).toBeVisible();
  panel = await openRequest(page, r.ref, 'open');
  await expect(panel.getByText('Photo of the chain is missing')).toBeVisible();
  // Integration (decision 30 Nov): a gold loan is sent again from the journey, which re-runs every submit check — the
  // full resend is in stage3a-journey.spec.ts.
  await expect(panel.getByRole('button', { name: 'Send again unchanged' })).toHaveCount(0);
  await expect(panel.getByRole('link', { name: 'Open the loan to send it again' })).toHaveAttribute('href', `/loans/new?request=${r.requestId}`);
});

test('the MD sees who approves what, saves a chain version and the role departments', async ({ page }) => {
  await loginAs(page, E2E.md1);
  await page.goto('/admin/workflow');
  await expect(page.getByText(/^Up to ₹/).first()).toBeVisible();
  await expect(page.getByText('Appraiser check → OH approval → Prepare payout → Check payout').first()).toBeVisible();
  const current = Number(/Version (\d+) \(current\)/.exec((await page.getByText(/Version \d+ \(current\)/).first().textContent()) ?? '')?.[1]);

  // One chain editor per request type: this journey changes the gold-loan chain.
  const editor = page.getByRole('form', { name: 'Change the chain' }).filter({ has: page.locator('#note-GOLD_LOAN') });
  await editor.getByLabel('What changed and why').fill('E2E: saved unchanged');
  await editor.getByRole('button', { name: 'Save as a new version' }).click();
  await editor.getByRole('button', { name: 'Yes, save the new version' }).click();
  await expect(page.getByText(`Version ${current + 1} (current)`).first()).toBeVisible();

  const depts = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Each role’s department' }) }).last();
  await depts.getByLabel('Appraiser', { exact: true }).selectOption('APPRAISAL');
  await depts.getByLabel('Accounts', { exact: true }).selectOption('ACCOUNTS');
  await depts.getByRole('button', { name: 'Save' }).click();
  await expect(depts.getByText('Saved as a new version.')).toBeVisible();
  await expect(depts.getByText(/Version \d+ · changed by Meena MD/)).toBeVisible();
});
