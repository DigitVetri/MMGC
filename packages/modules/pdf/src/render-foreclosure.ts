// Owner: 3b track E. The EMI foreclosure quote (fixed layout). Replace the bodies, keep the signatures
// (s3b-contracts-report.md appendix). The data interface is the track's own (extend it; nothing else reads it).
import { notImplemented3b } from '@mmgc/domain';
import type { RenderOptions, TemplateVersionRow } from './types';

/** What the renderer needs (track E fills this in; amounts bigint paise, dates YYYY-MM-DD shown as "1 Dec 2026"). */
export interface ForeclosureQuoteData {
  kind: 'FORECLOSURE_QUOTE';
  /** The source row the document is for (document_jobs source). */
  source: { type: string; id: string };
}

/** Renders the document; `template` is the MD's FINAL version for the MD-worded kinds (null for a fixed layout). */
export async function renderForeclosureQuote(_data: ForeclosureQuoteData, _template: TemplateVersionRow | null, _opts: RenderOptions): Promise<Uint8Array> {
  return notImplemented3b('e', 'renderForeclosureQuote');
}

/** templates.manage preview: renders unsaved wording with clearly fake sample data (always DRAFT). */
export async function previewForeclosureQuote(_template: TemplateVersionRow, _opts: RenderOptions): Promise<Uint8Array> {
  return notImplemented3b('e', 'previewForeclosureQuote');
}
