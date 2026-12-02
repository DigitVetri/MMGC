import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { E2E } from './fixtures';
import { loginAs, logout } from './helpers';
import { seedTopUpRequest } from './policies-seed';

// Track F (plan §3 F journey): an MD creates a TOP_UP policy → a matching top-up is approved to the payout steps by the
// policy, with its evidence → a second MD pauses it → the next top-up goes to people → the daily report lists the
// auto-approval. Reruns without a database reset must pass: the policy code is new each run, and the policy is left
// paused. Every number is a TEST value, not an MMGC rule.

async function openRequest(page: Page, ref: string) {
  await page.goto('/approvals?view=open');
  await page.getByText(ref, { exact: true }).click();
  const panel = page.getByRole('dialog');
  await expect(panel.getByRole('heading', { name: new RegExp(ref) })).toBeVisible();
  return panel;
}

test('MD creates a top-up policy; it approves a matching top-up with evidence; a second MD pauses it; the report lists it', async ({ page }) => {
  const code = `E2E_TOPUP_${randomUUID().replace(/\D/g, '').slice(0, 6)}`;

  await loginAs(page, E2E.md1);
  await page.goto('/admin/policies');
  await expect(page.getByRole('heading', { level: 1, name: 'Auto-approval policies' })).toBeVisible();
  const editor = page.getByRole('form', { name: 'New policy' });
  await editor.getByLabel('Kind of policy').selectOption('TOP_UP');
  await expect(editor.getByText('The customer’s KYC must be verified (always part of this policy).')).toBeVisible();
  await editor.getByLabel('Policy code').fill(code);
  // Every number is typed by the MD: saving with one missing is refused, naming the field.
  await editor.getByLabel('Loan-to-value after the top-up below … %').fill('70');
  await editor.getByLabel('Amount below ₹').fill('50000');
  await editor.getByLabel('Why this policy (or this change)').fill('E2E: small top-ups for clean loans');
  await editor.getByRole('button', { name: 'Save the policy' }).click();
  await editor.getByRole('button', { name: 'Yes, save it' }).click();
  await expect(editor.getByText('Enter a value')).toBeVisible();
  await editor.getByLabel('No overdue interest in the last … months').fill('1');
  // The read-only preview of the last 30 days uses the same evaluator.
  await editor.getByRole('button', { name: 'Show what this would have done in the last 30 days' }).click();
  await expect(editor.getByRole('heading', { name: 'The last 30 days with these numbers' })).toBeVisible();
  await editor.getByRole('button', { name: 'Save the policy' }).click();
  await editor.getByRole('button', { name: 'Yes, save it' }).click();
  await expect(editor.getByText(`Saved. ${code} is active from now (version 1).`)).toBeVisible();
  await page.reload();
  await expect(page.getByText(`${code} · Top-up`)).toBeVisible();

  // A matching top-up (₹20,000, LTV 50 % after) is approved by the policy: it waits at the payout for Accounts.
  const approved = await seedTopUpRequest('2000000', 5000);
  expect(approved.currentStep).toBe('PAYOUT_PREPARE');
  let panel = await openRequest(page, approved.ref);
  await expect(panel.getByText('Prepare payout · Waiting for Accounts')).toBeVisible();
  const evidence = panel.getByTestId('policy-evidence');
  await expect(evidence.getByText(`Approved by policy ${code} v1`)).toBeVisible();
  await expect(evidence.getByRole('region', { name: 'What the policy checked' })).toContainText('KYC verified');
  await expect(evidence.getByRole('region', { name: 'What the policy checked' })).toContainText('Below 70%');
  await logout(page);

  // A second MD pauses it at once.
  await loginAs(page, E2E.md3);
  await page.goto('/admin/policies');
  const pause = page.getByRole('form', { name: `Pause ${code}` });
  await pause.getByLabel('Why pause it').fill('E2E: pause for review');
  await pause.getByRole('button', { name: `Pause ${code}` }).click();
  await pause.getByRole('button', { name: `Yes, pause ${code} now` }).click();
  await expect(page.getByText('Paused. From now on people approve these requests.')).toBeVisible();
  await logout(page);

  // The next matching top-up goes to people (the OH).
  const toPeople = await seedTopUpRequest('2000000', 5000);
  expect(toPeople.currentStep).toBe('OH_APPROVAL');

  // The daily report (today's page) lists the auto-approval with its evidence; the OH may read it.
  await loginAs(page, E2E.oh);
  panel = await openRequest(page, toPeople.ref);
  await expect(panel.getByText('OH approval · Waiting for Operational Head')).toBeVisible();
  await expect(panel.getByTestId('policy-evidence')).toHaveCount(0);
  await page.goto('/policies/report');
  await expect(page.getByRole('heading', { level: 1, name: 'Auto-approval report' })).toBeVisible();
  const table = page.getByRole('region', { name: 'Requests approved or routed by a policy' });
  await expect(table.getByRole('link', { name: `Open the request ${approved.ref}` })).toBeVisible();
  await expect(table.getByRole('link', { name: `Open the request ${toPeople.ref}` })).toHaveCount(0);
  await table.locator('summary', { hasText: `Show what ${approved.ref} was checked against` }).click();
  await expect(table.getByRole('region', { name: `Show what ${approved.ref} was checked against` })).toContainText('No overdue interest');
});

test('Operations cannot open the policies or the report; the OH reads the report but cannot change policies', async ({ page }) => {
  await loginAs(page, E2E.operations);
  for (const path of ['/admin/policies', '/policies/report']) {
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1, name: 'Page not found' })).toBeVisible();
  }
  await logout(page);
  await loginAs(page, E2E.oh);
  await page.goto('/admin/policies');
  await expect(page.getByRole('heading', { level: 1, name: 'Page not found' })).toBeVisible();
  await page.goto('/policies/report?date=not-a-date');
  await expect(page.getByText('Choose a day.')).toBeVisible();
});
