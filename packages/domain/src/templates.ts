import { z } from 'zod';

/**
 * Generated PDF kinds (spec §2.7; generated_documents.kind). Templates (versioned, append-only) exist for the kinds whose
 * wording an MD writes. Stage 3b appends its servicing / purchase documents: receipt, closure slip, top-up addendum,
 * purchase consent form and purchase slip (MD wording, TEMPLATE_PLACEHOLDERS_3B), and the part-release slip and
 * foreclosure quote (fixed layout, like the appraisal slip). Postgres enums only grow at the end.
 */
export const TEMPLATE_KINDS = [
  'LOAN_AGREEMENT', 'APPRAISAL_SLIP', 'PAYOUT_RECEIPT',
  'PAYMENT_RECEIPT', 'CLOSURE_SLIP', 'TOPUP_ADDENDUM', 'PURCHASE_CONSENT', 'PURCHASE_SLIP', 'PART_RELEASE_SLIP', 'FORECLOSURE_QUOTE',
  // Stage 5 (MD-approved wording, Tamil / English per customer; no FINAL template → the step waits).
  'TAKEOVER_UNDERTAKING', 'LENDER_AUTHORITY_LETTER', 'TAKEOVER_ACK', 'FUNDED_TAKEOVER_AGREEMENT', 'NEW_LENDER_COMMITMENT',
] as const;
export type TemplateKind = (typeof TEMPLATE_KINDS)[number];

export const TEMPLATE_LANGUAGES = ['en', 'ta'] as const;
export type TemplateLanguage = (typeof TEMPLATE_LANGUAGES)[number];

/**
 * Placeholders a template body may use, written {{name}}. The renderer (track E) fills them from AgreementData /
 * AppraisalSlipData / ReceiptData; `jewelTable` expands to the jewel table; `schemeTerms` expands to every money rule of
 * the pinned scheme version (AgreementData.loan.terms — rate and period, daily conversion, month counting, minimum days,
 * grace, penal rate / basis / start / from, part months, due cycle, rounding mode / tie-break / granularity, allocation
 * order, tenure, max LTV) in plain words, so the agreement states every rule the loan is charged by.
 */
export const TEMPLATE_PLACEHOLDERS_3A = [
  'companyName', 'companyLegalName', 'companyAddress', 'branchName',
  'customerName', 'customerCid', 'customerAddress',
  'loanNo', 'loanDate', 'principal', 'principalInWords', 'schemeName', 'interestRate', 'tenure', 'tenureEndDate', 'schemeTerms',
  'totalNetWeight', 'metalValue', 'goldRateDate', 'jewelTable',
  'payoutMode', 'payoutReference',
] as const;

/**
 * Stage 3b placeholders, per kind (tracks A receipt, C closure slip, B top-up addendum, D consent form + purchase slip
 * fill them; a renderer may fill only its kind's list). Tables (allocationTable, settlementTable, deductionTable,
 * jewelTable) expand to tables on their own line; upiQr to the plain UPI QR for the next due (hidden while
 * payments.upiVpa is unset).
 */
const COMPANY = ['companyName', 'companyLegalName', 'companyAddress', 'branchName'] as const;
export const TEMPLATE_PLACEHOLDERS_3B = {
  PAYMENT_RECEIPT: [
    ...COMPANY, 'customerName', 'customerCid', 'loanNo', 'receiptNo', 'receiptDate', 'paymentMode', 'paymentReference', 'amountPaid',
    'amountInWords', 'allocationTable', 'balanceAfter', 'creditHeld', 'nextDueDate', 'nextDueAmount', 'upiQr',
  ],
  CLOSURE_SLIP: [
    ...COMPANY, 'customerName', 'customerCid', 'loanNo', 'closureDate', 'amountSettled', 'settlementTable', 'jewelTable', 'totalNetWeight',
  ],
  TOPUP_ADDENDUM: [
    ...COMPANY, 'customerName', 'customerCid', 'loanNo', 'topUpDate', 'topUpAmount', 'topUpAmountInWords', 'interestDeducted',
    // M2 m-B5: interest and penal taken from the top-up each have their own placeholder; the net paid has its own.
    'penalDeducted', 'netPayout', 'netPayoutInWords',
    'principalBefore', 'principalAfter', 'goldRateDate', 'eligibleAmount', 'schemeTerms',
  ],
  PURCHASE_CONSENT: [
    ...COMPANY, 'customerName', 'customerCid', 'purchaseRef', 'purchaseDate', 'jewelTable', 'totalNetWeight', 'goldRate', 'goldRateDate',
    'metalValue', 'deductionTable', 'loanSettlement', 'netPayable', 'netPayableInWords',
  ],
  PURCHASE_SLIP: [
    ...COMPANY, 'customerName', 'customerCid', 'purchaseRef', 'purchaseDate', 'jewelTable', 'totalNetWeight', 'goldRate', 'goldRateDate',
    'metalValue', 'deductionTable', 'loanSettlement', 'netPayable', 'netPayableInWords', 'payoutMode', 'payoutReference',
  ],
  // Stage 5 (DV 5.090): the customer's acknowledgement that MMGC paid their lender(s).
  TAKEOVER_ACK: [
    ...COMPANY, 'customerName', 'customerCid', 'takeoverRef', 'paymentDate', 'lenderTable', 'amountPaid', 'amountPaidInWords',
  ],
} as const satisfies Partial<Record<(typeof TEMPLATE_KINDS)[number], readonly string[]>>;
export type Stage3bTemplateKind = keyof typeof TEMPLATE_PLACEHOLDERS_3B;
export const STAGE3B_TEMPLATE_KINDS = Object.keys(TEMPLATE_PLACEHOLDERS_3B) as Stage3bTemplateKind[];

/** Every placeholder any template may use (3a + 3b). */
export const ALL_TEMPLATE_PLACEHOLDERS: readonly string[] = [
  ...new Set<string>([...TEMPLATE_PLACEHOLDERS_3A, ...Object.values(TEMPLATE_PLACEHOLDERS_3B).flat()]),
];
export type TemplatePlaceholder = (typeof TEMPLATE_PLACEHOLDERS_3A)[number];

const TOKEN = /\{\{\s*([A-Za-z][A-Za-z0-9]*)\s*\}\}/g;

/** Placeholder names used in a body, in order of first use. */
export function templatePlaceholders(body: string): string[] {
  const out: string[] = [];
  for (const m of body.matchAll(TOKEN)) if (!out.includes(m[1]!)) out.push(m[1]!);
  return out;
}

/** True when every {{…}} is a known placeholder and there are no stray braces. */
export function hasOnlyKnownPlaceholders(body: string): boolean {
  const rest = body.replace(TOKEN, (all, name: string) => (ALL_TEMPLATE_PLACEHOLDERS.includes(name) ? '' : all));
  return !rest.includes('{{') && !rest.includes('}}');
}

/**
 * document_template_versions.body: plain text; a line starting with "## " is a heading; blank lines separate
 * paragraphs; {{placeholder}} tokens are filled at render time.
 */
export const templateBodySchema = z
  .string()
  .trim()
  .min(20, 'The template is too short')
  .max(50_000, 'The template is too long')
  .refine(hasOnlyKnownPlaceholders, 'Use only the listed placeholders, each written like {{customerName}}');

/**
 * Decision 6.2 (provisional answers, 1 Dec 2026): a loan agreement must contain the customer name, loan number, amount and
 * jewel list placeholders, in addition to {{schemeTerms}}. A template without them is refused when saved (pdf
 * validateTemplateBody) and never used for booking (agreementForBooking returns null for a latest FINAL that lacks one:
 * the MD must publish a complete agreement).
 */
export const REQUIRED_AGREEMENT_PLACEHOLDERS = ['schemeTerms', 'customerName', 'loanNo', 'principal', 'jewelTable'] as const satisfies readonly TemplatePlaceholder[];

/** The required agreement placeholders a body is missing (empty = complete). */
export const missingAgreementPlaceholders = (body: string): string[] => {
  const used = templatePlaceholders(body);
  return REQUIRED_AGREEMENT_PLACEHOLDERS.filter((p) => !used.includes(p));
};

/**
 * Placeholders a Stage 3b document must contain (the spec's decision: the consent form shows the jewels, weights, rate,
 * deductions and net). Receipts, slips and the addendum have none required beyond what the MD writes.
 */
export const REQUIRED_TEMPLATE_PLACEHOLDERS_3B: Record<Stage3bTemplateKind, readonly string[]> = {
  PAYMENT_RECEIPT: [],
  CLOSURE_SLIP: [],
  TOPUP_ADDENDUM: [],
  PURCHASE_CONSENT: ['customerName', 'jewelTable', 'totalNetWeight', 'goldRate', 'deductionTable', 'netPayable'],
  PURCHASE_SLIP: [],
  TAKEOVER_ACK: ['customerName', 'lenderTable', 'amountPaid'],
};
