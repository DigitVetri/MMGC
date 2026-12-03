// Final review P-I14: the four 3b screens no a11y spec looked at — an approved part release waiting at the counter, the
// hand-back start form (witness), a reversed receipt, the EMI foreclosure form. No serious / critical axe violation, no
// sideways scroll, the h1 present; light and dark.
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { eq, loans, requests } from '@mmgc/db';
import { E2E, type E2EUser } from './fixtures';
import { loginAs } from './helpers';
import { emiDb, seedEmi } from './emi-seed';
import { seedServicingLoan } from './part-release-closing-seed';
import { seedPayments } from './payments-seed';
import { actorOf } from './purchase-seed';
import { seedStage3bSettings } from './stage3b-seed';

const { db, pool } = emiDb();
const ids = { partRelease: '', handBack: '', receipt: '', emi: '' };

async function approve(requestId: string, by: E2EUser) {
  const { decideStep } = await import('@mmgc/workflow');
  const [r] = await db.select({ v: requests.version }).from(requests).where(eq(requests.id, requestId));
  await decideStep(db, await actorOf(db, by) as never, { requestId, expectedVersion: r!.v, decision: 'APPROVE' });
}

test.beforeAll(async () => {
  const lending = await import('@mmgc/lending');
  await seedStage3bSettings(db);
  const ops = await actorOf(db, E2E.operations) as never;
  // An approved part release waiting at the counter.
  const a = await seedServicingLoan(db);
  const pr = await lending.requestPartRelease(db, ops, { loanId: a.loanId, jewelIds: [a.chainId] });
  await approve(pr.requestId, E2E.oh);
  ids.partRelease = a.loanId;
  // A closed loan: the hand-back start form.
  const b = await seedServicingLoan(db);
  {
    // The seed writes the loan without its disbursal posting; closing checks the books, so post it (TEST data).
    const { ensureBranchCashAccount, ensureLoanAccounts, post, postDisbursal } = await import('@mmgc/ledger');
    const [l] = await db.select().from(loans).where(eq(loans.id, b.loanId));
    const branchId = (ops as unknown as { branchId: string }).branchId;
    const cash = await ensureBranchCashAccount(db, branchId);
    await ensureLoanAccounts(db, { concernId: l!.concernId, concernCode: 'GRC', loanType: 'GOLD' });
    await post(db, await actorOf(db, E2E.md1) as never, postDisbursal({
      loanId: l!.id, subHead: l!.subHead, concernId: l!.concernId, concernCode: 'GRC', loanType: 'GOLD', branchId, businessDate: l!.loanDate!,
      amountPaise: l!.principalPaise, sourceAccountCode: cash.code, payoutId: randomUUID(),
    }));
  }
  const q = await lending.quoteClosing(db, ops, { loanId: b.loanId });
  const { payoutSourceAccounts } = await import('@mmgc/ledger');
  const banks = (await payoutSourceAccounts(db, (ops as unknown as { branchId: string }).branchId)).filter((x) => x.kind === 'BANK');
  await lending.closeLoan(db, ops, {
    loanId: b.loanId, expectedTotalPaise: q.totalPaise.toString(), mode: 'BANK', reference: `HB${Date.now().toString().slice(-10)}`,
    receivingAccountId: banks.length > 1 ? banks[0]!.id : null,
  });
  ids.handBack = b.loanId;
  // A reversed receipt.
  const p = await seedPayments();
  const pq = await lending.quotePayment(db, ops, { loanId: p.loanId, amountPaise: '20000' });
  const paid = await lending.takePayment(db, ops, { loanId: p.loanId, amountPaise: '20000', mode: 'CASH', reference: null, proofDocumentId: null, excessChoice: null, expectedSplit: lending.expectedSplitOf(pq) });
  const acc = await actorOf(db, E2E.accounts1) as never;
  const rev = await lending.requestPaymentReversal(db, acc, { paymentId: paid.paymentId, reason: 'Recorded on the wrong loan' });
  await approve(rev.requestId, E2E.md1);
  await lending.reversePayment(db, acc, { requestId: rev.requestId });
  ids.receipt = paid.paymentId;
  // The EMI foreclosure form.
  ids.emi = (await seedEmi(db)).pastLoanId;
});
test.afterAll(async () => { await pool.end(); });

async function check(page: Page) {
  await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
  await expect(page.getByRole('heading', { level: 1, name: 'Page not found' })).toHaveCount(0);
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  expect(r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${v.id} ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`)).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
}

// Each test signs in as the person who uses the screen (the matrix projects start signed in as an MD otherwise).
test.use({ storageState: { cookies: [], origins: [] } });

for (const theme of ['light', 'dark'] as const) {
  test.describe(`3b money screens, ${theme}`, () => {
    test.beforeEach(async ({ context, baseURL }) => { await context.addCookies([{ name: 'theme', value: theme, url: baseURL! }]); });
    test('the approved part release at the counter', async ({ page }) => {
      await loginAs(page, E2E.operations);
      await page.goto(`/loans/${ids.partRelease}/part-release`);
      await expect(page.getByRole('heading', { name: 'Approved: take the payment and release' })).toBeVisible();
      await check(page);
    });
    test('the hand-back start form (witness)', async ({ page }) => {
      await loginAs(page, E2E.locker1);
      await page.goto(`/loans/${ids.handBack}/hand-back`);
      await expect(page.getByRole('button', { name: 'Start the hand-back' })).toBeVisible();
      await check(page);
    });
    test('a reversed receipt', async ({ page }) => {
      await loginAs(page, E2E.accounts1);
      await page.goto(`/payments/${ids.receipt}`);
      await expect(page.getByText(/This payment was reversed/)).toBeVisible();
      await check(page);
    });
    test('the EMI foreclosure form', async ({ page }) => {
      await loginAs(page, E2E.operations);
      await page.goto(`/loans/${ids.emi}`);
      await expect(page.getByTestId('emi-foreclosure').getByRole('form', { name: 'Take the payment and close the loan' })).toBeVisible();
      await check(page);
    });
  });
}
