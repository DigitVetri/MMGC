// H (3b integration): every 3b document kind the tracks write to the document_jobs outbox gets its generator in A's
// runner (document-jobs.ts registerDocumentGenerator). Each track wrote its data + render; this file only adapts them to
// the runner's GeneratedDocument (the runner stores the PDF and marks the job done — one storage path):
//   B  TOPUP_ADDENDUM (loan_event), LOAN_AGREEMENT of a renewed loan (source 'loan')
//   C  CLOSURE_SLIP / PART_RELEASE_SLIP (loan_event)
//   D  PURCHASE_CONSENT / PURCHASE_SLIP (gold_purchase) — FINAL template required (Q4 pattern)
//   E  FORECLOSURE_QUOTE (loan_foreclosure_quote)
// A's PAYMENT_RECEIPT is registered in document-jobs.ts. Loaded by the package index, so the worker and the web share it.
import { customers, eq } from '@mmgc/db';
import {
  NO_FINAL_PURCHASE_TEMPLATE_MESSAGE, currentTemplate, finalPurchaseTemplate, loadBranding, renderClosureSlip, renderDataSha256, renderForeclosureQuote,
  renderPurchaseConsent, type StoreGeneratedPdfInput,
} from '@mmgc/pdf';
import { ValidationError } from '@mmgc/platform';
import { closingDocumentData } from './closing-documents';
import { registerDocumentGenerator, type GeneratedDocument } from './document-jobs';
import { foreclosureQuoteDocumentData } from './emi-loans';
import { purchaseDocumentData } from './purchase';
import { TRACK_B_DOCUMENT_GENERATORS } from './topup-renewal-documents';

const fromStored = (s: StoreGeneratedPdfInput): GeneratedDocument => ({
  bytes: s.bytes, isDraft: s.isDraft, templateVersionId: s.templateVersionId ?? null, dataSha256: s.dataSha256, filedBy: null,
});

const languageOf = async (db: Parameters<typeof closingDocumentData>[0], customerId: string): Promise<'en' | 'ta'> => {
  const [c] = await db.select({ language: customers.preferredLanguage }).from(customers).where(eq(customers.id, customerId));
  return c?.language === 'ta' ? 'ta' : 'en';
};

// B
registerDocumentGenerator('TOPUP_ADDENDUM', async (db, job) => fromStored(await TRACK_B_DOCUMENT_GENERATORS.TOPUP_ADDENDUM(db, job)));
registerDocumentGenerator('LOAN_AGREEMENT', async (db, job) => {
  // 3a's booked loans keep loan_document_jobs; only a renewed loan's agreement comes through this outbox.
  if (job.sourceType !== 'loan') throw new ValidationError('This agreement job is not a renewed loan’s.');
  return fromStored(await TRACK_B_DOCUMENT_GENERATORS.LOAN_AGREEMENT(db, job));
});

// C — the MD's latest FINAL slip wording in the customer's language when there is one, else the fixed layout.
for (const kind of ['CLOSURE_SLIP', 'PART_RELEASE_SLIP'] as const) {
  registerDocumentGenerator(kind, async (db, job) => {
    const data = await closingDocumentData(db, job);
    const language = await languageOf(db, job.customerId);
    const t = await currentTemplate(db, kind, language);
    const final = t && !t.isDraft ? t : null;
    const bytes = await renderClosureSlip(data, final, { language, draft: false, branding: await loadBranding(db) });
    return { bytes, isDraft: false, templateVersionId: final?.id ?? null, dataSha256: renderDataSha256({ data, templateVersionId: final?.id ?? null }), filedBy: null };
  });
}

// D — a fresh-gold purchase has no loan: the document is filed under the purchase's creator.
for (const kind of ['PURCHASE_CONSENT', 'PURCHASE_SLIP'] as const) {
  registerDocumentGenerator(kind, async (db, job) => {
    const d = await purchaseDocumentData(db, job.sourceId, kind);
    const template = await finalPurchaseTemplate(db, kind, d.language);
    if (!template) throw new ValidationError(NO_FINAL_PURCHASE_TEMPLATE_MESSAGE[kind]);
    const bytes = await renderPurchaseConsent(d.data, template, { language: template.language, draft: false, branding: await loadBranding(db) });
    return { bytes, isDraft: false, templateVersionId: template.id, dataSha256: renderDataSha256(d.data), filedBy: d.loanId ? null : d.createdBy };
  });
}

// E
registerDocumentGenerator('FORECLOSURE_QUOTE', async (db, job) => {
  const data = await foreclosureQuoteDocumentData(db, job);
  const language = await languageOf(db, job.customerId);
  const bytes = await renderForeclosureQuote(data, null, { language, draft: false, branding: await loadBranding(db) });
  return { bytes, isDraft: false, templateVersionId: null, dataSha256: renderDataSha256(data), filedBy: null };
});
