import type {
  AppraisalEligibilitySnapshot, AppraisalStatus, AppraisalValuationSnapshot, GoldLotLocation, GoldLotStatus, LoanStatus, LoanType,
  PayoutMode, PayoutStatus, PurityTestMethod, SchemeConfigV2,
} from '@mmgc/domain';

// ---------- Appraisal (track B) ----------

/** addJewel / updateJewel input (validated inside). Weights in mg; net is computed (gross − stone). */
export interface JewelInput {
  description: string;
  /** Code from setting appraisal.jewelCategories. */
  category: string;
  grossMg: number;
  stoneMg: number;
  declaredPurityPpt: number | null;
  testedPurityPpt: number;
  /** Must be a purity in setting gold.purities; differs from tested only with purityOverrideReason. */
  purityPpt: number;
  testMethod: PurityTestMethod;
  purityOverrideReason?: string | null;
  huid?: string | null;
}

export interface JewelRow extends Omit<JewelInput, 'purityOverrideReason' | 'huid'> {
  id: string;
  lineNo: number;
  netMg: number;
  purityOverrideReason: string | null;
  huid: string | null;
  photoKeys: string[];
  photoSha256: string | null;
  goldLotId: string | null;
  version: number;
}

export interface AppraisalDetail {
  id: string;
  customerId: string;
  customerCid: string;
  customerName: string;
  branchId: string;
  status: AppraisalStatus;
  appraiserStaffId: string;
  appraiserName: string;
  jewels: JewelRow[];
  /** Set once COMPLETED. */
  rateDate: string | null;
  valuation: AppraisalValuationSnapshot | null;
  eligibility: AppraisalEligibilitySnapshot | null;
  completedAt: Date | null;
  version: number;
}

/** Another customer's jewel with the same photo hash (duplicate-jewel hook; flag to Compliance). */
export interface DuplicateJewelHit {
  jewelId: string;
  appraisalId: string;
  customerId: string;
  customerCid: string;
  appraisedAt: Date;
}

// ---------- Journey (track F) ----------

/** submitGoldLoanRequest input — becomes requests.data (goldLoanRequestDataSchema). */
export interface SubmitGoldLoanInput {
  appraisalId: string;
  schemeId: string;
  schemeVersion: number;
  /** Required when the scheme is not the best fit. */
  schemeChoiceReason?: string | null;
  /** Rupees typed by staff, sent as paise text. ≤ the scheme's eligible amount. */
  amountPaise: string;
  checklist: { itemCode: string; status: 'NOT_MARKED' | 'WITH_US' | 'WITH_CUSTOMER'; note?: string | null }[];
}

export interface LoanListRow {
  id: string;
  subHead: string;
  customerId: string;
  customerCid: string;
  customerName: string;
  concernCode: string;
  type: LoanType;
  status: LoanStatus;
  principalPaise: bigint;
  loanDate: string | null;
  source: 'NATIVE' | 'IMPORT';
}

export interface LoanDetail extends LoanListRow {
  branchId: string;
  scheme: { id: string; code: string; name: string; version: number; config: SchemeConfigV2 } | null;
  appraisalId: string | null;
  goldLot: { id: string; lotNo: string; status: GoldLotStatus; location: GoldLotLocation; referenceNetMg: number; frozen: boolean } | null;
  goldRateIds: string[];
  agreementTemplate: { id: string; version: number; isDraft: boolean } | null;
  /** From accrue() as of today (null for imported loans without a scheme). */
  balance: { principalPaise: bigint; interestPaise: bigint; penalPaise: bigint; totalPaise: bigint; asOf: string } | null;
  documents: { id: string; type: string; uploadedAt: Date }[];
}

// ---------- Payout + booking (track D) ----------

export interface PreparePayoutInput {
  requestId: string;
  /** requests.version the screen showed. */
  expectedVersion: number;
  mode: PayoutMode;
  /** UTR / UPI reference; required for BANK and UPI. */
  reference?: string | null;
  /** documents.id of the uploaded proof (type PAYMENT_PROOF). */
  proofDocumentId?: string | null;
  /** ledger_accounts.id of the branch cash account or a bank account. */
  sourceAccountId: string;
  /** BANK: the customer's bank account in the vault. */
  beneficiaryKycSecretId?: string | null;
}

export interface CheckPayoutInput {
  payoutId: string;
  expectedVersion: number;
}

export interface CancelPayoutInput {
  payoutId: string;
  expectedVersion: number;
  reason: string;
}

export interface PayoutRow {
  id: string;
  requestId: string;
  requestRef: string;
  customerId: string;
  customerCid: string;
  customerName: string;
  branchId: string;
  amountPaise: bigint;
  mode: PayoutMode;
  reference: string | null;
  status: PayoutStatus;
  preparedBy: string;
  preparedByName: string;
  preparedAt: Date;
  checkedBy: string | null;
  checkedAt: Date | null;
  loanId: string | null;
  version: number;
}

/** bookGoldLoan input (built by checkPayout from the request, appraisal and payout). */
export interface BookGoldLoanInput {
  requestId: string;
  payoutId: string;
  /** YYYY-MM-DD (IST) — the loan date and ledger business date. */
  businessDate: string;
  /** S3 keys of the whole-lot reference photos taken at hand-over to the counter. */
  referencePhotoKeys: string[];
}

export interface BookedLoan {
  loanId: string;
  subHead: string;
  goldLotId: string;
  lotNo: string;
  ledgerTransactionId: string;
  disbursalEventId: string;
}

/** Stage 7 funding check hook (spec §2.4). 3a: noFundingCheck always allows. */
export type FundingCheck = (input: { branchId: string; concernId: string; amountPaise: bigint; mode: PayoutMode }) => Promise<
  { ok: true } | { ok: false; message: string }
>;
