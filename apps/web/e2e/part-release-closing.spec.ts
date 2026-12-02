import { expect, test } from '@playwright/test';
import { E2E } from './fixtures';
import { loginAs, logout } from './helpers';
import { e2eDb } from './payouts-seed';
import { seedServicingLoan } from './part-release-closing-seed';

// Track C journey (plan §3 C) on this branch: tick jewels → live amount → OH approves (summary) → the approved release
// waits at the counter; the amount to close to the day (minimum days) with its explanation; the hand-back screen.
// The money steps (A's postPaymentInTx) and Stage 4's hand-over are stubs here: H runs them end to end.

test('part release: tick the chain → ₹50,450.00 needed → OH approves with the summary → ready at the counter', async ({ page }) => {
  const db = e2eDb();
  const s = await seedServicingLoan(db.db);
  await db.pool.end();
  await loginAs(page, E2E.operations);
  await page.goto(`/loans/${s.loanId}/part-release`);
  await expect(page.getByRole('heading', { level: 1, name: 'Part release' })).toBeVisible();
  await page.getByLabel(/1\. Chain/).check();
  const quote = page.getByTestId('part-release-quote');
  await expect(quote).toContainText('₹50,450.00');
  await expect(quote).toContainText('69.44%');
  // Every jewel ticked is a closing, not a part release.
  await page.getByLabel(/2\. Ring/).check();
  await expect(quote).toContainText('closing the loan');
  await page.getByLabel(/2\. Ring/).uncheck();
  await expect(quote).toContainText('₹50,450.00');
  await page.getByRole('button', { name: 'Ask for approval' }).click();
  await page.getByRole('button', { name: /Ask for approval — ₹50,450.00/ }).click();
  // The picker's "sent" message, or — once the page refreshes with the request — its "waiting for approval" notice.
  const sent = page.getByText(/Part release \S+ (sent for approval|is waiting for approval)/).first();
  await expect(sent).toBeVisible();
  const ref = /Part release (\S+) (sent|is waiting)/.exec((await sent.textContent())!)![1]!;
  await logout(page);

  await loginAs(page, E2E.oh);
  await page.goto('/approvals?view=mine');
  await page.getByText(ref, { exact: true }).click();
  const panel = page.getByRole('dialog');
  const summary = panel.getByTestId('part-release-summary');
  await expect(summary).toContainText('Chain');
  await expect(summary).toContainText('₹50,450.00');
  await expect(summary).toContainText('₹40,000.00');
  await panel.getByRole('button', { name: 'Approve', exact: true }).click();
  await panel.getByRole('button', { name: 'Yes, approve' }).click();
  await expect(panel.getByText(/Approved|Completed/).first()).toBeVisible();
  await logout(page);

  await loginAs(page, E2E.operations);
  await page.goto(`/loans/${s.loanId}/part-release`);
  await expect(page.getByRole('heading', { name: 'Approved: take the payment and release' })).toBeVisible();
  await expect(page.getByTestId('part-release-quote')).toContainText('₹50,450.00');
  await expect(page.getByLabel('New photos of the jewels kept')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Take ₹50,450.00 and release' })).toBeVisible();
});

test('closing: the amount to the day with the minimum-days interest, explained; the loan page links here', async ({ page }) => {
  const db = e2eDb();
  const s = await seedServicingLoan(db.db);
  await db.pool.end();
  await loginAs(page, E2E.operations);
  await page.goto(`/loans/${s.loanId}`);
  await page.getByRole('link', { name: 'Close the loan' }).click();
  await expect(page).toHaveURL(new RegExp(`/loans/${s.loanId}/close$`));
  const q = page.getByTestId('closing-quote');
  await expect(q).toContainText('₹91,350.00');
  await expect(q).toContainText('₹900.00');
  await q.getByText('How it is worked out').click();
  await expect(q).toContainText('minimum number of days');
  await expect(page.getByRole('button', { name: 'Take ₹91,350.00 and close' })).toBeVisible();
  await page.getByLabel('How the customer pays').selectOption('UPI');
  await expect(page.getByLabel('UTR / bank reference')).toBeVisible();
  // Find the loan from the start screen's "Close a loan".
  await page.goto(`/loans/close?q=${encodeURIComponent(s.subHead)}`);
  await expect(page.getByRole('link', { name: `Close ${s.subHead}` })).toBeVisible();
});

test('hand-back: an open loan with nothing released waits, in plain words', async ({ page }) => {
  const db = e2eDb();
  const s = await seedServicingLoan(db.db);
  await db.pool.end();
  await loginAs(page, E2E.locker1);
  await page.goto(`/loans/${s.loanId}/hand-back`);
  await expect(page.getByRole('heading', { level: 1, name: 'Hand back gold' })).toBeVisible();
  await expect(page.getByText('This loan is open and nothing has been released from it.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Start the hand-back' })).toHaveCount(0);
});
