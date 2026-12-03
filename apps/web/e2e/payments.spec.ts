// Owner: 3b track A. The counter payment journey (plan §3 A) on directly seeded loans: Operations takes a cash payment
// (split shown with its explanation before confirming) → receipt; today's receipts list it; Accounts asks for a
// reversal, an MD approves, Accounts reverses it. Imported loans: nothing is processed until an MD assigns the scheme
// (suggested from the Excel rate, never pre-chosen); a second MD confirms; the first applies it.
import { expect, test, type Page } from '@playwright/test';
import { E2E } from './fixtures';
import { loginAs, logout } from './helpers';
import { createDb, eq, payments } from '@mmgc/db';
import { E2E_DATABASE_URL } from './env';
import { latestRequestId, retirePayments, seedPayments, type PaymentsSeed } from './payments-seed';

let seed: PaymentsSeed;
test.beforeAll(async () => { seed = await seedPayments(); });
test.afterAll(async () => { await retirePayments(seed); });

async function approveInPanel(page: Page, requestId: string) {
  await page.goto(`/approvals?view=open&open=${requestId}`);
  const panel = page.getByRole('dialog');
  await panel.getByRole('button', { name: 'Approve', exact: true }).click();
  await panel.getByRole('button', { name: 'Yes, approve' }).click();
  await expect(panel.getByText('Completed', { exact: true }).first()).toBeVisible();
}

test('Operations takes a cash payment: split and explanation first, then the receipt; Accounts reverses it after an MD approves', async ({ page }) => {
  await loginAs(page, E2E.operations);
  await page.goto(`/loans/${seed.loanId}`);
  const panel = page.getByRole('region', { name: 'Take a payment' });
  await expect(panel).toBeVisible();
  await panel.locator('#pay-amount').fill('2000');
  await panel.getByRole('button', { name: 'Show the split' }).click();
  const split = panel.getByRole('region', { name: 'How this payment is split' });
  await expect(split.getByText('Interest', { exact: true })).toBeVisible();
  await split.getByText('Explain these figures').click();
  await expect(split.getByText(/^Interest: due/).first()).toBeVisible();
  await expect(panel.getByRole('radio', { name: 'Cash' })).toBeChecked();
  await panel.getByRole('button', { name: 'Confirm and record the payment' }).click();
  await expect(panel.getByText(/Payment recorded\. Receipt EPAY-R\d+\./)).toBeVisible();
  const receiptNo = (await panel.getByText(/Payment recorded/).textContent())!.match(/EPAY-R\d+/)![0];
  await panel.getByRole('link', { name: `Open receipt ${receiptNo}` }).click();
  await expect(page.getByRole('heading', { level: 1, name: `Receipt ${receiptNo}` })).toBeVisible();
  const paymentId = page.url().split('/payments/')[1]!;
  expect(page.url()).not.toContain(seed.cid);
  await expect(page.getByText('₹2,000').first()).toBeVisible();

  // Today's receipts at the branch.
  await page.goto('/payments');
  await expect(page.getByRole('heading', { level: 1, name: 'Payments' })).toBeVisible();
  await expect(page.getByRole('link', { name: receiptNo })).toBeVisible();
  await logout(page);

  // Accounts asks for the reversal (a reason is required); an MD approves; Accounts reverses it.
  await loginAs(page, E2E.accounts1);
  await page.goto(`/payments/${paymentId}`);
  await page.getByLabel('Why it must be reversed').fill('Recorded on the wrong loan');
  await page.getByRole('button', { name: 'Ask for the reversal' }).click();
  // The page now shows the open request instead of the form.
  await expect(page.getByText(/Reversal request \S+ is waiting for approval\./)).toBeVisible();
  await logout(page);

  await loginAs(page, E2E.md1);
  const requestId = await latestRequestId('PAYMENT_REVERSAL', seed.loanId);
  await approveInPanel(page, requestId);
  await logout(page);

  await loginAs(page, E2E.accounts1);
  await page.goto(`/payments/${paymentId}`);
  await page.getByRole('button', { name: 'Reverse the payment now' }).click();
  await page.getByRole('button', { name: 'Yes, reverse it' }).click();
  // The page re-renders as reversed (the reversal card is gone), also after a reload.
  await expect(page.getByText(/This payment was reversed/)).toBeVisible();
  await page.reload();
  await expect(page.getByText(/This payment was reversed/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Ask for the reversal' })).toHaveCount(0);
});

test('final review P-I14/P-I3: a back-dated payment is asked for, approved by the OH and recorded as approved; a second one is withdrawn', async ({ page }) => {
  const yesterday = new Date(Date.now() + 5.5 * 3600_000 - 86_400_000).toISOString().slice(0, 10);
  const ask = async (amount: string) => {
    await page.goto(`/loans/${seed.loanId}`);
    const panel = page.getByRole('region', { name: 'Take a payment' });
    await panel.getByText('Record a payment received on an earlier day').click();
    await panel.getByLabel('Day the money was received').fill(yesterday);
    await panel.locator('#bd-amount').fill(amount);
    await panel.locator('#bd-mode').selectOption('CASH');
    await panel.getByLabel('Why it was not recorded that day').fill('Paid at the village camp');
    await panel.getByRole('button', { name: 'Ask for approval' }).click();
    await expect(panel.getByText(/Back-dated payment request \S+ sent for approval\./)).toBeVisible();
    return latestRequestId('PAYMENT_BACKDATE', seed.loanId);
  };
  await loginAs(page, E2E.operations);
  const first = await ask('500');
  await logout(page);
  await loginAs(page, E2E.oh);
  await approveInPanel(page, first);
  await logout(page);
  await loginAs(page, E2E.operations);
  await page.goto(`/loans/${seed.loanId}`);
  // The row by its approved line (the button's own text changes when it is armed).
  const approved = page.getByRole('listitem').filter({ hasText: /received on .* by Cash/ });
  await approved.getByRole('button', { name: 'Record this payment' }).click();
  await approved.getByRole('button', { name: 'Yes, record it' }).click();
  // The approved row disappears once it is recorded (the panel re-renders): read the database.
  const { db, pool } = createDb(E2E_DATABASE_URL, { max: 1 });
  try {
    await expect.poll(async () => (await db.select().from(payments).where(eq(payments.backdateRequestId, first))).length).toBe(1);
    const [p] = await db.select().from(payments).where(eq(payments.backdateRequestId, first));
    expect(p).toMatchObject({ businessDate: yesterday, amountPaise: 50_000n, mode: 'CASH' });
  } finally {
    await pool.end();
  }
  // A second approved back-date that is no longer wanted is withdrawn (P-I3): it leaves the list.
  const second = await ask('400');
  await logout(page);
  await loginAs(page, E2E.oh);
  await approveInPanel(page, second);
  await logout(page);
  await loginAs(page, E2E.operations);
  await page.goto(`/loans/${seed.loanId}`);
  const item = page.getByRole('listitem').filter({ hasText: /received on .* by Cash/ });
  await item.getByText(/^Withdraw approval /).click();
  await item.getByLabel('Why the approval is withdrawn').fill('Customer paid it today instead');
  await item.getByRole('button', { name: 'Withdraw this approval' }).click();
  await item.getByRole('button', { name: 'Yes, withdraw it' }).click();
  await expect(page.getByRole('button', { name: 'Record this payment' })).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole('button', { name: 'Record this payment' })).toHaveCount(0);
  await logout(page);
});

test('final review P-I4: the "Interest payment" tile finds the loan and takes a payment on it', async ({ page }) => {
  await loginAs(page, E2E.operations);
  await page.goto('/loans/new');
  await page.getByRole('link', { name: 'Interest payment', exact: true }).click();
  await page.waitForURL('**/payments');
  const find = page.getByRole('region', { name: 'Take a payment' });
  await find.getByLabel('Loan number or customer').fill(seed.subHead);
  await find.getByRole('button', { name: 'Find' }).click();
  await find.getByRole('link', { name: `Take a payment on ${seed.subHead}` }).click();
  await page.waitForURL(`**/loans/${seed.loanId}#payment`);
  const panel = page.getByRole('region', { name: 'Take a payment' });
  await panel.locator('#pay-amount').fill('1000');
  await panel.getByRole('button', { name: 'Show the split' }).click();
  await panel.getByRole('button', { name: 'Confirm and record the payment' }).click();
  await expect(panel.getByText(/Payment recorded\. Receipt EPAY-R\d+\./)).toBeVisible();
});

test('An imported loan waits for its scheme: one MD assigns it (suggested, not pre-chosen) and it applies at once; every MD is told', async ({ page }) => {
  await loginAs(page, E2E.md1);
  await page.goto(`/loans/${seed.importedLoanId}`);
  const panel = page.getByRole('region', { name: 'Take a payment' });
  await expect(panel.getByText(/has no scheme yet\. Nothing can be done on it/)).toBeVisible();
  await panel.getByRole('link', { name: 'Assign scheme' }).click();
  await page.waitForURL(`**/admin/imported-loans?loan=${seed.importedLoanId}`);
  await expect(page.getByRole('heading', { level: 1, name: 'Imported loans' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Create a scheme' }).first()).toHaveAttribute('href', '/admin/schemes?open=new');
  const card = page.getByRole('listitem').filter({ has: page.getByRole('link', { name: seed.importedSubHead }) });
  await expect(card.getByText(new RegExp(`Suggestion \\(check it before you choose\\): ${seed.schemeCode}`))).toBeVisible();
  const select = card.getByLabel('Scheme', { exact: true });
  await expect(select).toHaveValue('');
  await select.selectOption(`${seed.schemeId}:1`);
  await card.getByRole('radio', { name: 'The Excel file’s as-of date' }).check();
  await card.getByLabel('Why this scheme').fill('Same rate as the Excel file');
  await card.getByRole('button', { name: 'Assign the scheme' }).click();
  // Product owner 3 Dec: one MD alone, applied at once — the loan leaves the waiting list.
  await expect(page.getByRole('link', { name: seed.importedSubHead })).toHaveCount(0);
  await page.goto(`/loans/${seed.importedLoanId}`);
  await expect(page.getByText(/has no scheme yet/)).toHaveCount(0);
  await logout(page);
  // Every MD is told on their home page.
  await loginAs(page, E2E.md2);
  await expect(page.getByText(new RegExp(`An MD assigned scheme .* to imported loan ${seed.importedSubHead}\\. It applies at once\\.`)).first()).toBeVisible();
});
