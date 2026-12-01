// Stage 3b contract types of @mmgc/lending (contracts part 1). Track services return these shapes; the engine's domain
// figures (servicingDues, settlementQuote, paymentPlan …, contracts part 2) are mapped onto them. Money bigint paise;
// dates YYYY-MM-DD (IST).
import type {
  ClosureReason, EmiCalcMethod, ExcessDisposition, LoanType, PartReleaseRule, PaymentMode, PayoutPurpose, PurchaseDeductionLine, PurchaseSource,
  PurchaseStatus, VehicleStatus,
} from '@mmgc/domain';
import type { payouts, requests } from '@mmgc/db';
import type { BookedLoan } from './types-3a';

export type RequestRecord = typeof requests.$inferSelect;
export type PayoutRecord = typeof payouts.$inferSelect;

// ---------------------------------------------------------------- dues (one counter screen for every loan type)

/** A bucket a payment can go to: gold INTEREST / PENAL / PRINCIPAL; EMI FEES / INTEREST / PRINCIPAL. */
export type DuesBucket = 'INTEREST' | 'PENAL' | 'PRINCIPAL' | 'FEES';

/**
 * What a loan owes as of a date, from the dues provider of its type (gold → the servicing engine, part 2; non-gold →
 * E's EMI dues). `due` is what is due now; `outstanding` is everything needed to close (principal included).
 */
export interface LoanDues {
  loanId: string;
  loanType: LoanType;
  asOf: string;
  due: { bucket: DuesBucket; paise: bigint }[];
  totalDuePaise: bigint;
  outstanding: { bucket: DuesBucket; paise: bigint }[];
  totalOutstandingPaise: bigint;
  /** The scheme's allocation order (gold: allocationOrder; EMI: config.allocationOrder). */
  allocationOrder: DuesBucket[];
  /** Plain-English lines ("explain every number"). */
  explain: string[];
}

/** How an amount would be split (the engine's paymentPlan / E's allocateEmiPayment), shown before confirming. */
export interface PaymentSplitPlan {
  lines: { bucket: DuesBucket; paise: bigint }[];
  excessPaise: bigint;
  explain: string[];
}

// ---------------------------------------------------------------- A: payments, credit, reversal, imported schemes

export interface PaymentQuote {
  loanId: string;
  subHead: string;
  businessDate: string;
  dues: LoanDues;
  plan: PaymentSplitPlan;
  /** payments.overpayment (null while unset: the payment is refused with the setting's message). */
  overpayment: 'REFUSE_EXCESS' | 'HOLD_AS_CUSTOMER_CREDIT' | 'CUSTOMER_CHOOSES_CREDIT_OR_REFUND' | null;
  /** Cash at or above this is refused (cash.limits.receiptBlockAtPaise). */
  cashBlockAtPaise: bigint;
  /** The customer's credit in this loan's concern (shown; used only by an approved adjustment). */
  creditPaise: bigint;
}

/** postPayment / postPaymentInTx input (validated inside). */
export interface PostPaymentInput {
  loanId: string;
  amountPaise: string;
  mode: PaymentMode;
  reference: string | null;
  proofDocumentId: string | null;
  /** Today (IST) unless an approved PAYMENT_BACKDATE request is given. */
  businessDate?: string;
  backdateRequestId?: string | null;
  /** Answer 1.2: asked every time there is an excess (CUSTOMER_CHOOSES_CREDIT_OR_REFUND). */
  excessDisposition?: ExcessDisposition | null;
  /** The split the person confirmed (refused when the dues moved since the quote). */
  expectedSplit: { interestPaise: string; penalPaise: string; principalPaise: string; feesPaise: string; excessPaise: string };
}

export interface PostedPayment {
  paymentId: string;
  receiptNo: string;
  loanEventId: string;
  ledgerTransactionId: string;
  recognitionTransactionIds: string[];
  /** The excess held as credit (0n when none). */
  creditPaise: bigint;
  /** The CREDIT_REFUND request raised when the customer chose a refund (answer 1.2), else null. */
  refundRequestId: string | null;
  /** The receipt's outbox row (document_jobs). */
  documentJobId: string;
}

export interface CustomerCreditBalance {
  concernId: string;
  concernCode: string;
  balancePaise: bigint;
}

export interface ReceiptRow {
  paymentId: string;
  receiptNo: string;
  loanId: string;
  subHead: string;
  customerCid: string;
  customerName: string;
  businessDate: string;
  mode: PaymentMode;
  amountPaise: bigint;
  receivedByName: string;
  reversed: boolean;
}

// ---------------------------------------------------------------- payouts (dispatcher)

/** What a purpose's payout pays (preparePayout uses it; the type's track computes it). */
export interface PayoutTerms {
  amountPaise: bigint;
  /** The loan paid on (TOPUP from the start; LOAN_DISBURSAL null until booked). */
  loanId: string | null;
  /** For the funding check (Stage 7). */
  concernId: string | null;
}

export interface PayoutCompletionInput {
  payout: PayoutRecord;
  request: RequestRecord;
  businessDate: string;
  /** D-4 counter photos of the whole lot (GOLD_LOAN only; checked against the payout). */
  referencePhotoKeys: readonly string[];
}

/** What a checked payout completed (checkPayout's result). Every variant posts one ledger transaction. */
export type PayoutCompletion =
  | ({ kind: 'GOLD_LOAN_BOOKED' } & BookedLoan)
  | { kind: 'EMI_LOAN_BOOKED'; loanId: string; subHead: string; ledgerTransactionId: string; disbursalEventId: string; scheduleVersion: number }
  | { kind: 'TOPUP_COMPLETED'; loanId: string; subHead: string; ledgerTransactionId: string; topUpEventId: string }
  | { kind: 'PURCHASE_COMPLETED'; purchaseId: string; purchaseRef: string; loanId: string | null; ledgerTransactionId: string; lotId: string }
  | { kind: 'REFUND_COMPLETED'; loanId: null; ledgerTransactionId: string; creditEntryId: string };

// ---------------------------------------------------------------- B: top-up, renewal

export interface TopUpQuote {
  loanId: string;
  subHead: string;
  asOf: string;
  rateDate: string;
  /** 3a eligibility of the lot at the latest approved rate. */
  eligibilityPaise: bigint;
  outstandingPaise: bigint;
  interestDuePaise: bigint;
  /** What can be topped up now (eligibility − outstanding per servicing.interestClearing.topUp), ≥ 0. */
  availablePaise: bigint;
  interestClearing: 'MUST_PAY_FIRST' | 'DEDUCT_FROM_TOPUP' | 'NOT_REQUIRED';
  explain: string[];
}

export interface TopUpEligibleRow {
  loanId: string;
  subHead: string;
  customerCid: string;
  customerName: string;
  availablePaise: bigint;
  rateDate: string;
}

export interface RenewalDueRow {
  loanId: string;
  subHead: string;
  customerCid: string;
  customerName: string;
  maturityDate: string;
  outstandingPaise: bigint;
}

export interface RenewalQuote {
  loanId: string;
  asOf: string;
  rateDate: string;
  /** Schemes the renewal may use (servicing.renewal.scheme) with their eligibility for the lot today. */
  schemes: { schemeId: string; schemeVersion: number; code: string; name: string; eligiblePaise: bigint }[];
  unpaidInterestPaise: bigint;
  unpaidInterest: 'MUST_PAY' | 'CAPITALISE';
  explain: string[];
}

export interface CompletedRenewal {
  oldLoanId: string;
  newLoanId: string;
  newSubHead: string;
  ledgerTransactionIds: string[];
}

// ---------------------------------------------------------------- C: part release, closing, hand-back

export interface PartReleaseQuote {
  loanId: string;
  lotId: string;
  jewelIds: string[];
  asOf: string;
  rateDate: string;
  rule: PartReleaseRule;
  principalRequiredPaise: bigint;
  interestRequiredPaise: bigint;
  requiredPaymentPaise: bigint;
  remainingNetMg: number;
  remainingValuePaise: bigint;
  explain: string[];
}

export interface ClosingQuote {
  loanId: string;
  subHead: string;
  asOf: string;
  /** Valid on asOf only (C-4 open: same day). */
  principalPaise: bigint;
  interestPaise: bigint;
  penalPaise: bigint;
  feesPaise: bigint;
  /** Minimum-days top-up included in interestPaise (shown on its own line). */
  minimumDaysPaise: bigint;
  totalPaise: bigint;
  /** Shown, never netted (plan §5 conflict 6): using it is an approved adjustment. */
  creditPaise: bigint;
  /** PLEDGED_OUT → the release waits for the pledge to return (Banker item). */
  lotPledged: boolean;
  explain: string[];
}

export interface CloseLoanInput {
  loanId: string;
  asOf: string;
  reason: ClosureReason;
  /** The payments that settled it in this transaction (CLOSURE), else empty. */
  paymentIds: string[];
  /** RENEWAL / PURCHASE: the request it closes for. */
  requestId: string | null;
}

export interface ClosedLoan {
  loanId: string;
  closureEventId: string;
  ledgerTransactionId: string | null;
  /** The lot stays where it is: released only by the RETURN_TO_CUSTOMER hand-over (Stage 4), never here. */
  lotId: string | null;
  /** The closure slip's outbox row. */
  documentJobId: string | null;
}

// ---------------------------------------------------------------- D: purchase, stock

export interface PurchaseQuote {
  source: PurchaseSource;
  rateDate: string;
  netMg: number;
  goldValuePaise: bigint;
  deductions: PurchaseDeductionLine[];
  deductionsPaise: bigint;
  loanSettlementPaise: bigint;
  netPayablePaise: bigint;
  shortfallPaise: bigint;
  explain: string[];
}

export interface PurchaseView {
  id: string;
  ref: string;
  status: PurchaseStatus;
  customerId: string;
  quote: PurchaseQuote;
  consent: { documentId: string | null; uploadedBy: string | null; confirmedBy: string | null };
  requestId: string | null;
  payoutId: string | null;
  lotId: string | null;
}

export interface StockRow {
  lotId: string;
  lotNo: string;
  branchId: string;
  netMg: number;
  costPaise: bigint;
  purchaseRef: string;
  boughtOn: string;
}

// ---------------------------------------------------------------- E: EMI loans, vehicles

export interface EmiScheduleView {
  loanId: string;
  scheduleVersion: number;
  method: EmiCalcMethod;
  instalments: { no: number; dueDate: string; principalPaise: bigint; interestPaise: bigint; emiPaise: bigint; paid: boolean }[];
}

export interface EmiOverdueRow {
  loanId: string;
  subHead: string;
  loanType: Exclude<LoanType, 'GOLD'>;
  customerCid: string;
  customerName: string;
  overdueInstalments: number;
  overduePaise: bigint;
  oldestDueDate: string;
}

export interface VehicleView {
  id: string;
  loanId: string | null;
  regNo: string;
  make: string;
  model: string;
  year: number;
  hypothecationNoted: boolean;
  insuranceExpiry: string | null;
  status: VehicleStatus;
  location: string | null;
}

/** The payout purpose a request type's payout has (registry), re-exported for the dispatcher's callers. */
export type Stage3bPayoutPurpose = Extract<PayoutPurpose, 'LOAN_DISBURSAL' | 'TOPUP' | 'GOLD_PURCHASE' | 'REFUND'>;
