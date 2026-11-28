import type { CustomerLanguage, PayoutMode, PurityTestMethod, TemplateKind } from '@mmgc/domain';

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
  loan: { subHead: string; loanDate: string; principalPaise: bigint; schemeName: string; interestRateText: string; tenureText: string };
  gold: { jewels: PdfJewelLine[]; totalNetMg: number; metalValuePaise: bigint; goldRateDate: string };
}

export interface AppraisalSlipData {
  branchName: string;
  appraisalId: string;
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
  loanId: string;
  kind: TemplateKind;
  bytes: Uint8Array;
  /** Required for LOAN_AGREEMENT. */
  templateVersionId?: string | null;
  isDraft: boolean;
  appraisalId?: string | null;
  payoutId?: string | null;
  /** renderDataSha256(data) of the render input. */
  dataSha256: string;
}
