// Owner: 3a track D. Two-person payout and the ledger, in the browser.
import { expect, test, type Page } from '@playwright/test';
import { completePayoutStep } from '@mmgc/workflow';
import { E2E } from './fixtures';
import { loginAs, logout } from './helpers';
import { e2eDb, seedPosting, seedPreparedByAccounts1, seedRequestAtPrepare, seedWorld } from './payouts-seed';

const { db, pool } = e2eDb();
test.afterAll(async () => { await pool.end(); });

/** Track C's completePayoutStep lands at integration; until then prepare / check cannot complete their workflow step. */
async function workflowReady(): Promise<boolean> {
  try {
    await db.transaction((tx) => completePayoutStep(tx, { staffId: '00000000-0000-4000-8000-000000000000', roles: ['ACCOUNTS'], branchId: '00000000-0000-4000-8000-000000000000', ip: null },
      { requestId: '00000000-0000-4000-8000-000000000000', expectedVersion: 1, kind: 'PAYOUT_PREPARE' }));
  } catch (e) {
    return !(e instanceof Error && /not implemented: 3a-C/.test(e.message));
  }
  return true;
}

const openRow = async (page: Page, ref: string) => {
  await page.getByRole('row').filter({ hasText: ref }).first().click();
  await expect(page.getByRole('dialog')).toBeVisible();
};

test('the person who prepared a payout sees why they cannot check it', async ({ page }) => {
  const w = await seedWorld(db);
  const r = await seedPreparedByAccounts1(db, w);
  await loginAs(page, E2E.accounts1);
  await page.goto('/accounts/payouts');
  await expect(page.getByText('Two people release every payout')).toBeVisible();
  await openRow(page, r.ref);
  const panel = page.getByRole('dialog');
  await expect(panel.getByRole('heading', { name: 'Check the payout' })).toBeVisible();
  await expect(panel.getByText('You prepared this payout, so you cannot check it.')).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Check and pay' })).toBeDisabled();
});

test('Accounts prepares, a different Accounts person checks and the loan is booked with a balanced posting', async ({ page }) => {
  test.skip(!(await workflowReady()), 'needs track C completePayoutStep (enable at integration)');
  const w = await seedWorld(db);
  const r = await seedRequestAtPrepare(db, w);
  await loginAs(page, E2E.accounts1);
  await page.goto('/accounts/payouts');
  await openRow(page, r.ref);
  const panel = page.getByRole('dialog');
  await expect(panel.getByRole('heading', { name: 'Prepare the payout' })).toBeVisible();
  await panel.getByLabel('Cash', { exact: true }).check();
  await panel.getByLabel('Cash voucher number').fill('V-100');
  await panel.getByRole('button', { name: 'Prepare payout' }).click();
  await expect(page.getByText(`Payout for ${r.ref} prepared.`)).toBeVisible();
  await logout(page);

  await loginAs(page, E2E.accounts2);
  await page.goto('/accounts/payouts');
  await openRow(page, r.ref);
  await page.getByRole('dialog').getByRole('button', { name: 'Check and pay' }).click();
  await page.getByRole('button', { name: /^Yes — pay ₹15,000/ }).click();
  await expect(page.getByText(/Loan GRC\d{4} is booked; its gold is lot LOT\d{6}\./)).toBeVisible();
  await page.goto('/accounts/ledger');
  await expect(page.getByText('Balanced', { exact: true })).toBeVisible();
  await page.getByRole('row').filter({ hasText: 'Disbursal' }).first().click();
  const detail = page.getByRole('dialog');
  await expect(detail.getByText('A loan payout cannot be reversed here')).toBeVisible();
  await expect(detail.getByText('LOAN_PRINCIPAL:GRC:GOLD')).toBeVisible();
});

test('a reversal is asked for with a reason by Accounts and approved by an MD', async ({ page }) => {
  const narration = 'E2E wrong adjustment';
  await seedPosting(db, narration);
  await loginAs(page, E2E.accounts1);
  await page.goto('/accounts/ledger');
  await expect(page.getByText('Balanced', { exact: true })).toBeVisible();
  await page.getByRole('row').filter({ hasText: narration }).first().click();
  const panel = page.getByRole('dialog');
  await panel.getByLabel('Why should it be reversed?').fill('Entered against the wrong account');
  await panel.getByRole('button', { name: 'Ask for reversal' }).click();
  await expect(panel.getByText('Lakshmi Accounts asked for this posting to be reversed: Entered against the wrong account')).toBeVisible();
  await logout(page);

  await loginAs(page, E2E.md1);
  await page.goto('/accounts/ledger');
  await page.getByRole('link', { name: /Entered against the wrong account/ }).click();
  const md = page.getByRole('dialog');
  await md.getByRole('button', { name: 'Approve reversal' }).click();
  await md.getByRole('button', { name: 'Yes, post the reversal' }).click();
  await expect(md.getByText(/Reversed by posting \d+\./)).toBeVisible();
  await expect(page.getByText('Balanced', { exact: true })).toBeVisible();
});
