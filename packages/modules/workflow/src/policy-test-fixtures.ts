// Test-only fixtures for track F's policy tests (not exported from the package). Every threshold, amount and scheme
// here is a TEST value, not an MMGC rule (MMGC starts with no policies, F-1).
import { randomUUID } from 'node:crypto';
import { appraisals, customers, eq, loanEvents, loans, type Db } from '@mmgc/db';
import { TEST_SCHEME_CONFIG_V2_MMGC, insertTestGoldLot, insertTestScheme } from '@mmgc/db/testing';
import { addDays, todayIST, type PolicyConditions } from '@mmgc/domain';
import { seedConcern, type TestStaff } from '@mmgc/platform/testing';

export interface PolicyWorld {
  db: Db;
  ops: TestStaff;
  valuer: TestStaff;
  concernId: string;
  scheme: { schemeId: string; schemeVersion: number };
}

let subHead = 0;
let lotNo = 0;

export async function makePolicyScheme(db: Db): Promise<{ concernId: string; scheme: { schemeId: string; schemeVersion: number } }> {
  const grc = await seedConcern(db, 'GRC');
  return { concernId: grc.id, scheme: await insertTestScheme(db, grc.id, TEST_SCHEME_CONFIG_V2_MMGC) };
}

/**
 * A NATIVE gold loan disbursed `daysAgo` days before today (IST) with its DISBURSAL event (no gold lot). No payments: a
 * loan older than its first due + 7 grace days (TEST_SCHEME_CONFIG_V2) is overdue.
 */
export async function makeGoldLoan(
  w: PolicyWorld, customer: { id: string; branchId: string }, daysAgo: number, principal = 10_000_000n,
): Promise<{ loanId: string; loanDate: string }> {
  const loanDate = addDays(todayIST(), -daysAgo);
  const [l] = await w.db.insert(loans).values({
    customerId: customer.id, concernId: w.concernId, type: 'GOLD', subHead: `GRC P${++subHead}`, principalPaise: principal, source: 'NATIVE', loanDate, ...w.scheme,
  }).returning();
  await w.db.insert(loanEvents).values({ loanId: l!.id, seq: 1, kind: 'DISBURSAL', eventDate: loanDate, principalPaise: principal, payload: {} });
  return { loanId: l!.id, loanDate };
}

/** A loan on its own gold lot: the lot's INTAKE event and the loan (gold_lot_id) in one transaction (Stage 4 guard). */
export async function makeLoanOnLot(
  w: PolicyWorld, customer: { id: string; branchId: string }, daysAgo: number, principal = 10_000_000n,
): Promise<{ loanId: string; lotId: string; loanDate: string }> {
  const loanDate = addDays(todayIST(), -daysAgo);
  let loanId = '';
  const lot = await insertTestGoldLot(w.db, {
    lotNo: `LOT8${String(++lotNo).padStart(5, '0')}`, ownerKind: 'LOAN', customerId: customer.id, branchId: customer.branchId, referenceGrossMg: 10_250, referenceNetMg: 10_000,
  }, {
    holderStaffId: w.valuer.id,
    alsoInTx: async (tx, placed) => {
      const [l] = await tx.insert(loans).values({
        customerId: customer.id, concernId: w.concernId, type: 'GOLD', subHead: `GRC L${++subHead}`, principalPaise: principal, source: 'NATIVE',
        loanDate, goldLotId: placed.id, ...w.scheme,
      }).returning();
      await tx.insert(loanEvents).values({ loanId: l!.id, seq: 1, kind: 'DISBURSAL', eventDate: loanDate, principalPaise: principal, payload: {} });
      loanId = l!.id;
    },
  });
  return { loanId, lotId: lot.id, loanDate };
}

/** A loan of the customer that has been closed (an earlier loan: the repeat-customer policy counts these). */
export async function makeClosedLoan(w: PolicyWorld, customer: { id: string; branchId: string }): Promise<void> {
  const { loanId } = await makeGoldLoan(w, customer, 400);
  await w.db.update(loans).set({ status: 'CLOSED' }).where(eq(loans.id, loanId));
}

let cidNo = 0;
export async function makePolicyCustomer(db: Db, branchId: string, riskFlags: string[] = []): Promise<{ id: string; cid: string; branchId: string }> {
  const cid = `CID7${String(++cidNo).padStart(3, '0')}${Math.floor(Math.random() * 1e5)}`;
  const [c] = await db.insert(customers).values({ cid, branchId, fullName: `Policy Customer ${cidNo}`, nameNormalised: `policy customer ${cidNo}`, riskFlags }).returning();
  return { id: c!.id, cid, branchId };
}

/** LOAN_TOPUP request data as B's quote writes it (figures are test values; the LTV is what the policy reads). */
export const topUpData = (loanId: string, amountPaise: string, ltvAfterBps: number) => ({
  loanId, amountPaise, eligibleTotalPaise: '30000000', maxTopUpPaise: '20000000', settleInterestPaise: '0', settlePenalPaise: '0',
  netPayoutPaise: amountPaise, newPrincipalPaise: String(10_000_000n + BigInt(amountPaise)), ltvAfterBps,
  rules: { tenure: 'KEEP_MATURITY', minimumDaysOnTopUp: 'NOT_APPLY' }, rateDate: todayIST(), goldRateIds: [randomUUID()], asOf: todayIST(),
});

export const topUpInput = (customerId: string, loanId: string, amountPaise: string, ltvAfterBps: number) => ({
  type: 'LOAN_TOPUP' as const, customerId, amountPaise, loanId, data: topUpData(loanId, amountPaise, ltvAfterBps),
});

/** LOAN_RENEWAL request data as B's quote writes it (the amount is the carried principal). */
export const renewalInput = (customerId: string, loanId: string, lotId: string, concernId: string, scheme: { schemeId: string; schemeVersion: number }, ltvAfterBps: number | null) => ({
  type: 'LOAN_RENEWAL' as const, customerId, amountPaise: '10000000', loanId,
  data: {
    loanId, lotId, concernId, ...scheme, schemeChoiceReason: null, oldLoanClosingRules: 'NOT_APPLY', renewalDayInterest: 'BOTH_LOANS',
    interestToPayPaise: '0', penalToPayPaise: '0', principalReductionPaise: '0', requiredPaymentPaise: '0', carriedPrincipalPaise: '10000000',
    eligiblePaise: '20000000', ltvAfterBps, rateDate: todayIST(), goldRateIds: [randomUUID()], asOf: todayIST(),
  },
});

/** A USED appraisal with a valuation snapshot worth `metalValuePaise` (the gold loan's LTV is read against it). */
export async function makeValuedAppraisal(w: PolicyWorld, customer: { id: string; branchId: string }, metalValuePaise: bigint): Promise<string> {
  const [a] = await w.db.insert(appraisals).values({ customerId: customer.id, branchId: customer.branchId, appraiserStaffId: w.valuer.id }).returning();
  const valuation = {
    rateDate: todayIST(), byPurity: [{ purityPpt: 916, netMg: 10_000, goldRateId: randomUUID(), ratePaisePerGram: String(metalValuePaise / 10n), valuePaise: String(metalValuePaise) }],
    totalNetMg: 10_000, metalValuePaise: String(metalValuePaise),
  };
  await w.db.update(appraisals).set({
    status: 'COMPLETED', completedAt: new Date(), rateDate: todayIST(), valuation, eligibility: {}, totalNetMg: 10_000, metalValuePaise,
  }).where(eq(appraisals.id, a!.id));
  await w.db.update(appraisals).set({ status: 'USED' }).where(eq(appraisals.id, a!.id));
  return a!.id;
}

export const goldLoanRequest = (customerId: string, appraisalId: string, amountPaise: string) => ({
  type: 'GOLD_LOAN' as const, customerId, amountPaise, appraisalId,
  data: {
    appraisalId, concernId: randomUUID(), schemeId: randomUUID(), schemeVersion: 1, schemeChoiceReason: null, amountPaise, eligiblePaise: amountPaise, checklist: [],
  },
});

export const TOP_UP_TEST: Extract<PolicyConditions, { type: 'TOP_UP' }> = { type: 'TOP_UP', requireKycVerified: true, noOverdueMonths: 1, maxLtvAfterBps: 7000, maxAmountPaise: '5000000' };
export const RENEWAL_TEST: Extract<PolicyConditions, { type: 'RENEWAL' }> = { type: 'RENEWAL', cleanHistoryMonths: 1, maxLtvBps: 7000 };
export const REPEAT_TEST: Extract<PolicyConditions, { type: 'REPEAT_CUSTOMER_GOLD_LOAN' }> = { type: 'REPEAT_CUSTOMER_GOLD_LOAN', minClosedLoans: 2, maxAmountPaise: '60000000', maxLtvBps: 7500 };
