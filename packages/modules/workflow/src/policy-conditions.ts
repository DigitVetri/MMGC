// Owner: 3b track F. Pure condition evaluators per policy type (every number MD-set; no LTV bands — explicit LTV %).
// PDF §12.1: "If every condition is met, it approves the request, records exactly which policy and which data it used".
// Each condition is checked against the facts gathered by policy-facts.ts; anything unknown fails (fail closed), and
// the evidence lists every condition with its threshold, the value seen and whether it passed.
import type { PolicyConditions, PolicyEvidence } from '@mmgc/domain';

/** Why a loan's dues could not be worked out (the policy then does not approve). */
export type RepaymentUnreadable = 'NO_LOAN' | 'NO_SCHEME' | 'SCHEME_RULE_MISSING' | 'UNREADABLE';

/**
 * The loan's repayment history over the policy's window (the servicing engine's repaymentHistory, contracts part 2):
 * the overdue episodes between `windowFrom` (asOf − N months) and asOf, and where the loan's known history starts.
 */
export interface RepaymentFacts {
  loanId: string;
  /** asOf − N calendar months (null when the dues could not be worked out). */
  windowFrom: string | null;
  /** The loan's history starts here (an imported loan knows nothing before its import). */
  historyFrom: string | null;
  /** Interest dues (or the loan at maturity) left unpaid beyond their grace days within the window. */
  overdueCount: number | null;
  unreadable: RepaymentUnreadable | null;
}

/** The facts a policy is checked against (gathered by evaluatePolicies from the request and the customer's loans). */
export interface PolicyFacts {
  amountPaise: bigint;
  /** LTV after the request, bps (top-up: after; renewal / repeat loan: at the amount). */
  ltvBps: number | null;
  kycVerified: boolean;
  /** Interest dues left unpaid beyond grace in the window (repaymentHistory, contracts part 2). */
  overdueInWindow: boolean | null;
  closedLoans: number;
  /** TOP_UP / RENEWAL: the request's loan history over the policy's window (absent / null = unknown → fails). */
  repayment?: RepaymentFacts | null;
  /** RENEWAL: the renewal re-values the loan's own gold lot (absent / null = unknown → fails). */
  sameGold?: boolean | null;
}

type Check = PolicyEvidence['checks'][number];

const check = (condition: string, threshold: Check['threshold'], actual: Check['actual'], passed: boolean): Check => ({ condition, threshold, actual, passed });

const below = (actual: bigint | number | null, max: bigint | number): boolean => actual !== null && actual < max;

/** LTV strictly below the MD's explicit % (PDF: "loan-to-value after top-up below 70 %"). */
const ltvCheck = (maxBps: number, f: PolicyFacts): Check => check('LTV_BELOW_BPS', maxBps, f.ltvBps, below(f.ltvBps, maxBps));

/** Amount strictly below the MD's ₹ figure (PDF: "amount below ₹50,000"). */
const amountCheck = (maxPaise: string, f: PolicyFacts): Check =>
  check('AMOUNT_BELOW_PAISE', maxPaise, f.amountPaise.toString(), f.amountPaise < BigInt(maxPaise));

/**
 * The repayment conditions (TOP_UP "no overdue in N months", RENEWAL "clean repayment history over N months"): the
 * loan's dues can be worked out, its known history covers the whole window (a younger loan is not proven clean — F-6),
 * and no overdue episode falls in the window.
 */
function historyChecks(condition: 'NO_OVERDUE_MONTHS' | 'CLEAN_HISTORY_MONTHS', months: number, f: PolicyFacts): Check[] {
  const r = f.repayment ?? null;
  const readable = r !== null && r.unreadable === null && r.windowFrom !== null && r.historyFrom !== null && r.overdueCount !== null;
  const covers = readable && r.historyFrom! <= r.windowFrom!;
  // overdueInWindow (the contract fact) must say the same as the count; a contradiction fails closed.
  const consistent = readable && f.overdueInWindow === r.overdueCount! > 0;
  return [
    check('LOAN_HISTORY_READABLE', true, r === null ? null : r.unreadable ?? true, readable),
    check('HISTORY_COVERS_WINDOW', r?.windowFrom ?? months, r?.historyFrom ?? null, covers),
    check(condition, months, r?.overdueCount ?? null, readable && consistent && r.overdueCount === 0),
  ];
}

/** Whether the facts meet the conditions, with the evidence (each condition, threshold, value seen, passed). */
export function evaluatePolicyConditions(
  conditions: PolicyConditions, facts: PolicyFacts, meta: { policyCode: string; policyVersion: number; evaluatedAt: Date },
): { matches: boolean; evidence: PolicyEvidence } {
  let checks: Check[];
  switch (conditions.type) {
    case 'TOP_UP':
      checks = [
        check('KYC_VERIFIED', true, facts.kycVerified, facts.kycVerified === true),
        ...historyChecks('NO_OVERDUE_MONTHS', conditions.noOverdueMonths, facts),
        ltvCheck(conditions.maxLtvAfterBps, facts),
        amountCheck(conditions.maxAmountPaise, facts),
      ];
      break;
    case 'RENEWAL':
      checks = [
        check('SAME_GOLD', true, facts.sameGold ?? null, facts.sameGold === true),
        ...historyChecks('CLEAN_HISTORY_MONTHS', conditions.cleanHistoryMonths, facts),
        ltvCheck(conditions.maxLtvBps, facts),
      ];
      break;
    case 'REPEAT_CUSTOMER_GOLD_LOAN':
      checks = [
        check('MIN_CLOSED_LOANS', conditions.minClosedLoans, facts.closedLoans, facts.closedLoans >= conditions.minClosedLoans),
        amountCheck(conditions.maxAmountPaise, facts),
        ltvCheck(conditions.maxLtvBps, facts),
      ];
      break;
    case 'INTEREST_UPI_POSTING':
      // Plan §5 conflict 1: nothing to rely on until Stage 11's payment gateway confirms the payment.
      checks = [check('PAYMENT_GATEWAY', true, false, false)];
      break;
  }
  return {
    matches: checks.every((c) => c.passed),
    evidence: { policyCode: meta.policyCode, policyVersion: meta.policyVersion, type: conditions.type, evaluatedAt: meta.evaluatedAt.toISOString(), checks },
  };
}
