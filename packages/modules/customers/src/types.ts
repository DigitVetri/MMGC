import type {
  AadhaarQrStatus, ComplaintCategory, ComplaintStatus, CustomerEventKind, CustomerLanguage, CustomerSource, Gender, ImportedPending, KycKind,
  LoanBalance, LoanBalanceResult, LoanSource, LoanStatus, LoanType, MobileMatchResult, ReferralPartnerType, RiskFlag,
} from '@mmgc/domain';

/** Server-side paging for every list (spec §2.8: lists page and sort server-side). */
export interface PageQuery<SortId extends string = string> {
  /** 1-based. */
  page?: number;
  /** Default 50, max 200. */
  pageSize?: number;
  sort?: { id: SortId; desc: boolean };
}
export interface Page<T> {
  rows: T[];
  total: number;
  page: number;
  pageSize: number;
}

// ---------- Customers (T2) ----------

export interface PhoneInput {
  /** Any common format; stored as the 10-digit number. */
  phone: string;
  isPrimary: boolean;
  whatsapp: boolean;
  aadhaarMatch?: MobileMatchResult;
  label?: string | null;
}

export interface PhoneRow {
  id: string;
  phone: string;
  isPrimary: boolean;
  whatsapp: boolean;
  aadhaarMatch: MobileMatchResult;
  label: string | null;
}

/** Result of the Aadhaar QR step (from @mmgc/kyc readAadhaarQr), carried into registration. */
export interface AadhaarQrOutcome {
  status: Exclude<AadhaarQrStatus, 'NOT_SCANNED'>;
  scannedAt: Date;
}

/**
 * registerCustomer input (validated by T2's zod schema; services accept `unknown`).
 * Full Aadhaar / PAN / account numbers go to the vault, never to the customers row.
 */
export interface RegisterCustomerInput {
  /** Defaults to the actor's branch; only all-branch roles may choose another. */
  branchId?: string;
  fullName: string;
  nickname?: string | null;
  aadhaarName?: string | null;
  careOf?: string | null;
  /** YYYY-MM-DD */
  dob?: string | null;
  gender?: Gender | null;
  address: string;
  pincode?: string | null;
  /** From the QR reference id or typed; must equal the last 4 of aadhaarNumber when both are given. */
  aadhaarLast4?: string | null;
  /** Only when staff type it (the Secure QR never carries it). Vault only. */
  aadhaarNumber?: string | null;
  aadhaarQr?: AadhaarQrOutcome | null;
  phones: PhoneInput[];
  pan?: string | null;
  bankAccount?: { accountNumber: string; ifsc: string; bankName?: string | null } | null;
  /** Decision Q5: the customer's own UPI id (vault, kind UPI_ID); a UPI payout may only go to a saved one. */
  upiId?: string | null;
  preferredLanguage?: CustomerLanguage;
  referralPartnerId?: string | null;
  /** Required when findDuplicateCandidates returned anything: "this is a different person" + reason (audited). */
  duplicateOverride?: { reason: string; candidateIds: string[] } | null;
}

export type UpdateCustomerInput = Partial<Omit<RegisterCustomerInput, 'phones' | 'duplicateOverride' | 'branchId' | 'aadhaarQr'>>;

export interface CustomerListRow {
  id: string;
  cid: string;
  legacySno: string | null;
  fullName: string;
  nickname: string | null;
  branchId: string;
  branchName: string;
  primaryPhone: string | null;
  /** Masked: XXXX XXXX 1234 */
  aadhaarMasked: string | null;
  riskFlags: RiskFlag[];
  createdAt: Date;
}

export type CustomerSortId = 'cid' | 'name' | 'createdAt';

export interface CustomerListQuery extends PageQuery<CustomerSortId> {
  /** Name / CID / nickname text. Sent by POST, never in the URL. */
  q?: string;
  /** Matched through customer_phones.phone_hash. */
  phone?: string;
  /** Narrows within the actor's scope (ignored outside it). */
  branchId?: string;
}

export interface CustomerDetail {
  id: string;
  cid: string;
  legacySno: string | null;
  branchId: string;
  branchName: string;
  fullName: string;
  nickname: string | null;
  aadhaarName: string | null;
  careOf: string | null;
  dob: string | null;
  gender: Gender | null;
  address: string;
  pincode: string | null;
  aadhaarLast4: string | null;
  aadhaarMasked: string | null;
  aadhaarQrStatus: AadhaarQrStatus;
  preferredLanguage: CustomerLanguage;
  referralPartner: { id: string; name: string } | null;
  riskFlags: RiskFlag[];
  source: CustomerSource;
  phones: PhoneRow[];
  /** Masked vault values (current ones). */
  kyc: KycMaskedRow[];
  /** WhatsApp-offers consent (migration 0014; added by T2 review fixes). */
  marketing: { optIn: boolean; at: Date | null; source: string | null };
  createdAt: Date;
  updatedAt: Date;
  version: number;
}

// ---------- Vault (T2 reveal) ----------

export interface KycMaskedRow {
  id: string;
  kind: KycKind;
  last4: string;
  /** maskAadhaar / maskPan / maskAccount / maskUpiId */
  masked: string;
  ifsc: string | null;
  bankName: string | null;
  /** UPI_ID only: the handle after '@'. */
  upiHandle: string | null;
  createdAt: Date;
}

export interface RevealKycInput {
  customerId: string;
  secretId: string;
  /** Typed by the Compliance officer; stored in the audit row. */
  reason: string;
}

// ---------- Duplicates (T2) ----------

export type DuplicateReason = 'SAME_PHONE' | 'SAME_PAN' | 'SAME_AADHAAR_LAST4_DOB' | 'SIMILAR_NAME_DOB' | 'SAME_AADHAAR' | 'SAME_BANK_ACCOUNT' | 'SAME_UPI_ID';

export interface DedupeInput {
  fullName: string;
  dob?: string | null;
  phones?: string[];
  aadhaarLast4?: string | null;
  aadhaarNumber?: string | null;
  pan?: string | null;
  /** Skip this customer (editing). */
  excludeCustomerId?: string;
}

export interface DuplicateCandidate {
  customerId: string;
  cid: string;
  fullName: string;
  /** Same branch or not — names outside the actor's scope are still shown (registration must warn), masked to initials. */
  sameBranch: boolean;
  reasons: DuplicateReason[];
  /** nameSimilarity, 0..1 */
  nameScore: number;
}

// ---------- Timeline (T4) ----------

export interface CustomerEventRow {
  id: string;
  kind: CustomerEventKind;
  at: Date;
  actorName: string | null;
  entityType: string | null;
  entityId: string | null;
  summary: Record<string, unknown>;
}

// ---------- Notes (T4) ----------

export interface NoteRow {
  id: string;
  body: string;
  pinned: boolean;
  authorStaffId: string;
  authorName: string;
  mentions: { staffId: string; name: string }[];
  createdAt: Date;
}

export interface AddNoteInput {
  customerId: string;
  body: string;
  /** Staff ids mentioned with @; each gets a My-actions item ('customer360.mention'). */
  mentionStaffIds?: string[];
  pinned?: boolean;
}

// ---------- Nominees (T4) ----------

export interface NomineeInput {
  name: string;
  relation: string;
  phone?: string | null;
  dob?: string | null;
  address?: string;
  /** 1..10000 (100% = 10000); the customer's total must stay at or under 10000. */
  shareBps: number;
}
export interface NomineeRow extends Required<Omit<NomineeInput, 'phone' | 'dob'>> {
  id: string;
  phone: string | null;
  dob: string | null;
}

// ---------- Referral partners (T4) ----------

export interface ReferralPartnerInput {
  name: string;
  phone?: string | null;
  type: ReferralPartnerType;
  commissionRule?: unknown;
  notes?: string;
  active?: boolean;
}
export interface ReferralPartnerRow {
  id: string;
  name: string;
  phone: string | null;
  type: ReferralPartnerType;
  notes: string;
  active: boolean;
  customerCount: number;
}

// ---------- Complaints (T4) ----------

export interface OpenComplaintInput {
  customerId: string;
  category: ComplaintCategory;
  description: string;
  ownerStaffId?: string | null;
  /** YYYY-MM-DD (IST) */
  dueDate: string;
}
export interface UpdateComplaintInput {
  status?: ComplaintStatus;
  ownerStaffId?: string | null;
  dueDate?: string;
  /** Required for RESOLVED / CLOSED. */
  resolution?: string | null;
}
export interface ComplaintRow {
  id: string;
  customerId: string;
  cid: string;
  customerName: string;
  category: ComplaintCategory;
  description: string;
  ownerStaffId: string | null;
  ownerName: string | null;
  dueDate: string;
  status: ComplaintStatus;
  resolution: string | null;
  overdue: boolean;
  createdAt: Date;
  version: number;
}
export interface ComplaintListQuery extends PageQuery<'dueDate' | 'createdAt' | 'status'> {
  status?: ComplaintStatus[];
  ownerStaffId?: string;
  customerId?: string;
  overdueOnly?: boolean;
}

// ---------- Loans read (T4; rows written by T5) ----------

export interface CustomerLoanRow {
  id: string;
  /** Running # is the UI's; this is the permanent S.No from the sheet (F1). */
  legacySno: string | null;
  concernCode: string;
  type: LoanType;
  subHead: string;
  status: LoanStatus;
  source: LoanSource;
  principalPaise: bigint;
  roiBpsPerMonth: number | null;
  loanDate: string | null;
  vehicleNo: string | null;
  vehicleName: string | null;
  followByName: string | null;
  supportName: string | null;
  /** The one derivation (loan-balances.ts → @mmgc/domain loanBalance), as of today; zero when unreadable. */
  balance: LoanBalance;
  /** True when the balance could not be worked out (shown as zero, flagged on screen, left out of totals). */
  balanceUnreadable?: boolean;
  /** ACCRUED (interest engine), IMPORTED (the sheet's figures at their as-of date), NONE (no events), UNREADABLE. */
  balanceKind: LoanBalanceResult['kind'];
  /** IMPORTED: what the accrued balance waits for (a scheme, the MD's opening anchor, or bookable rules). */
  balancePending: ImportedPending | null;
  /** Imported loans: what the old sheet said (importer's loans.legacy_terms jsonb); null for native loans. */
  legacyTerms?: Record<string, unknown> | null;
}

/** F3: Gold / Unsecured / Bike / Car with counts and totals. */
export interface LoanTypeSplitRow {
  type: LoanType;
  count: number;
  principalPaise: bigint;
  outstandingPaise: bigint;
  interestDuePaise: bigint;
}

export interface CustomerOverview {
  outstandingPaise: bigint;
  interestDuePaise: bigint;
  /** Placeholder until Stage 3/4 gold values exist: always null in Stage 2. */
  worstLtvBps: number | null;
  riskFlags: RiskFlag[];
  /** Required checklist items not WITH_US (REGISTRATION template). */
  missingDocuments: string[];
  openLoans: number;
  openComplaints: number;
  /** T4: loans whose balance could not be read from their events (left out of the figures above; flagged on screen). */
  unreadableLoans?: number;
}
