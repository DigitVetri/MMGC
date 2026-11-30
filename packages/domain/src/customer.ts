/** Customer ids keep MMGC's format: CID + at least 4 digits (CID0187). Matches the database CHECK. */
export const CID_PATTERN = /^CID\d{4,}$/;

export function formatCid(n: number): string {
  if (!Number.isSafeInteger(n) || n < 1) throw new RangeError(`Not a CID number: ${n}`);
  return `CID${String(n).padStart(4, '0')}`;
}

/** The number inside a CID ("cid 0187" -> 187), or null when it is not a CID. */
export function parseCid(input: string): number | null {
  const s = input.replace(/\s+/g, '').toUpperCase();
  if (!CID_PATTERN.test(s)) return null;
  const n = Number(s.slice(3));
  return Number.isSafeInteger(n) && n >= 1 ? n : null;
}

export const GENDERS = ['MALE', 'FEMALE', 'OTHER'] as const;
export type Gender = (typeof GENDERS)[number];

/** Language for customer messages (WhatsApp templates). */
export const CUSTOMER_LANGUAGES = ['ta', 'en'] as const;
export type CustomerLanguage = (typeof CUSTOMER_LANGUAGES)[number];

/** Result of the Aadhaar Secure QR check at registration. */
export const AADHAAR_QR_STATUSES = ['NOT_SCANNED', 'VERIFIED', 'UNVERIFIED'] as const;
export type AadhaarQrStatus = (typeof AADHAAR_QR_STATUSES)[number];

/** Typed mobile vs the mobile hash inside the Aadhaar QR. */
export const MOBILE_MATCH_RESULTS = ['UNCHECKED', 'MATCH', 'NO_MATCH', 'NOT_IN_QR'] as const;
export type MobileMatchResult = (typeof MOBILE_MATCH_RESULTS)[number];

export const CUSTOMER_SOURCES = ['NATIVE', 'IMPORT'] as const;
export type CustomerSource = (typeof CUSTOMER_SOURCES)[number];

/** Risk flags shown on the customer. Stored as text[]; add new ones here. */
export const RISK_FLAGS = ['AADHAAR_UNVERIFIED', 'DUPLICATE_OVERRIDDEN', 'NAME_MISMATCH', 'DOCUMENT_EXPIRED', 'IMPORTED_UNCHECKED'] as const;
export type RiskFlag = (typeof RISK_FLAGS)[number];
/**
 * Decision 30 Nov: the flags the MD's customers.flaggedLoanPolicy is about (identity not established) — BLOCK refuses a
 * loan while any is set, WARN shows them and records them on the request; unset refuses until the MD chooses.
 */
export const FLAGGED_LOAN_RISK_FLAGS = ['AADHAAR_UNVERIFIED', 'IMPORTED_UNCHECKED'] as const satisfies readonly RiskFlag[];
export type FlaggedLoanRiskFlag = (typeof FLAGGED_LOAN_RISK_FLAGS)[number];

/** Kinds of value kept encrypted in the KYC vault. */
/** UPI_ID (decision Q5, 30 Nov 2026): a customer's own UPI id, the only place a UPI payout may go. */
export const KYC_KINDS = ['AADHAAR', 'PAN', 'BANK_ACCOUNT', 'UPI_ID'] as const;
export type KycKind = (typeof KYC_KINDS)[number];

export const DOCUMENT_CATEGORIES = ['IDENTITY', 'ADDRESS', 'FINANCIAL', 'LOAN_AGREEMENT', 'GOLD', 'TAKEOVER', 'PLEDGE', 'PAYMENT'] as const;
export type DocumentCategory = (typeof DOCUMENT_CATEGORIES)[number];

export const DOCUMENT_TYPES = [
  'AADHAAR', 'PAN', 'PASSBOOK', 'CHEQUE', 'PHOTO', 'VOTER_ID', 'DRIVING_LICENCE', 'PASSPORT', 'OTHER',
  // Stage 3a: generated loan PDFs and the payout proof upload (always linked to a loan or payout; never "one current").
  'LOAN_AGREEMENT', 'APPRAISAL_SLIP', 'PAYOUT_RECEIPT', 'PAYMENT_PROOF',
] as const;
export type DocumentType = (typeof DOCUMENT_TYPES)[number];

/** Default category for each document type (a person may pick another). */
export const DOCUMENT_TYPE_CATEGORY: Record<DocumentType, DocumentCategory> = {
  AADHAAR: 'IDENTITY', PAN: 'IDENTITY', PASSBOOK: 'FINANCIAL', CHEQUE: 'FINANCIAL', PHOTO: 'IDENTITY',
  VOTER_ID: 'IDENTITY', DRIVING_LICENCE: 'IDENTITY', PASSPORT: 'IDENTITY', OTHER: 'IDENTITY',
  LOAN_AGREEMENT: 'LOAN_AGREEMENT', APPRAISAL_SLIP: 'GOLD', PAYOUT_RECEIPT: 'PAYMENT', PAYMENT_PROOF: 'PAYMENT',
};

/**
 * C1 (PDF §8.1, §17): the full vault number each document type's image shows, or null. Aadhaar covers the front, the
 * back and an e-Aadhaar; passbooks and cancelled cheques show the account number. A face photo shows no number.
 * Every type must be listed (Record), so a new type has to decide whether its image is restricted.
 */
export const DOCUMENT_TYPE_ID_NUMBER: Record<DocumentType, KycKind | null> = {
  AADHAAR: 'AADHAAR', PAN: 'PAN', PASSBOOK: 'BANK_ACCOUNT', CHEQUE: 'BANK_ACCOUNT', PHOTO: null,
  VOTER_ID: null, DRIVING_LICENCE: null, PASSPORT: null, OTHER: null,
  // Stage 3a: the generated PDFs print no ID or account number; a payment proof (bank transfer screen) shows the
  // beneficiary's account number.
  LOAN_AGREEMENT: null, APPRAISAL_SLIP: null, PAYOUT_RECEIPT: null, PAYMENT_PROOF: 'BANK_ACCOUNT',
};

/**
 * C1 + m4 (product decision 30 Nov): whether each document type's image is restricted — shown only to Compliance
 * (kyc.reveal), with a reason, audited and counted (D1: except opening a pending one to verify it). Every identity
 * document (Aadhaar front/back and e-Aadhaar, PAN, voter ID, driving licence, passport), the passbook and cancelled
 * cheque, and OTHER (an ID card is sometimes uploaded under it) are restricted, and so is a payout's PAYMENT_PROOF (it shows
 * the beneficiary's account number); the customer's face photo and the generated loan PDFs are not.
 * Every type must be listed (Record), so a new type has to decide.
 */
export const DOCUMENT_TYPE_RESTRICTED: Record<DocumentType, boolean> = {
  AADHAAR: true, PAN: true, VOTER_ID: true, DRIVING_LICENCE: true, PASSPORT: true, PASSBOOK: true, CHEQUE: true, OTHER: true,
  PHOTO: false,
  // Stage 3a (integration): generated loan PDFs carry no ID number; a payment proof shows a bank account number, so it
  // is restricted like the passbook (Accounts see it for the payout they check through the payout screen).
  LOAN_AGREEMENT: false, APPRAISAL_SLIP: false, PAYOUT_RECEIPT: false, PAYMENT_PROOF: true,
};

/** Document types whose image is shown only to Compliance (DOCUMENT_TYPE_RESTRICTED). */
export const RESTRICTED_DOCUMENT_TYPES: readonly DocumentType[] = DOCUMENT_TYPES.filter((t) => DOCUMENT_TYPE_RESTRICTED[t]);
export const isRestrictedDocumentType = (t: DocumentType): boolean => DOCUMENT_TYPE_RESTRICTED[t];

/** Stage 3a document types the system creates (PDFs) or attaches to a payout — not offered in the customer upload picker. */
export const LOAN_DOCUMENT_TYPES = ['LOAN_AGREEMENT', 'APPRAISAL_SLIP', 'PAYOUT_RECEIPT', 'PAYMENT_PROOF'] as const satisfies readonly DocumentType[];
/** Types a person may upload on the customer's Documents tab (Stage 2 picker). */
export const CUSTOMER_UPLOAD_DOCUMENT_TYPES = DOCUMENT_TYPES.filter(
  (t): t is Exclude<DocumentType, (typeof LOAN_DOCUMENT_TYPES)[number]> => !(LOAN_DOCUMENT_TYPES as readonly string[]).includes(t),
);

/** Where a document's extracted fields came from. */
export const DOCUMENT_SOURCES = ['MANUAL', 'QR', 'AI'] as const;
export type DocumentSource = (typeof DOCUMENT_SOURCES)[number];

export const VERIFICATION_STATUSES = ['PENDING', 'VERIFIED', 'REJECTED'] as const;
export type VerificationStatus = (typeof VERIFICATION_STATUSES)[number];

export const CHECKLIST_STATUSES = ['NOT_MARKED', 'WITH_US', 'WITH_CUSTOMER'] as const;
export type ChecklistStatus = (typeof CHECKLIST_STATUSES)[number];

export const REFERRAL_PARTNER_TYPES = ['JEWELLER', 'AGENT', 'OTHER'] as const;
export type ReferralPartnerType = (typeof REFERRAL_PARTNER_TYPES)[number];

export const COMPLAINT_STATUSES = ['OPEN', 'IN_PROGRESS', 'RESOLVED', 'CLOSED'] as const;
export type ComplaintStatus = (typeof COMPLAINT_STATUSES)[number];

export const COMPLAINT_CATEGORIES = ['SERVICE', 'INTEREST', 'GOLD', 'DOCUMENTS', 'STAFF', 'PAYMENT', 'OTHER'] as const;
export type ComplaintCategory = (typeof COMPLAINT_CATEGORIES)[number];

/** Timeline entries (append-only customer_events). */
export const CUSTOMER_EVENT_KINDS = [
  'REGISTERED', 'EDITED', 'PHONE_ADDED', 'PHONE_CHANGED', 'KYC_STORED', 'KYC_REVEALED', 'DUPLICATE_OVERRIDDEN',
  'DOCUMENT_UPLOADED', 'DOCUMENT_VERIFIED', 'DOCUMENT_REJECTED', 'CHECKLIST_MARKED',
  'NOTE_ADDED', 'NOMINEE_CHANGED', 'REFERRAL_LINKED', 'COMPLAINT_OPENED', 'COMPLAINT_UPDATED', 'AUDIT_PACK_DOWNLOADED',
  'IMPORTED',
  // Added by the T0 review (appended: Postgres enums only grow at the end).
  'DOCUMENT_SUPERSEDED', 'PHONE_REMOVED', 'DOCUMENTS_REQUESTED', 'RISK_FLAGS_CHANGED', 'COMPLAINT_RAISED', 'COMPLAINT_RESOLVED',
  'CHECKLIST_UPDATED', 'DEDUPE_OVERRIDDEN',
  // Stage 3a (appended after the T0 review values: migration 0015 adds them after 0014's).
  'APPRAISAL_COMPLETED', 'REQUEST_RAISED', 'REQUEST_DECIDED', 'LOAN_BOOKED', 'LOAN_DOCUMENT_GENERATED',
] as const;
export type CustomerEventKind = (typeof CUSTOMER_EVENT_KINDS)[number];
