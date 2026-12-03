// Stage 5 contracts (shared — controller only): the result types of the @mmgc/takeovers services. Money bigint paise;
// weights integer mg; dates IST 'YYYY-MM-DD'. Every list is branch-scoped by the caller's permission.
import type {
  LenderAccountKind, LenderKind, LenderStatus, MoneyAtRiskKind, MoneyAtRiskStatus, TakeoverConversionKind, TakeoverEstimate,
  TakeoverFundingStatus, TakeoverOpeningStatus, TakeoverOutcome, TakeoverSettingsSnapshot, TakeoverStatus,
} from '@mmgc/domain';
import type { FundingSnapshot } from '@mmgc/lending';

/** A notice that a required setting is unset (the service refused; takeover.settingsMissing was raised for MDs). */
export interface SettingMissing { key: string; message: string }

export interface LenderRow {
  id: string; kind: LenderKind; name: string; branchName: string | null; town: string | null; status: LenderStatus;
  isSource: boolean; isNewLender: boolean; doNotTakeOver: boolean; doNotTakeOverReason: string | null; usualReleaseHours: number | null;
  addedBy: string; approvedBy: string | null; version: number;
}
/** A lender payment account as shown (never the full number / UPI id). */
export interface LenderAccountView {
  id: string; lenderId: string; kind: LenderAccountKind; holderName: string; masked: string; bankName: string | null; ifsc: string | null;
  verified: boolean; retired: boolean; recordedBy: string; verifiedBy: string | null;
}
export interface TakeoverLineView {
  id: string; lineNo: number; lenderId: string; lenderName: string; lenderLoanNo: string | null; loanDate: string | null; rateBpsPerMonth: number | null;
  grossMg: number | null; netMg: number | null; itemCount: number | null; closingPaise: bigint | null; lenderChargesPaise: bigint; bufferPaise: bigint;
  approved: boolean | null; paidPaise: bigint | null; payoutId: string | null; lenderConfirmed: boolean;
  receipts: { id: string; source: 'MANUAL' | 'AI'; confirmed: boolean; documentId: string }[];
}
export interface TakeoverView {
  id: string; ref: string; customerId: string; customerName: string; branchId: string; concernId: string; status: TakeoverStatus;
  expectedOutcome: TakeoverOutcome; raisedBy: string; requestId: string | null; settingsSnapshot: TakeoverSettingsSnapshot | null;
  goldLotId: string | null; lines: TakeoverLineView[]; moneyAtRisk: MoneyAtRiskView | null; version: number;
}
export interface TakeoverListRow {
  id: string; ref: string; customerName: string; status: TakeoverStatus; lenders: number; amountPaise: bigint; raisedAt: Date; ageHours: number;
}
/** An AI suggestion for one receipt (nothing saved until confirmReceipt). Low-confidence fields are listed. */
export interface ReceiptSuggestion {
  receiptId: string; fields: Record<string, string | number | null>; confidences: Record<string, number>; lowConfidence: string[];
}
export interface EstimateView {
  estimate: TakeoverEstimate | null; settingMissing: SettingMissing | null;
  /** 3a eligibilityForSchemes of the estimate's valuation, per active scheme. */
  eligibility: { schemeId: string; schemeVersion: number; schemeName: string; eligiblePaise: bigint | null; reasons: string[] }[];
  moneyAtRiskPaise: bigint; funding: FundingSnapshot;
}
export interface ApprovalSummary {
  takeover: TakeoverView; kycVerified: boolean; estimate: EstimateView; warnings: string[];
}
export interface MoneyAtRiskView {
  id: string; takeoverId: string; takeoverRef: string; kind: MoneyAtRiskKind; status: MoneyAtRiskStatus; amountPaise: bigint; openedAt: Date;
  ageHours: number; ageGroup: 0 | 1 | 2 | 3; escalationLevel: number; ownerStaffId: string;
}
/** The home / dashboard tile (PDF §5.1): total, count, age groups — each figure opens the cases behind it. */
export interface MoneyAtRiskTile { totalPaise: bigint; count: number; byAgeGroup: [bigint, bigint, bigint, bigint]; countByAgeGroup: [number, number, number, number] }
/** Stage 7 reads this (treasury view, cash forecast): money paid out in open takeovers as of `asOf`. */
export interface OpenMoneyAtRisk { asOf: Date; totalPaise: bigint; records: { takeoverId: string; amountPaise: bigint; openedAt: Date; status: MoneyAtRiskStatus }[] }
export interface WatchResult { checked: number; raised: number; failed: number; settingsMissing: string[] }
export interface ConversionQuote {
  takeoverId: string; receivablePaise: bigint; feePaise: bigint; feeGstPaise: bigint; gapInterestPaise: bigint; lenderChargesPaise: bigint;
  parts: { kind: TakeoverConversionKind; jewelIds: string[]; principalPaise: bigint; extraCashPaise: bigint }[]; shortfallPaise: bigint;
}
export interface ConversionResult { conversionId: string; loanId: string | null; purchaseId: string | null; moneyAtRiskClosed: boolean }
export interface FundingRow {
  id: string; takeoverId: string; takeoverRef: string; newLenderName: string; expectedPaise: bigint; expectedOn: string; repaidPaise: bigint;
  status: TakeoverFundingStatus; lateLevel: number;
}
export interface IntelligenceReport {
  from: string; to: string;
  byLender: { lenderId: string; lenderName: string; takeovers: number; amountPaise: bigint; avgRateBpsPerMonth: number | null; loanPerGramPaise: bigint | null }[];
  byBranch: { branchId: string; takeovers: number; amountPaise: bigint }[];
  byMonth: { month: string; takeovers: number; amountPaise: bigint }[];
  byStaff: { staffId: string; takeovers: number }[];
  enquiryToTakeoverBps: number | null; takeoverToLoanBps: number | null; avgRateDifferenceBps: number | null;
  switchReasons: { code: string; count: number }[];
  newLenders: { lenderId: string; lenderName: string; fundings: number; avgDaysToRepay: number | null }[];
}
export interface OpeningRow {
  id: string; customerId: string; customerName: string; paidOn: string; totalPaidPaise: bigint; status: TakeoverOpeningStatus; recordedBy: string;
  recordedById: string; version: number; goldPlace: 'AT_LENDER' | 'WITH_MMGC'; branchId: string; takeoverId: string | null; lineCount: number;
}
