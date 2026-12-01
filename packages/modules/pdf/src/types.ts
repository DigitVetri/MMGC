import type { CustomerLanguage, PayoutMode, PurityTestMethod, SchemeConfigV2, TemplateKind } from '@mmgc/domain';

/** Company branding on every PDF (from setting `company` + the logo asset). */
export interface Branding {
  companyName: string;
  companyLegalName: string;
  companyAddress: string;
  companyPhone: string;
  /** PNG bytes of the logo (apps/web/public or assets/); null = text header only. */
  logoPng: Uint8Array | null;
}

export interface RenderOptions {
  /** Tamil-ready: the renderer embeds a font that covers Tamil and Latin. */
  language: CustomerLanguage;
  /** Adds the DRAFT watermark on every page. */
  draft: boolean;
  branding: Branding;
}

export interface TemplateVersionRow {
  id: string;
  kind: TemplateKind;
  language: CustomerLanguage;
  version: number;
  /** templateBodySchema text. */
  body: string;
  isDraft: boolean;
  note: string | null;
  createdByName: string | null;
  createdAt: Date;
}

export interface PdfJewelLine {
  lineNo: number;
  description: string;
  category: string;
  grossMg: number;
  stoneMg: number;
  netMg: number;
  purityPpt: number;
  testMethod: PurityTestMethod;
  huid: string | null;
  /** First photo, already scaled down to a thumbnail (JPEG/PNG bytes), or null. */
  thumbnail: Uint8Array | null;
}

/** Everything the agreement placeholders need (TEMPLATE_PLACEHOLDERS_3A). Money is paise; the renderer formats. */
export interface AgreementData {
  branchName: string;
  customer: { name: string; cid: string; address: string };
  loan: {
    subHead: string; loanDate: string; principalPaise: bigint; schemeName: string; interestRateText: string; tenureText: string;
    /** YYYY-MM-DD: loanDate + tenure (months counted per terms.monthCounting). */
    tenureEndDate: string;
    /**
     * The pinned scheme version's full v2 config: every money rule the agreement must state ({{schemeTerms}} renders
     * rate + basis, daily conversion, month counting, minimum days, grace, penal rate / basis / start / from, part
     * months, due cycle, rounding mode / tie-break / granularity, allocation order, tenure, max LTV).
     */
    terms: SchemeConfigV2;
  };
  gold: { jewels: PdfJewelLine[]; totalNetMg: number; metalValuePaise: bigint; goldRateDate: string };
}

export interface AppraisalSlipData {
  branchName: string;
  appraisalId: string;
  /** The gold-loan request's reference (REQ…), printed as the slip's reference (security m11: never an internal id). */
  requestRef: string;
  appraisedAt: Date;
  appraiserName: string;
  customer: { name: string; cid: string };
  jewels: PdfJewelLine[];
  totalNetMg: number;
  metalValuePaise: bigint;
  goldRateDate: string;
  /** The chosen scheme's eligible amount and LTV at that amount. */
  eligiblePaise: bigint;
  ltvBps: number | null;
  schemeName: string | null;
  loanSubHead: string | null;
}

export interface ReceiptData {
  branchName: string;
  payoutId: string;
  /** Printed receipt number: the request's reference and its payout round (REQ…/1) — a number a counter can read out. */
  receiptRef: string;
  paidAt: Date;
  customer: { name: string; cid: string };
  loanSubHead: string;
  amountPaise: bigint;
  mode: PayoutMode;
  reference: string | null;
  preparedByName: string;
  checkedByName: string;
}

/** storeGeneratedPdf input. */
export interface StoreGeneratedPdfInput {
  customerId: string;
  /** The loan the document is about; null only for a Stage 3b document without a loan (a fresh-gold purchase), with an actor. */
  loanId: string | null;
  kind: TemplateKind;
  bytes: Uint8Array;
  /** Required for LOAN_AGREEMENT. */
  templateVersionId?: string | null;
  isDraft: boolean;
  appraisalId?: string | null;
  payoutId?: string | null;
  /** renderDataSha256(data) of the render input. */
  dataSha256: string;
  /**
   * Stage 3b (required for the 3b kinds): what the document was generated for — the document_jobs source, e.g.
   * { type: 'payment', id }. One document per (kind, source) (generated_documents_one_per_source).
   */
  source?: { type: string; id: string } | null;
}
