// Stage 3b contracts: the request-type registry (plan §2). Replaces 3a's hard-coded GOLD_LOAN branches in requests.ts
// (data validation, data ↔ columns match, appraisal / loan / amount rules, where a returned request is picked up, how it
// is resubmitted, the raise permission and the payout purpose). GOLD_LOAN keeps its exact 3a behaviour. The approval
// screen's per-type summary is the web slot `approvals/summaries/<type>.tsx` (lending cannot be imported here).
import {
  REQUEST_TYPES, STAGE3B_REQUEST_DATA_SCHEMAS, STAGE5_REQUEST_DATA_SCHEMAS, goldLoanRequestDataSchema, ipmMemberChangeDataSchema, pledgeRequestDataSchema, pledgeAmountChangeDataSchema, pledgePartReleaseDataSchema, pledgeReleaseDataSchema, investmentInRequestDataSchema, investorPayoutRunRequestDataSchema, waiverRequestDataSchema, type PayoutPurpose, type RequestType,
} from '@mmgc/domain';
import { ValidationError, parseInput, type Permission } from '@mmgc/platform';
import type { z } from 'zod';

export interface RequestColumns {
  amountPaise: string | null;
  appraisalId: string | null;
  loanId: string | null;
}

export interface RequestTypeEntry {
  type: RequestType;
  /** requests.data, validated on raise and on resubmit. */
  dataSchema: z.ZodType;
  /** Who may raise it (and resubmit / cancel their own): GOLD_LOAN requests.raise; 3b types their own permission. */
  raisePermission: Permission;
  appraisal: 'REQUIRED' | 'NONE';
  loan: 'REQUIRED' | 'OPTIONAL' | 'NONE';
  amount: 'REQUIRED' | 'NONE';
  /** The data must describe the same amount / appraisal / loan the request carries (pure; throws ValidationError). */
  assertDataMatches(data: unknown, cols: RequestColumns): void;
  /** Where the raiser picks a RETURNED request up again. */
  returnedHref(requestId: string): string;
  /**
   * GENERIC: the Approvals screen's "Send again" resubmits with the same data. OWN_SERVICE: only the type's own screen /
   * service resubmits it (it re-runs the type's checks — eligibility, rates, quotes); the generic form refuses.
   */
  resubmit: 'GENERIC' | 'OWN_SERVICE';
  /** What the chain's payout steps pay (null: the chain has no payout). Used by preparePayout and the payout dispatcher. */
  payoutPurpose: PayoutPurpose | null;
  /** The track that owns the type's services (contract report §9). */
  owner: '3a' | '3b-a' | '3b-b' | '3b-c' | '3b-d' | '3b-e' | 's5-a' | 's5-b' | 's5-c' | 's5-d' | 's6-f' | 's7-a' | 's7-b' | 's7-d';
  /**
   * Who finishes the work once the chain is COMPLETED (review m3). PAYOUT: the payout check completes it
   * (completePayout). SERVICE: the type's own completing service (reversePayment, postPaymentInTx with the back-date,
   * completeAdjustment, completePartRelease, completeRenewal, applyImportedScheme), run by the raiser or any holder of
   * `permission`, on the COMPLETED request only.
   */
  completion: { by: 'PAYOUT' } | { by: 'SERVICE'; permission: Permission };
}

/** ValidationError with a sentence for the page and the same words for the field. */
const fail = (field: string, message: string): never => {
  const words = message.replace(/\.$/, '');
  throw new ValidationError(`${words}.`, { [field]: words });
};

const sameAmount = (d: { amountPaise?: string }, cols: RequestColumns, what = 'amount') => {
  if (d.amountPaise !== undefined && d.amountPaise !== cols.amountPaise) fail('amountPaise', `The ${what} does not match the request`);
};
const sameLoan = (loanId: string | undefined, cols: RequestColumns) => {
  if (loanId !== undefined && loanId !== cols.loanId) fail('loanId', 'The loan does not match the request');
};

const requestHref = (id: string) => `/approvals?open=${id}`;

/**
 * Every request type. 3b hrefs are the tracks' placeholder routes (contract §5); a type's own service validates its
 * business rules (eligibility, quotes, settings) before raising, inside the same transaction.
 */
export const REQUEST_TYPE_REGISTRY: Record<RequestType, RequestTypeEntry> = {
  GOLD_LOAN: {
    type: 'GOLD_LOAN', dataSchema: goldLoanRequestDataSchema, raisePermission: 'requests.raise', appraisal: 'REQUIRED', loan: 'NONE', amount: 'REQUIRED',
    assertDataMatches(data, cols) {
      const d = data as z.infer<typeof goldLoanRequestDataSchema>;
      if (d.amountPaise !== cols.amountPaise) fail('amountPaise', 'The loan amount does not match the request');
      if (d.appraisalId !== cols.appraisalId) fail('appraisalId', 'The appraisal does not match the request');
    },
    returnedHref: (id) => `/loans/new?request=${id}`,
    resubmit: 'OWN_SERVICE', payoutPurpose: 'LOAN_DISBURSAL', owner: '3a', completion: { by: 'PAYOUT' },
  },
  LOAN_TOPUP: {
    type: 'LOAN_TOPUP', dataSchema: STAGE3B_REQUEST_DATA_SCHEMAS.LOAN_TOPUP, raisePermission: 'topup.request', appraisal: 'NONE', loan: 'REQUIRED', amount: 'REQUIRED',
    assertDataMatches(data, cols) { const d = data as { amountPaise: string; loanId: string }; sameAmount(d, cols, 'top-up amount'); sameLoan(d.loanId, cols); },
    returnedHref: (id) => `/loans/top-up?request=${id}`, resubmit: 'OWN_SERVICE', payoutPurpose: 'TOPUP', owner: '3b-b', completion: { by: 'PAYOUT' },
  },
  LOAN_PART_RELEASE: {
    type: 'LOAN_PART_RELEASE', dataSchema: STAGE3B_REQUEST_DATA_SCHEMAS.LOAN_PART_RELEASE, raisePermission: 'partRelease.request', appraisal: 'NONE', loan: 'REQUIRED',
    amount: 'NONE',
    assertDataMatches(data, cols) { sameLoan((data as { loanId: string }).loanId, cols); },
    returnedHref: (id) => `/loans/part-release?request=${id}`, resubmit: 'OWN_SERVICE', payoutPurpose: null, owner: '3b-c', completion: { by: 'SERVICE', permission: 'partRelease.request' },
  },
  LOAN_RENEWAL: {
    type: 'LOAN_RENEWAL', dataSchema: STAGE3B_REQUEST_DATA_SCHEMAS.LOAN_RENEWAL, raisePermission: 'renewal.request', appraisal: 'NONE', loan: 'REQUIRED', amount: 'REQUIRED',
    assertDataMatches(data, cols) {
      // The request's amount is the new loan's principal (the carried principal: MMGC 1.5 — interest is paid, never added).
      const d = data as { carriedPrincipalPaise: string; loanId: string };
      if (d.carriedPrincipalPaise !== cols.amountPaise) fail('amountPaise', 'The renewal amount does not match the request');
      sameLoan(d.loanId, cols);
    },
    returnedHref: (id) => `/loans/renew?request=${id}`, resubmit: 'OWN_SERVICE', payoutPurpose: null, owner: '3b-b', completion: { by: 'SERVICE', permission: 'renewal.request' },
  },
  GOLD_PURCHASE: {
    type: 'GOLD_PURCHASE', dataSchema: STAGE3B_REQUEST_DATA_SCHEMAS.GOLD_PURCHASE, raisePermission: 'purchase.request', appraisal: 'NONE', loan: 'OPTIONAL',
    amount: 'REQUIRED',
    assertDataMatches() { /* the purchase row holds the figures; D's submitPurchase checks amount = net payable */ },
    returnedHref: (id) => `/purchases?request=${id}`, resubmit: 'OWN_SERVICE', payoutPurpose: 'GOLD_PURCHASE', owner: '3b-d', completion: { by: 'PAYOUT' },
  },
  EMI_LOAN: {
    type: 'EMI_LOAN', dataSchema: STAGE3B_REQUEST_DATA_SCHEMAS.EMI_LOAN, raisePermission: 'emiLoan.request', appraisal: 'NONE', loan: 'NONE', amount: 'REQUIRED',
    assertDataMatches(data, cols) { sameAmount(data as { amountPaise: string }, cols, 'loan amount'); },
    returnedHref: (id) => `/loans/new/emi?request=${id}`, resubmit: 'OWN_SERVICE', payoutPurpose: 'LOAN_DISBURSAL', owner: '3b-e', completion: { by: 'PAYOUT' },
  },
  PAYMENT_REVERSAL: {
    type: 'PAYMENT_REVERSAL', dataSchema: STAGE3B_REQUEST_DATA_SCHEMAS.PAYMENT_REVERSAL, raisePermission: 'payments.reverse.request', appraisal: 'NONE',
    loan: 'REQUIRED', amount: 'NONE',
    assertDataMatches(data, cols) { sameLoan((data as { loanId: string }).loanId, cols); },
    returnedHref: requestHref, resubmit: 'GENERIC', payoutPurpose: null, owner: '3b-a', completion: { by: 'SERVICE', permission: 'payments.reverse.request' },
  },
  PAYMENT_BACKDATE: {
    type: 'PAYMENT_BACKDATE', dataSchema: STAGE3B_REQUEST_DATA_SCHEMAS.PAYMENT_BACKDATE, raisePermission: 'payments.backdate.request', appraisal: 'NONE',
    loan: 'REQUIRED', amount: 'REQUIRED',
    assertDataMatches(data, cols) { const d = data as { amountPaise: string; loanId: string }; sameAmount(d, cols, 'payment'); sameLoan(d.loanId, cols); },
    returnedHref: requestHref, resubmit: 'GENERIC', payoutPurpose: null, owner: '3b-a', completion: { by: 'SERVICE', permission: 'payments.post' },
  },
  CREDIT_ADJUSTMENT: {
    type: 'CREDIT_ADJUSTMENT', dataSchema: STAGE3B_REQUEST_DATA_SCHEMAS.CREDIT_ADJUSTMENT, raisePermission: 'adjustment.request', appraisal: 'NONE',
    loan: 'REQUIRED', amount: 'REQUIRED',
    assertDataMatches(data, cols) { const d = data as { amountPaise: string; toLoanId: string }; sameAmount(d, cols); sameLoan(d.toLoanId, cols); },
    returnedHref: requestHref, resubmit: 'GENERIC', payoutPurpose: null, owner: '3b-a', completion: { by: 'SERVICE', permission: 'adjustment.request' },
  },
  CREDIT_REFUND: {
    type: 'CREDIT_REFUND', dataSchema: STAGE3B_REQUEST_DATA_SCHEMAS.CREDIT_REFUND, raisePermission: 'credit.refund.request', appraisal: 'NONE', loan: 'NONE',
    amount: 'REQUIRED',
    assertDataMatches(data, cols) { sameAmount(data as { amountPaise: string }, cols, 'refund'); },
    returnedHref: requestHref, resubmit: 'GENERIC', payoutPurpose: 'REFUND', owner: '3b-a', completion: { by: 'PAYOUT' },
  },
  IMPORTED_SCHEME_ASSIGN: {
    type: 'IMPORTED_SCHEME_ASSIGN', dataSchema: STAGE3B_REQUEST_DATA_SCHEMAS.IMPORTED_SCHEME_ASSIGN, raisePermission: 'importedLoans.assignScheme',
    appraisal: 'NONE', loan: 'REQUIRED', amount: 'NONE',
    assertDataMatches(data, cols) { sameLoan((data as { loanId: string }).loanId, cols); },
    returnedHref: (id) => `/admin/imported-loans?request=${id}`, resubmit: 'OWN_SERVICE', payoutPurpose: null, owner: '3b-a', completion: { by: 'SERVICE', permission: 'importedLoans.assignScheme' },
  },
  /** 2 Dec (product owner; placeholder chain awaiting MMGC — client sheet Stage 3 Q46): Accounts or an MD raises, another MD approves. */
  OPENING_CORRECTION: {
    type: 'OPENING_CORRECTION', dataSchema: STAGE3B_REQUEST_DATA_SCHEMAS.OPENING_CORRECTION, raisePermission: 'openingCorrection.request',
    appraisal: 'NONE', loan: 'REQUIRED', amount: 'NONE',
    assertDataMatches(data, cols) { sameLoan((data as { loanId: string }).loanId, cols); },
    returnedHref: requestHref, resubmit: 'GENERIC', payoutPurpose: null, owner: '3b-a', completion: { by: 'SERVICE', permission: 'openingCorrection.request' },
  },
  // Stage 5 (contracts): approval only — the chain has no payout steps; the request is COMPLETED when approved and the
  // type's own service finishes the work (lender payouts per line, the exception's effect, the loss hand-off, the
  // reversing correction). Amount limits are REQUIRED takeover settings (refused while unset). No policy approves them.
  TAKEOVER: {
    type: 'TAKEOVER', dataSchema: STAGE5_REQUEST_DATA_SCHEMAS.TAKEOVER, raisePermission: 'takeover.raise', appraisal: 'NONE', loan: 'NONE', amount: 'REQUIRED',
    assertDataMatches(data, cols) { sameAmount(data as { amountPaise: string }, cols, 'amount to pay the lenders'); },
    returnedHref: (id) => `/takeovers?request=${id}`, resubmit: 'OWN_SERVICE', payoutPurpose: null, owner: 's5-a',
    completion: { by: 'SERVICE', permission: 'takeover.pay.prepare' },
  },
  TAKEOVER_FUNDING: {
    type: 'TAKEOVER_FUNDING', dataSchema: STAGE5_REQUEST_DATA_SCHEMAS.TAKEOVER_FUNDING, raisePermission: 'takeover.raise', appraisal: 'NONE', loan: 'NONE',
    amount: 'REQUIRED',
    assertDataMatches(data, cols) { sameAmount(data as { amountPaise: string }, cols, 'amount to pay the lenders'); },
    returnedHref: (id) => `/takeovers?request=${id}`, resubmit: 'OWN_SERVICE', payoutPurpose: null, owner: 's5-a',
    completion: { by: 'SERVICE', permission: 'takeover.pay.prepare' },
  },
  TAKEOVER_EXCEPTION: {
    type: 'TAKEOVER_EXCEPTION', dataSchema: STAGE5_REQUEST_DATA_SCHEMAS.TAKEOVER_EXCEPTION, raisePermission: 'takeover.convert', appraisal: 'NONE', loan: 'NONE',
    amount: 'REQUIRED',
    assertDataMatches(data, cols) { sameAmount(data as { amountPaise: string }, cols, 'difference'); },
    returnedHref: requestHref, resubmit: 'GENERIC', payoutPurpose: null, owner: 's5-c', completion: { by: 'SERVICE', permission: 'takeover.convert' },
  },
  TAKEOVER_LOSS: {
    type: 'TAKEOVER_LOSS', dataSchema: STAGE5_REQUEST_DATA_SCHEMAS.TAKEOVER_LOSS, raisePermission: 'takeover.loss.request', appraisal: 'NONE', loan: 'NONE',
    amount: 'REQUIRED',
    assertDataMatches(data, cols) { sameAmount(data as { amountPaise: string }, cols, 'loss amount'); },
    returnedHref: requestHref, resubmit: 'GENERIC', payoutPurpose: null, owner: 's5-c', completion: { by: 'SERVICE', permission: 'takeover.loss.request' },
  },
  TAKEOVER_PAYMENT_CORRECTION: {
    type: 'TAKEOVER_PAYMENT_CORRECTION', dataSchema: STAGE5_REQUEST_DATA_SCHEMAS.TAKEOVER_PAYMENT_CORRECTION, raisePermission: 'takeover.pay.prepare',
    appraisal: 'NONE', loan: 'NONE', amount: 'REQUIRED',
    assertDataMatches(data, cols) { sameAmount(data as { amountPaise: string }, cols, 'correction'); },
    returnedHref: requestHref, resubmit: 'GENERIC', payoutPurpose: null, owner: 's5-b', completion: { by: 'SERVICE', permission: 'takeover.pay.prepare' },
  },
  // Stage 6 · F: carried out by the counter — posted with the payment that pays the rest (DV 6.200).
  WAIVER: {
    type: 'WAIVER', dataSchema: waiverRequestDataSchema, raisePermission: 'waivers.request', appraisal: 'NONE', loan: 'REQUIRED', amount: 'REQUIRED',
    assertDataMatches(data, cols) {
      const d = data as { interestPaise: string; penalPaise: string; loanId: string };
      sameAmount({ amountPaise: (BigInt(d.interestPaise) + BigInt(d.penalPaise)).toString() }, cols, 'waiver');
      sameLoan(d.loanId, cols);
    },
    returnedHref: requestHref, resubmit: 'GENERIC', payoutPurpose: null, owner: 's6-f', completion: { by: 'SERVICE', permission: 'payments.post' },
  },
  // Stage 7 · A: about an IPM member (subject), not a customer. The amount is the member's total limit (the chain reads
  // ipm.approvals); the Banker applies it once approved (applyIpmMemberChange).
  IPM_MEMBER_CHANGE: {
    type: 'IPM_MEMBER_CHANGE', dataSchema: ipmMemberChangeDataSchema, raisePermission: 'ipm.manage', appraisal: 'NONE', loan: 'NONE', amount: 'REQUIRED',
    assertDataMatches(data, cols) { sameAmount({ amountPaise: (data as { limits: { outstandingCapPaise: string } }).limits.outstandingCapPaise }, cols, 'member\'s total limit'); },
    returnedHref: requestHref, resubmit: 'GENERIC', payoutPurpose: null, owner: 's7-a', completion: { by: 'SERVICE', permission: 'ipm.manage' },
  },
  // Stage 7 · B: about a pledge (subject). The amount is the pledge amount (PLEDGE) or the money borrowed (PLEDGE_RELEASE);
  // the chains read pledging.approvalLimits; the Banker carries it out once approved (applyPledgeApproval / applyPledgeRelease).
  PLEDGE: {
    type: 'PLEDGE', dataSchema: pledgeRequestDataSchema, raisePermission: 'pledges.manage', appraisal: 'NONE', loan: 'NONE', amount: 'REQUIRED',
    assertDataMatches(data, cols) { sameAmount({ amountPaise: (data as { amountPaise: string }).amountPaise }, cols, 'pledge amount'); },
    returnedHref: requestHref, resubmit: 'GENERIC', payoutPurpose: null, owner: 's7-b', completion: { by: 'SERVICE', permission: 'pledges.manage' },
  },
  // Stage 7 · B2c: the amount changed at a renewal (the new amount, pledge limits); part of the gold released (the money
  // repaid, release limits). The Banker carries them out (a renewal carrying the change / applyPledgePartRelease).
  PLEDGE_AMOUNT_CHANGE: {
    type: 'PLEDGE_AMOUNT_CHANGE', dataSchema: pledgeAmountChangeDataSchema, raisePermission: 'pledges.manage', appraisal: 'NONE', loan: 'NONE', amount: 'REQUIRED',
    assertDataMatches(data, cols) { sameAmount({ amountPaise: (data as { newPrincipalPaise: string }).newPrincipalPaise }, cols, 'new amount'); },
    returnedHref: requestHref, resubmit: 'GENERIC', payoutPurpose: null, owner: 's7-b', completion: { by: 'SERVICE', permission: 'pledges.manage' },
  },
  PLEDGE_PART_RELEASE: {
    type: 'PLEDGE_PART_RELEASE', dataSchema: pledgePartReleaseDataSchema, raisePermission: 'pledges.manage', appraisal: 'NONE', loan: 'NONE', amount: 'REQUIRED',
    assertDataMatches(data, cols) { sameAmount({ amountPaise: (data as { principalPaise: string }).principalPaise }, cols, 'money repaid'); },
    returnedHref: requestHref, resubmit: 'GENERIC', payoutPurpose: null, owner: 's7-b', completion: { by: 'SERVICE', permission: 'pledges.manage' },
  },
  // Stage 7 · D: accepting an investment needs an MD (investments.approvalLimits, or a rate off the card); the amount is
  // the investment. Accounts then confirms the money (confirmInvestment refuses until it is approved).
  INVESTMENT_IN: {
    type: 'INVESTMENT_IN', dataSchema: investmentInRequestDataSchema, raisePermission: 'investments.record', appraisal: 'NONE', loan: 'NONE', amount: 'REQUIRED',
    assertDataMatches(data, cols) { sameAmount({ amountPaise: (data as { amountPaise: string }).amountPaise }, cols, 'investment amount'); },
    returnedHref: requestHref, resubmit: 'GENERIC', payoutPurpose: null, owner: 's7-d', completion: { by: 'SERVICE', permission: 'investments.confirm' },
  },
  // Stage 7 · D2: an investor payout run an MD approves (investments.payoutApproval); the amount is the run's net. Accounts
  // then pays it (recordInvestorPayment settles the run as approved).
  INVESTOR_PAYOUT_RUN: {
    type: 'INVESTOR_PAYOUT_RUN', dataSchema: investorPayoutRunRequestDataSchema, raisePermission: 'investments.payout.prepare', appraisal: 'NONE', loan: 'NONE', amount: 'REQUIRED',
    assertDataMatches(data, cols) { sameAmount({ amountPaise: (data as { netPaise: string }).netPaise }, cols, 'net payout'); },
    returnedHref: requestHref, resubmit: 'GENERIC', payoutPurpose: null, owner: 's7-d', completion: { by: 'SERVICE', permission: 'investments.payout.pay' },
  },
  PLEDGE_RELEASE: {
    type: 'PLEDGE_RELEASE', dataSchema: pledgeReleaseDataSchema, raisePermission: 'pledges.manage', appraisal: 'NONE', loan: 'NONE', amount: 'REQUIRED',
    assertDataMatches(data, cols) { sameAmount({ amountPaise: (data as { principalPaise: string }).principalPaise }, cols, 'money borrowed'); },
    returnedHref: requestHref, resubmit: 'GENERIC', payoutPurpose: null, owner: 's7-b', completion: { by: 'SERVICE', permission: 'pledges.manage' },
  },
};

/** The registry entry of a request type (ValidationError for a type the registry does not know). */
/**
 * Final review P-I2: where the raiser carries out an approved SERVICE-completed request (the My-actions link). The type's
 * own screen when it has one, else the request on the Approvals screen.
 */
export function completeHrefFor(type: string, r: { id: string; loanId: string | null; data: unknown }): string {
  const d = (r.data ?? {}) as { paymentId?: unknown };
  switch (type) {
    case 'LOAN_PART_RELEASE': return r.loanId ? `/loans/${r.loanId}/part-release` : requestHref(r.id);
    case 'LOAN_RENEWAL': return r.loanId ? `/loans/${r.loanId}/renew` : requestHref(r.id);
    case 'PAYMENT_REVERSAL': return typeof d.paymentId === 'string' ? `/payments/${d.paymentId}` : requestHref(r.id);
    case 'OPENING_CORRECTION': return r.loanId ? `/loans/${r.loanId}#payment` : requestHref(r.id);
    case 'CREDIT_ADJUSTMENT': return r.loanId ? `/loans/${r.loanId}` : requestHref(r.id);
    case 'IMPORTED_SCHEME_ASSIGN': return `/admin/imported-loans?request=${r.id}`;
    case 'PLEDGE': case 'PLEDGE_RELEASE': case 'PLEDGE_AMOUNT_CHANGE': case 'PLEDGE_PART_RELEASE': { const p = (r.data as { pledgeId?: unknown } | null)?.pledgeId; return typeof p === 'string' ? `/funding/pledges/${p}` : requestHref(r.id); }
    case 'INVESTOR_PAYOUT_RUN': { const m = (r.data as { runId?: unknown } | null)?.runId; return typeof m === 'string' ? `/investments/payout-runs/${m}` : requestHref(r.id); }
    case 'INVESTMENT_IN': { const m = (r.data as { investmentId?: unknown } | null)?.investmentId; return typeof m === 'string' ? `/investments/${m}` : requestHref(r.id); }
    case 'IPM_MEMBER_CHANGE': { const m = (r.data as { memberId?: unknown } | null)?.memberId; return typeof m === 'string' ? `/funding/ipm-members/${m}` : requestHref(r.id); }
    default: return requestHref(r.id);
  }
}

export function requestTypeEntry(type: string): RequestTypeEntry {
  if (!(REQUEST_TYPES as readonly string[]).includes(type)) throw new ValidationError('This type of request is not supported.');
  return REQUEST_TYPE_REGISTRY[type as RequestType];
}

/** requests.data per type, validated (ValidationError with field messages). */
export function parseRequestData(type: string, data: unknown): unknown {
  return parseInput(requestTypeEntry(type).dataSchema, data);
}

/** The appraisal / loan / amount rules of the type, and the data ↔ columns match. */
export function assertRequestShape(type: string, data: unknown, cols: RequestColumns): void {
  const e = requestTypeEntry(type);
  if (e.appraisal === 'REQUIRED' && !cols.appraisalId) fail('appraisalId', type === 'GOLD_LOAN' ? 'A gold loan request needs its appraisal.' : 'This request needs its appraisal.');
  if (e.appraisal === 'NONE' && cols.appraisalId) fail('appraisalId', 'This request does not use an appraisal.');
  if (e.loan === 'REQUIRED' && !cols.loanId) fail('loanId', 'This request needs its loan.');
  if (e.loan === 'NONE' && cols.loanId) fail('loanId', 'This request is not about an existing loan.');
  if (e.amount === 'REQUIRED' && cols.amountPaise === null) fail('amountPaise', 'This request needs an amount.');
  if (e.amount === 'NONE' && cols.amountPaise !== null) fail('amountPaise', 'This request has no amount.');
  e.assertDataMatches(data, cols);
}

/** Where the raiser picks a RETURNED request of `type` up again. */
export const returnedHrefFor = (type: string, requestId: string): string =>
  (REQUEST_TYPES as readonly string[]).includes(type) ? REQUEST_TYPE_REGISTRY[type as RequestType].returnedHref(requestId) : requestHref(requestId);
