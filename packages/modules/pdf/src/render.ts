// Owner: 3a track E (PDFs + templates). Server-side renderers (React-PDF or HTML→PDF — track E chooses and adds the
// dependency). Pure: data in, PDF bytes out. Replace the bodies, keep the signatures.
import { notImplemented3a } from '@mmgc/domain';
import type { AgreementData, AppraisalSlipData, ReceiptData, RenderOptions, TemplateVersionRow } from './types';

/** Loan agreement from a template version (fills {{placeholders}}; DRAFT watermark when template.isDraft or opts.draft). */
export async function renderAgreement(_data: AgreementData, _template: TemplateVersionRow, _opts: RenderOptions): Promise<Uint8Array> {
  return notImplemented3a('E', 'renderAgreement');
}

/** Appraisal slip: jewels, weights, purity, photo thumbnails, value, LTV. */
export async function renderAppraisalSlip(_data: AppraisalSlipData, _opts: RenderOptions): Promise<Uint8Array> {
  return notImplemented3a('E', 'renderAppraisalSlip');
}

/** Payout receipt. */
export async function renderReceipt(_data: ReceiptData, _opts: RenderOptions): Promise<Uint8Array> {
  return notImplemented3a('E', 'renderReceipt');
}
