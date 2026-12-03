// Owner: 3b track F. The facts an auto-approval policy is checked against, read from the request and the database (no
// second calculation: the repayment history is the servicing engine's repaymentHistory on the loan's own events and
// pinned scheme version; the LTV is the figure the request was raised with — B's top-up / renewal quote, 3a's appraisal
// valuation for a gold loan). Read-only. Anything that cannot be read is reported as unknown, so the policy fails closed.
import {
  and, appraisals, asc, count, customers, eq, loanEvents, loans, schemeVersions, type DbOrTx,
} from '@mmgc/db';
import {
  EngineRuleRequiredError, FLAGGED_LOAN_RISK_FLAGS, LoanEventError, SchemeConfigError, appraisalValuationSchema, computeLtvBps,
  goldLoanRequestDataSchema, parseStoredSchemeConfig, renewalRequestDataSchema, repaymentHistory, topUpRequestDataSchema,
  type OpeningAnchor, type PolicyConditions,
} from '@mmgc/domain';
import type { PolicyFacts, RepaymentFacts, RepaymentUnreadable } from './policy-conditions';
import type { PolicyRequestView } from './types';

/** The request fields the facts are read from (the hook's view, or a stored request for the preview). */
export type PolicyFactsRequest = Pick<PolicyRequestView, 'type' | 'customerId' | 'amountPaise' | 'loanId' | 'appraisalId' | 'data'>;

/** How an engine refusal reads in the evidence (AM-15: a missing scheme rule is a refusal, never ₹0 and never a 500). */
export function classifyEngineError(e: unknown): RepaymentUnreadable | null {
  if (e instanceof EngineRuleRequiredError) return 'SCHEME_RULE_MISSING';
  if (e instanceof SchemeConfigError || e instanceof LoanEventError || e instanceof RangeError) return 'UNREADABLE';
  return null;
}

const unreadable = (loanId: string, why: RepaymentUnreadable): RepaymentFacts => ({ loanId, windowFrom: null, historyFrom: null, overdueCount: null, unreadable: why });

/**
 * The loan's repayment history over the last `months` months as of `asOf` (engine repaymentHistory with the loan's pinned
 * scheme version and, for an imported loan, the MD's opening anchor — the same inputs as loanBalance).
 */
export async function loanRepaymentFacts(db: DbOrTx, loanId: string, months: number, asOf: string): Promise<RepaymentFacts> {
  const [l] = await db.select({
    source: loans.source, loanDate: loans.loanDate, openingAnchor: loans.openingAnchor, schemeId: loans.schemeId, schemeVersion: loans.schemeVersion,
  }).from(loans).where(eq(loans.id, loanId));
  if (!l) return unreadable(loanId, 'NO_LOAN');
  // An imported loan is worked out only after an MD assigned its scheme and opening anchor (as loanBalance).
  if (!l.schemeId || l.schemeVersion === null || (l.source === 'IMPORT' && l.openingAnchor === null)) return unreadable(loanId, 'NO_SCHEME');
  // Final review m-A4: one query after the other — inside a transaction `db` is one connection (pg 9 refuses overlap).
  const [v] = await db.select({ config: schemeVersions.config }).from(schemeVersions)
    .where(and(eq(schemeVersions.schemeId, l.schemeId), eq(schemeVersions.version, l.schemeVersion)));
  const events = await db.select({
    id: loanEvents.id, seq: loanEvents.seq, kind: loanEvents.kind, eventDate: loanEvents.eventDate, principalPaise: loanEvents.principalPaise,
    interestPaise: loanEvents.interestPaise, payload: loanEvents.payload,
  }).from(loanEvents).where(eq(loanEvents.loanId, loanId)).orderBy(asc(loanEvents.seq));
  if (!v) return unreadable(loanId, 'UNREADABLE');
  try {
    // The opening anchor exactly as loanBalance builds it (domain loan-figures.ts).
    const anchor: OpeningAnchor | undefined = l.source !== 'IMPORT' ? undefined
      : l.openingAnchor === 'AS_OF_DATE' ? { kind: 'AS_OF_DATE' } : { kind: 'ORIGINAL_LOAN_DATE', loanDate: l.loanDate ?? '' };
    const opts = anchor ? { openingAnchor: anchor } : {};
    const h = repaymentHistory(events, parseStoredSchemeConfig(v.config), asOf, months, opts);
    return { loanId, windowFrom: h.windowFrom, historyFrom: h.historyFrom, overdueCount: h.overdueInWindow.length, unreadable: null };
  } catch (e) {
    const why = classifyEngineError(e);
    if (why === null) throw e;
    return unreadable(loanId, why);
  }
}

/** KYC verified = none of the identity flags of decision 2.7 (Aadhaar not verified, imported record unchecked) — F-8. */
async function customerFacts(db: DbOrTx, customerId: string): Promise<{ kycVerified: boolean; closedLoans: number } | null> {
  // m-A4: one after the other on one connection.
  const [c] = await db.select({ riskFlags: customers.riskFlags }).from(customers).where(eq(customers.id, customerId));
  // F-3 (as recommended, confirm): earlier closed loans in every MMGC company.
  const [closed] = await db.select({ n: count() }).from(loans).where(and(eq(loans.customerId, customerId), eq(loans.status, 'CLOSED')));
  if (!c) return null;
  const flags = c.riskFlags as readonly string[];
  return { kycVerified: !FLAGGED_LOAN_RISK_FLAGS.some((f) => flags.includes(f)), closedLoans: Number(closed?.n ?? 0) };
}

/** The request's own loan (it must be the customer's, and the loan the request names). */
async function loanOf(db: DbOrTx, r: PolicyFactsRequest, loanId: string) {
  if (r.loanId !== loanId) return null;
  const [l] = await db.select({ customerId: loans.customerId, goldLotId: loans.goldLotId }).from(loans).where(eq(loans.id, loanId));
  return l && l.customerId === r.customerId ? l : null;
}

/**
 * The facts for one policy's conditions (the window is the policy's own N months), or null when the request is not
 * the kind the policy is about or its data cannot be read (the policy then does not decide).
 */
export async function gatherPolicyFacts(
  db: DbOrTx, r: PolicyFactsRequest, conditions: PolicyConditions, asOf: string,
): Promise<PolicyFacts | null> {
  if (r.amountPaise === null || r.customerId === null) return null;
  const who = await customerFacts(db, r.customerId);
  if (!who) return null;
  const base = { amountPaise: r.amountPaise, ...who };
  switch (conditions.type) {
    case 'TOP_UP': {
      if (r.type !== 'LOAN_TOPUP') return null;
      const d = topUpRequestDataSchema.safeParse(r.data);
      if (!d.success || BigInt(d.data.amountPaise) !== r.amountPaise || !(await loanOf(db, r, d.data.loanId))) return null;
      const repayment = await loanRepaymentFacts(db, d.data.loanId, conditions.noOverdueMonths, asOf);
      return { ...base, ltvBps: d.data.ltvAfterBps, repayment, overdueInWindow: repayment.overdueCount === null ? null : repayment.overdueCount > 0 };
    }
    case 'RENEWAL': {
      if (r.type !== 'LOAN_RENEWAL') return null;
      const d = renewalRequestDataSchema.safeParse(r.data);
      const loan = d.success ? await loanOf(db, r, d.data.loanId) : null;
      if (!d.success || !loan) return null;
      const repayment = await loanRepaymentFacts(db, d.data.loanId, conditions.cleanHistoryMonths, asOf);
      return {
        ...base, ltvBps: d.data.ltvAfterBps, repayment, overdueInWindow: repayment.overdueCount === null ? null : repayment.overdueCount > 0,
        sameGold: loan.goldLotId !== null && loan.goldLotId === d.data.lotId,
      };
    }
    case 'REPEAT_CUSTOMER_GOLD_LOAN': {
      if (r.type !== 'GOLD_LOAN') return null;
      const d = goldLoanRequestDataSchema.safeParse(r.data);
      if (!d.success || d.data.appraisalId !== r.appraisalId || BigInt(d.data.amountPaise) !== r.amountPaise) return null;
      // The LTV the approver sees (3a approval summary): the amount against the appraisal's frozen metal value.
      const [a] = await db.select({ customerId: appraisals.customerId, valuation: appraisals.valuation }).from(appraisals).where(eq(appraisals.id, d.data.appraisalId));
      if (!a || a.customerId !== r.customerId) return null;
      const v = appraisalValuationSchema.safeParse(a.valuation);
      const ltvBps = v.success ? computeLtvBps(r.amountPaise, BigInt(v.data.metalValuePaise)) : null;
      return { ...base, ltvBps, overdueInWindow: null };
    }
    case 'INTEREST_UPI_POSTING':
      return null;
  }
}
