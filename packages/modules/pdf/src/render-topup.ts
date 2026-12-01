// Owner: 3b track B. The top-up agreement addendum (from a FINAL TOPUP_ADDENDUM template — refused without one, as Q4). Replace the bodies, keep the signatures
// (s3b-contracts-report.md appendix). The data interface is the track's own (extend it; nothing else reads it).
import { notImplemented3b } from '@mmgc/domain';
import type { RenderOptions, TemplateVersionRow } from './types';

/** What the renderer needs (track B fills this in; amounts bigint paise, dates YYYY-MM-DD shown as "1 Dec 2026"). */
export interface TopUpAddendumData {
  kind: 'TOPUP_ADDENDUM';
  /** The source row the document is for (document_jobs source). */
  source: { type: string; id: string };
}

/** Renders the document; `template` is the MD's FINAL version for the MD-worded kinds (null for a fixed layout). */
export async function renderTopUpAddendum(_data: TopUpAddendumData, _template: TemplateVersionRow | null, _opts: RenderOptions): Promise<Uint8Array> {
  return notImplemented3b('b', 'renderTopUpAddendum');
}

/** templates.manage preview: renders unsaved wording with clearly fake sample data (always DRAFT). */
export async function previewTopUpAddendum(_template: TemplateVersionRow, _opts: RenderOptions): Promise<Uint8Array> {
  return notImplemented3b('b', 'previewTopUpAddendum');
}
