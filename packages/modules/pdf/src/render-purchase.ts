// Owner: 3b track D. The purchase consent form and purchase slip (MD wording). Replace the bodies, keep the signatures
// (s3b-contracts-report.md appendix). The data interface is the track's own (extend it; nothing else reads it).
import { notImplemented3b } from '@mmgc/domain';
import type { RenderOptions, TemplateVersionRow } from './types';

/** What the renderer needs (track D fills this in; amounts bigint paise, dates YYYY-MM-DD shown as "1 Dec 2026"). */
export interface PurchaseConsentData {
  kind: 'PURCHASE_CONSENT' | 'PURCHASE_SLIP';
  /** The source row the document is for (document_jobs source). */
  source: { type: string; id: string };
}

/** Renders the document; `template` is the MD's FINAL version for the MD-worded kinds (null for a fixed layout). */
export async function renderPurchaseConsent(_data: PurchaseConsentData, _template: TemplateVersionRow | null, _opts: RenderOptions): Promise<Uint8Array> {
  return notImplemented3b('d', 'renderPurchaseConsent');
}

/** templates.manage preview: renders unsaved wording with clearly fake sample data (always DRAFT). */
export async function previewPurchaseConsent(_template: TemplateVersionRow, _opts: RenderOptions): Promise<Uint8Array> {
  return notImplemented3b('d', 'previewPurchaseConsent');
}
