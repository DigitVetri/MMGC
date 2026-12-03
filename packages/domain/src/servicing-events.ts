// Owner: 3b engine (contracts part 2). The servicing events of a gold loan and their payloads (pure types + zod schemas).
// The schema agent maps these onto loan_events (kind enum + payload jsonb) — see the mapping notes on each schema.
//
// Rules every servicing event follows (the engine re-checks them; a row that breaks one makes the loan UNREADABLE EVENTS):
// - Money columns are never negative: the kind says the direction. principal_paise / interest_paise of a row must equal
//   eventColumnsFor(kind, payload) — the payload is the full record, the columns repeat it for SQL totals.
// - A correction is a new event (REVERSAL, ADJUSTMENT_IN / ADJUSTMENT_OUT), never an edit.
// - Choices that change money at the time of the event (top-up tenure, closing rules on a renewal) are stored in the
//   event, so the loan re-derives the same figures years later even if the MD's settings change.
import { z } from 'zod';
import { LOAN_EVENT_KINDS, type LoanEventKind } from './loan-balance';
import type { SchemeConfigV2Input } from './scheme-v2';
import { paiseString, positivePaiseString } from './validators';

/**
 * Event kinds the servicing engine reads: the 3a kinds plus REVERSAL and FEE_CHARGE. Contracts part 1 appended the two
 * at the END of LOAN_EVENT_KINDS / the Postgres enum `loan_event_kind` (migration 0024; enums only grow), so this is an
 * alias of the stored kinds.
 */
export const ENGINE_EVENT_KINDS = LOAN_EVENT_KINDS;
export type EngineEventKind = LoanEventKind;
export const NEW_3B_EVENT_KINDS = ['REVERSAL', 'FEE_CHARGE'] as const satisfies readonly EngineEventKind[];

/** The kinds a gold loan's servicing produces (3b). */
export const SERVICING_EVENT_KINDS = [
  'PAYMENT', 'TOP_UP', 'PART_RELEASE', 'RENEWAL', 'CLOSURE', 'REVERSAL', 'ADJUSTMENT_IN', 'ADJUSTMENT_OUT', 'FEE_CHARGE',
  // Stage 6 · F: an approved waiver of interest / penal, written with the payment that pays the rest (DV 6.200).
  'WAIVER',
] as const satisfies readonly EngineEventKind[];
export type ServicingEventKind = (typeof SERVICING_EVENT_KINDS)[number];

/** A REVERSAL may not reverse these (DB trigger repeats it): the start of a loan, or another reversal. */
export const NOT_REVERSIBLE_KINDS = ['REVERSAL', 'DISBURSAL', 'OPENING_BALANCE'] as const satisfies readonly EngineEventKind[];

/** Kinds the gold servicing engine refuses: FEE_CHARGE is for EMI loans only; the rest are not part of 3b (Stage 6 reads WAIVER). */
export const GOLD_ENGINE_REFUSED_KINDS = ['FEE_CHARGE', 'INTEREST_CHARGE', 'PENAL_CHARGE'] as const satisfies readonly EngineEventKind[];

// ---------- the money split (one shape for payments and credit adjustments) ----------

/** Buckets a receipt is split into (scheme allocationOrder: interest, penal, principal; MMGC 1.1). */
export const splitSchema = z.object({
  interestPaise: paiseString,
  penalPaise: paiseString,
  principalPaise: paiseString,
}).strict();
export type SplitPayload = z.infer<typeof splitSchema>;

// ---------- PAYMENT ----------

export const PAYMENT_MODES = ['CASH', 'UPI', 'BANK'] as const;
export type PaymentMode = (typeof PAYMENT_MODES)[number];

/**
 * What happens to money paid beyond every due (MMGC 1.2: the customer chooses each time; the counter asks): NONE when
 * there is no excess; CUSTOMER_CREDIT = held on the customer (concern-wise), used later by an approved adjustment;
 * REFUND = paid back by a two-person REFUND payout.
 */
export const EXCESS_HANDLING = ['NONE', 'CUSTOMER_CREDIT', 'REFUND'] as const;
export type ExcessHandling = (typeof EXCESS_HANDLING)[number];
export const EXCESS_CHOICES = ['CUSTOMER_CREDIT', 'REFUND'] as const satisfies readonly ExcessHandling[];
export type ExcessChoice = (typeof EXCESS_CHOICES)[number];

const sum = (...xs: string[]) => xs.reduce((t, x) => t + BigInt(x), 0n);

/**
 * loan_events.payload for PAYMENT (a counter receipt, `payments` row `paymentId`). Columns: principal_paise =
 * split.principalPaise, interest_paise = split.interestPaise (penal stays in the payload). The excess is not part of
 * the loan: it goes to the customer's credit or to a refund, per excessHandling.
 */
export const paymentPayloadSchema = z.object({
  paymentId: z.uuid(),
  mode: z.enum(PAYMENT_MODES),
  amountPaise: positivePaiseString,
  split: splitSchema,
  excessPaise: paiseString,
  excessHandling: z.enum(EXCESS_HANDLING),
}).strict().superRefine((p, ctx) => {
  if (sum(p.split.interestPaise, p.split.penalPaise, p.split.principalPaise, p.excessPaise) !== BigInt(p.amountPaise)) {
    ctx.addIssue({ code: 'custom', path: ['split'], message: 'The split and the excess must add up to the amount paid' });
  }
  if ((p.excessPaise === '0') !== (p.excessHandling === 'NONE')) {
    ctx.addIssue({ code: 'custom', path: ['excessHandling'], message: 'Say what happens to the extra money (credit or refund) when there is some, and only then' });
  }
});
export type PaymentPayload = z.infer<typeof paymentPayloadSchema>;

// ---------- TOP_UP ----------

/** TBC (open question B-2): does a top-up keep the loan's maturity or restart the tenure from the top-up date? */
export const TOP_UP_TENURE_RULES = ['KEEP_MATURITY', 'RESTART_FROM_TOPUP'] as const;
export type TopUpTenureRule = (typeof TOP_UP_TENURE_RULES)[number];
/** TBC (B-2): on closing, is the top-up amount itself charged at least the scheme's minimum days from its date? */
export const TOP_UP_MINIMUM_DAYS_RULES = ['APPLY', 'NOT_APPLY'] as const;
export type TopUpMinimumDaysRule = (typeof TOP_UP_MINIMUM_DAYS_RULES)[number];

/**
 * Setting `servicing.topUp` (required, no default — TBC with MMGC). The service copies it into each TOP_UP payload.
 */
export const topUpRulesSchema = z.object({
  tenure: z.enum(TOP_UP_TENURE_RULES, 'Choose whether a top-up keeps the maturity date or restarts the tenure'),
  minimumDaysOnTopUp: z.enum(TOP_UP_MINIMUM_DAYS_RULES, 'Choose whether the minimum days apply to a top-up amount'),
}).strict();
export type TopUpRules = z.infer<typeof topUpRulesSchema>;

/**
 * loan_events.payload for TOP_UP. MMGC 1.3: the top-up pays out net of the interest due — the interest and penal due on
 * the top-up date are settled from the new amount (`settled`), then the principal grows by `amountPaise` from that date.
 * Columns: principal_paise = amountPaise, interest_paise = settled.interestPaise.
 */
export const topUpPayloadSchema = z.object({
  requestId: z.uuid(),
  amountPaise: positivePaiseString,
  settled: z.object({ interestPaise: paiseString, penalPaise: paiseString }).strict(),
  netPayoutPaise: positivePaiseString,
  /** The approved gold_rates rows the eligibility used (one per purity). */
  goldRateIds: z.array(z.uuid()).min(1),
  rules: topUpRulesSchema,
}).strict().superRefine((p, ctx) => {
  if (BigInt(p.amountPaise) - BigInt(p.settled.interestPaise) - BigInt(p.settled.penalPaise) !== BigInt(p.netPayoutPaise)) {
    ctx.addIssue({ code: 'custom', path: ['netPayoutPaise'], message: 'The payout must be the top-up less the interest and penal settled from it' });
  }
});
export type TopUpPayload = z.infer<typeof topUpPayloadSchema>;

// ---------- PART_RELEASE ----------

/**
 * The part-release rule (provisional answer 1.4 — built in, not a setting): the customer pays enough that the principal left is within
 * 3a's eligible amount for the jewels kept (their value at today's approved rate × the scheme's maximum LTV, the per-gram
 * amount and the scheme maximum). The payment itself is a PAYMENT (allocated interest → penal → principal).
 */
export const PART_RELEASE_RULE = 'REMAINING_WITHIN_SCHEME_ELIGIBILITY' as const;

/** loan_events.payload for PART_RELEASE (no money of its own; columns 0 / 0). */
export const partReleasePayloadSchema = z.object({
  requestId: z.uuid(),
  releasedJewelIds: z.array(z.uuid()).min(1),
  keptJewelIds: z.array(z.uuid()).min(1),
  goldLotChangeId: z.uuid().nullable(),
  rule: z.literal(PART_RELEASE_RULE),
  /** The requirement as quoted (partReleaseRequirement) — for the record; the engine never re-reads it. */
  principalReductionPaise: paiseString,
  keptEligiblePaise: paiseString,
  goldRateIds: z.array(z.uuid()).min(1),
  /** Final review I-6: the payment made for this release (null: none was needed). Absent on events written before. */
  paymentId: z.uuid().nullable().optional(),
}).strict().superRefine((p, ctx) => {
  const kept = new Set(p.keptJewelIds);
  if (p.releasedJewelIds.some((j) => kept.has(j)) || new Set(p.releasedJewelIds).size !== p.releasedJewelIds.length) {
    ctx.addIssue({ code: 'custom', path: ['releasedJewelIds'], message: 'A jewel is either released or kept, once' });
  }
});
export type PartReleasePayload = z.infer<typeof partReleasePayloadSchema>;

// ---------- RENEWAL ----------

/**
 * A renewal (MMGC 1.5, 1.6) closes the old loan and starts a new loan (new number, `renewed_from_loan_id`) on the same
 * gold. Unpaid interest and penal are paid first (a PAYMENT) — never capitalised. Then:
 * OUT on the old loan: the principal carried leaves it (columns: principal_paise = principalPaise);
 * IN on the new loan: its first event, like a disbursal of the carried principal (columns: principal_paise = principalPaise).
 */
export const RENEWAL_DIRECTIONS = ['OUT', 'IN'] as const;
export type RenewalDirection = (typeof RENEWAL_DIRECTIONS)[number];
/**
 * TBC with MMGC (money review M-3). Under BOTH_DAYS_CHARGED the old loan charges the renewal day (its last day is charged)
 * and a new loan charges its first day, so the renewal day is charged twice unless the new loan starts the next day.
 * Setting `servicing.renewal.renewalDayInterest` (required, no default), recorded in the LOAN_RENEWAL request data and
 * copied into the RENEWAL IN event so the new loan re-derives
 * the same figures later.
 * - OLD_LOAN_ONLY: the renewal day is charged once, on the old loan; under BOTH_DAYS_CHARGED the new loan's interest starts
 *   the next day (as an imported loan's, MMGC 5.1). Under LOAN_DAY_CHARGED_ASOF_NOT the old loan does not charge it, so the
 *   new loan starts on the renewal day either way.
 * - BOTH_LOANS: the new loan starts on the renewal day like any loan (as built on 1 Dec).
 */
export const RENEWAL_DAY_INTEREST = ['OLD_LOAN_ONLY', 'BOTH_LOANS'] as const;
export type RenewalDayInterest = (typeof RENEWAL_DAY_INTEREST)[number];

export const renewalPayloadSchema = z.object({
  direction: z.enum(RENEWAL_DIRECTIONS),
  requestId: z.uuid(),
  /** The other loan: the new loan on OUT, the old loan on IN. */
  otherLoanId: z.uuid(),
  principalPaise: positivePaiseString,
  /** IN only (null on OUT): setting servicing.renewal.renewalDayInterest at the time (M-3, TBC). */
  renewalDayInterest: z.enum(RENEWAL_DAY_INTEREST).nullable(),
  /**
   * M2 I-18 (IN only): whether the OLD loan's scheme charged the renewal day (its day count: BOTH_DAYS_CHARGED), recorded at
   * the renewal — a renewal may change the scheme, so the new loan's own day count cannot tell. With OLD_LOAN_ONLY the
   * new loan's interest starts the next day exactly when the old loan charged the renewal day. Written on every renewal
   * since the fix; absent only on events written before it (then the new loan's day count stands in, as before).
   */
  oldLoanChargedRenewalDay: z.boolean().optional(),
}).strict().superRefine((p, ctx) => {
  if ((p.direction === 'IN') !== (p.renewalDayInterest !== null)) {
    ctx.addIssue({ code: 'custom', path: ['renewalDayInterest'], message: 'A renewed loan (IN) says whether the renewal day is charged on it too, and only it' });
  }
  if (p.direction === 'OUT' && p.oldLoanChargedRenewalDay !== undefined) {
    ctx.addIssue({ code: 'custom', path: ['oldLoanChargedRenewalDay'], message: 'Only a renewed loan (IN) records whether the old loan charged the renewal day' });
  }
});
export type RenewalPayload = z.infer<typeof renewalPayloadSchema>;

/** TBC: does the old loan's settlement on a renewal follow the closing rules (minimum days, closing-only part months)? */
export const CLOSING_RULES = ['APPLY', 'NOT_APPLY'] as const;
export type ClosingRulesChoice = (typeof CLOSING_RULES)[number];

/**
 * Which schemes a renewal may use (TBC — open question B-6): setting `servicing.renewal.scheme`, required, no default.
 * The renewal rules are separate settings (AM-2): `servicing.renewal.scheme`, `servicing.renewal.oldLoanClosingRules`,
 * `servicing.renewal.renewalDayInterest`. Numbering is not a rule to choose: provisional answer 1.6, always a new sub-head.
 * (The engine's former `renewalRulesSchema` / `RENEWAL_NUMBERING` were never a setting and are removed — 2 Dec review m3.)
 */
export const RENEWAL_SCHEME_CHOICES = ['ANY_ACTIVE', 'SAME_SCHEME_LATEST_VERSION'] as const;

// ---------- CLOSURE ----------

// Stage 6 · E2: RECOVERY_SALE — the gold sold in recovery settled the loan (no request; the recovery case names the sale).
export const CLOSURE_REASONS = ['CLOSURE', 'RENEWAL', 'PURCHASE', 'RECOVERY_SALE'] as const;
export type ClosureReason = (typeof CLOSURE_REASONS)[number];

/**
 * loan_events.payload for CLOSURE (columns 0 / 0): accrual ends on its date. A closure by payment or a purchase follows
 * the closing rules (minimum days, closing-only part months: closingRules APPLY); a renewal per the renewal setting.
 */
export const closurePayloadSchema = z.object({
  reason: z.enum(CLOSURE_REASONS),
  closingRules: z.enum(CLOSING_RULES),
  /** Final review I-6: exactly what settled the loan (the slip reads these). Absent on events written before. */
  paymentIds: z.array(z.uuid()).optional(),
  adjustmentEventIds: z.array(z.uuid()).optional(),
}).strict().superRefine((p, ctx) => {
  if (p.reason !== 'RENEWAL' && p.closingRules !== 'APPLY') {
    ctx.addIssue({ code: 'custom', path: ['closingRules'], message: 'A closure or a purchase always follows the closing rules' });
  }
});
export type ClosurePayload = z.infer<typeof closurePayloadSchema>;

// ---------- REVERSAL ----------

/**
 * loan_events.payload for REVERSAL (columns 0 / 0). The reversed event is left out of the derivation entirely — the
 * balance is re-derived as if it never happened, never patched. One reversal per event (DB: partial unique on
 * payload->>'reversesEventId'); never a REVERSAL, DISBURSAL or OPENING_BALANCE (nor the IN side of a renewal).
 */
export const reversalPayloadSchema = z.object({
  reversesEventId: z.uuid(),
  requestId: z.uuid(),
  reason: z.string().trim().min(3).max(500),
}).strict();
export type ReversalPayload = z.infer<typeof reversalPayloadSchema>;

// ---------- rules the money review (2 Dec) found neither the PDF nor the answers state ----------

/**
 * TBC with MMGC (money review I-3). How the interest on a corrected opening principal, for the days from the import to the
 * correction, is charged. The engine always computes it (PDF §10.2: interest is calculated by the system, never by hand);
 * what MMGC must decide is when it falls due. Setting `servicing.openingCorrection` (contracts branch; required, no
 * default), copied into every OPENING_CORRECTION adjustment so the loan re-derives the same figures later.
 * - CATCH_UP_DUE_ON_CORRECTION_DATE: the engine charges the corrected amount from the day interest started (the day after
 *   the import, MMGC 5.1) to the correction as one catch-up, due on the correction date with no penal on it (like the
 *   sheet's own pending interest, 5.3). Dues already past keep their amounts, status and penal. A correction down is a
 *   credit of that interest on the correction date.
 * - REDERIVED_FROM_IMPORT: the opening balance is re-derived as if the sheet had been right: the corrected principal
 *   counts from the import, past dues grow or shrink, and a due that becomes short counts as unpaid from its own date
 *   (penal and repayment history follow).
 */
export const OPENING_CORRECTION_INTEREST_RULES = ['CATCH_UP_DUE_ON_CORRECTION_DATE', 'REDERIVED_FROM_IMPORT'] as const;
export type OpeningCorrectionInterestRule = (typeof OPENING_CORRECTION_INTEREST_RULES)[number];

/**
 * Money review I-2 (TBC with MMGC): how a part month counted as one month is priced after days charged by days. Since
 * 2 Dec it is the scheme field `partMonthAfterByDays` (scheme-v2.ts: required, no default, when the scheme counts a part
 * month as ONE_MONTH_AT_MONTHLY_RATE on ANY_SETTLEMENT); re-exported here for the engine's imports.
 */
export { PART_MONTH_AFTER_BY_DAYS_RULES, type PartMonthAfterByDaysRule } from './scheme-v2';

// ---------- WAIVER (Stage 6 · F) ----------

/**
 * WAIVER lowers the interest / penal a gold loan owes, without counter money, on the payment's date: the approved WAIVER
 * request, and the payment it went with (DV 6.200: posted together; DV 6.202: reversed with it). Never principal.
 * Columns: principal_paise = 0, interest_paise = interestPaise (penal is in the payload, as for a payment).
 */
export const waiverPayloadSchema = z.object({
  requestId: z.uuid(),
  paymentId: z.uuid(),
  interestPaise: paiseString,
  penalPaise: paiseString,
}).strict().refine((p) => BigInt(p.interestPaise) + BigInt(p.penalPaise) > 0n, 'A waiver must be for more than zero.');
export type WaiverPayload = z.infer<typeof waiverPayloadSchema>;

// ---------- ADJUSTMENT_IN / ADJUSTMENT_OUT ----------

/**
 * ADJUSTMENT_IN lowers what the loan owes without counter money: CUSTOMER_CREDIT = the customer's credit applied by an
 * approved adjustment (spec §2.1); OPENING_CORRECTION = an imported opening balance that was too high (3a money I-2) —
 * the principal part per `correctionInterest` (I-3, as ADJUSTMENT_OUT); the interest part corrects the sheet's pending
 * interest, credited on the correction date; PURCHASE_SETTLEMENT = MMGC buys the pledged gold and nets the loan out of
 * the price (PDF §7.5 — contracts review C1; `requestId` is the GOLD_PURCHASE request, `purchaseId` the gold_purchases
 * row; written with the CLOSURE reason PURCHASE in the same transaction).
 * Columns: principal_paise = split.principalPaise, interest_paise = split.interestPaise.
 */
// Stage 6 · E2: RECOVERY_SALE = the proceeds of the gold sold in recovery (`recoverySaleId`; `requestId` = the sale's id).
export const ADJUSTMENT_IN_REASONS = ['CUSTOMER_CREDIT', 'OPENING_CORRECTION', 'PURCHASE_SETTLEMENT', 'RECOVERY_SALE'] as const;
export const adjustmentInPayloadSchema = z.object({
  reason: z.enum(ADJUSTMENT_IN_REASONS),
  requestId: z.uuid(),
  /** The customer_credit_entries row used (CUSTOMER_CREDIT only). */
  creditEntryId: z.uuid().nullable(),
  /** The gold_purchases row that settles the loan (PURCHASE_SETTLEMENT only). */
  purchaseId: z.uuid().optional(),
  /** The recovery_sales row (RECOVERY_SALE only). */
  recoverySaleId: z.uuid().optional(),
  split: splitSchema,
  /**
   * M2 I-11: an EMI loan's charges (late / bounce) the customer's credit settles — CUSTOMER_CREDIT on a non-gold loan only
   * (absent on gold loans: the gold engine has no fee bucket). Not a column (charges are not principal or interest).
   */
  feesPaise: paiseString.optional(),
  /** OPENING_CORRECTION only (null otherwise): setting servicing.openingCorrection at the time (I-3, TBC). */
  correctionInterest: z.enum(OPENING_CORRECTION_INTEREST_RULES).nullable(),
}).strict().superRefine((p, ctx) => {
  if (p.feesPaise !== undefined && p.reason !== 'CUSTOMER_CREDIT') {
    ctx.addIssue({ code: 'custom', path: ['feesPaise'], message: 'Only a credit adjustment (of an EMI loan) settles charges' });
  }
  if ((p.reason === 'CUSTOMER_CREDIT') !== (p.creditEntryId !== null)) {
    ctx.addIssue({ code: 'custom', path: ['creditEntryId'], message: 'A credit adjustment names the credit entry it uses, and only it' });
  }
  if ((p.reason === 'PURCHASE_SETTLEMENT') !== (p.purchaseId !== undefined)) {
    ctx.addIssue({ code: 'custom', path: ['purchaseId'], message: 'A purchase settlement names the gold purchase that settles the loan, and only it' });
  }
  if ((p.reason === 'RECOVERY_SALE') !== (p.recoverySaleId !== undefined)) {
    ctx.addIssue({ code: 'custom', path: ['recoverySaleId'], message: 'A recovery-sale settlement names the sale, and only it' });
  }
  if ((p.reason === 'OPENING_CORRECTION') !== (p.correctionInterest !== null)) {
    ctx.addIssue({ code: 'custom', path: ['correctionInterest'], message: 'An opening-balance correction says how interest on the corrected amount is charged, and only it' });
  }
  if (sum(p.split.interestPaise, p.split.penalPaise, p.split.principalPaise, p.feesPaise ?? '0') === 0n) {
    ctx.addIssue({ code: 'custom', path: ['split'], message: 'An adjustment must move some money' });
  }
});
export type AdjustmentInPayload = z.infer<typeof adjustmentInPayloadSchema>;

/**
 * ADJUSTMENT_OUT raises what the loan owes: an imported opening balance that was too low (3a money I-2). The principal
 * part is corrected per `correctionInterest` (I-3: the engine computes the interest on it since the import — a catch-up
 * due on the correction date, or re-derived from the import). `interestPaise` corrects only the sheet's own pending
 * interest: added as charged on the correction date (due at once; no penal on it, like the sheet's pending interest,
 * MMGC 5.3). Columns: principal_paise = principalPaise, interest_paise = interestPaise.
 */
export const ADJUSTMENT_OUT_REASONS = ['OPENING_CORRECTION'] as const;
export const adjustmentOutPayloadSchema = z.object({
  reason: z.enum(ADJUSTMENT_OUT_REASONS),
  requestId: z.uuid(),
  principalPaise: paiseString,
  interestPaise: paiseString,
  /** Setting servicing.openingCorrection at the time (I-3, TBC): required, no default. */
  correctionInterest: z.enum(OPENING_CORRECTION_INTEREST_RULES, 'Choose how interest on the corrected amount since the import is charged'),
}).strict().refine((p) => p.principalPaise !== '0' || p.interestPaise !== '0', { message: 'An adjustment must move some money', path: ['principalPaise'] });
export type AdjustmentOutPayload = z.infer<typeof adjustmentOutPayloadSchema>;

// ---------- FEE_CHARGE (EMI loans only) ----------

export const FEE_KINDS = ['LATE', 'BOUNCE', 'FORECLOSURE'] as const;
/** loan_events.payload for FEE_CHARGE — EMI loans only; the gold engine refuses it. Columns 0 / 0. */
export const feeChargePayloadSchema = z.object({
  feeKind: z.enum(FEE_KINDS),
  amountPaise: positivePaiseString,
  instalmentNo: z.number().int().min(1).nullable(),
}).strict();
export type FeeChargePayload = z.infer<typeof feeChargePayloadSchema>;

// ---------- one mapping, payload → columns ----------

/** The payload schema of each servicing kind (null: no payload rules of its own). */
export const SERVICING_PAYLOAD_SCHEMAS = {
  PAYMENT: paymentPayloadSchema,
  TOP_UP: topUpPayloadSchema,
  PART_RELEASE: partReleasePayloadSchema,
  RENEWAL: renewalPayloadSchema,
  CLOSURE: closurePayloadSchema,
  REVERSAL: reversalPayloadSchema,
  ADJUSTMENT_IN: adjustmentInPayloadSchema,
  ADJUSTMENT_OUT: adjustmentOutPayloadSchema,
  FEE_CHARGE: feeChargePayloadSchema,
  WAIVER: waiverPayloadSchema,
} as const satisfies Record<ServicingEventKind, z.ZodType>;

export interface EventColumns {
  principalPaise: bigint;
  interestPaise: bigint;
}

/**
 * The loan_events money columns for a servicing event, from its (parsed) payload — writers use it, the engine checks it.
 * Throws ZodError when the payload does not parse.
 */
export function eventColumnsFor(kind: ServicingEventKind, payload: unknown): EventColumns {
  const zero = { principalPaise: 0n, interestPaise: 0n };
  switch (kind) {
    case 'PAYMENT': {
      const p = paymentPayloadSchema.parse(payload);
      return { principalPaise: BigInt(p.split.principalPaise), interestPaise: BigInt(p.split.interestPaise) };
    }
    case 'ADJUSTMENT_IN': {
      const p = adjustmentInPayloadSchema.parse(payload);
      return { principalPaise: BigInt(p.split.principalPaise), interestPaise: BigInt(p.split.interestPaise) };
    }
    case 'ADJUSTMENT_OUT': {
      const p = adjustmentOutPayloadSchema.parse(payload);
      return { principalPaise: BigInt(p.principalPaise), interestPaise: BigInt(p.interestPaise) };
    }
    case 'TOP_UP': {
      const p = topUpPayloadSchema.parse(payload);
      return { principalPaise: BigInt(p.amountPaise), interestPaise: BigInt(p.settled.interestPaise) };
    }
    case 'RENEWAL': {
      const p = renewalPayloadSchema.parse(payload);
      return { principalPaise: BigInt(p.principalPaise), interestPaise: 0n };
    }
    case 'PART_RELEASE':
      partReleasePayloadSchema.parse(payload);
      return zero;
    case 'CLOSURE':
      closurePayloadSchema.parse(payload);
      return zero;
    case 'REVERSAL':
      reversalPayloadSchema.parse(payload);
      return zero;
    case 'FEE_CHARGE':
      feeChargePayloadSchema.parse(payload);
      return zero;
    case 'WAIVER': {
      const p = waiverPayloadSchema.parse(payload);
      return { principalPaise: 0n, interestPaise: BigInt(p.interestPaise) };
    }
  }
}

/** Every engine kind is stored (contracts part 1 added REVERSAL and FEE_CHARGE to the enum); kept for the engine's callers. */
export const isStoredEventKind = (k: EngineEventKind): k is LoanEventKind => (LOAN_EVENT_KINDS as readonly string[]).includes(k);

// ---------- The provisional standard scheme choices (answers 3.1–3.6, 1.1; waiting for MMGC) ----------

/**
 * The provisional standard interest choices (the product owner's answers 3.1–3.6 and 1.1 of 1 Dec 2026, waiting for
 * MMGC's confirmation). The scheme editor offers them
 * as a one-click "Use the provisional standard" preset — never preselected silently — and seeds / E2E use them. Rate, rounding mode,
 * grace / minimum days, penal rate / basis / start and tenure stay the MD's per scheme.
 * Not here (needs a scheme field the schema agent adds): 3.9, a higher overdue rate after the tenure ends (TBC).
 */
export const MMGC_STANDARD_SCHEME_CHOICES = {
  /** 3.1: penal runs from the end of the grace days. */
  penalFrom: 'GRACE_END',
  /** 3.2: one month = a calendar month from the loan date (3.3: a 29th–31st loan uses the shorter month's last day). */
  monthCounting: 'CALENDAR_FROM_LOAN_DATE',
  /** 3.4: interest falls due on the loan day each month. */
  interestDueCycle: { kind: 'MONTHLY_ON_LOAN_DAY' },
  /** 3.5: rounding once, on the total. */
  roundingApplies: 'PER_STATEMENT',
  /** 3.6: an exact half rounds to even (for PAISA / RUPEE rounding; RUPEE_UP has no halves). */
  roundingTieBreak: 'HALF_EVEN',
  /** 1.1: interest → penal → principal. */
  allocationOrder: ['INTEREST', 'PENAL', 'PRINCIPAL'],
} as const satisfies Partial<SchemeConfigV2Input>;
