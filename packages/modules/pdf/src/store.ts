import { createHash, randomUUID } from 'node:crypto';
import { customerEvents, documents, eq, generatedDocuments, loans, type DbOrTx } from '@mmgc/db';
import { DOCUMENT_TYPE_CATEGORY, TEMPLATE_KINDS, type TemplateKind } from '@mmgc/domain';
import {
  ValidationError, filesBucket, filesS3, putObject, recordAudit, toAuditJson, type Actor,
} from '@mmgc/platform';
import type { StoreGeneratedPdfInput } from './types';

/** Implemented (contracts): S3 key of a generated PDF, under the vault prefix like other customer documents. */
export const generatedDocumentS3Key = (customerId: string, documentId: string): string => `vault/customers/${customerId}/generated/${documentId}.pdf`;

/** Implemented (contracts): JSON with sorted keys, bigint → decimal string, Date → ISO, Uint8Array → sha256 hex. */
export function canonicalJson(value: unknown): string {
  const norm = (v: unknown): unknown => {
    if (typeof v === 'bigint') return v.toString();
    if (v instanceof Date) return v.toISOString();
    if (v instanceof Uint8Array) return `sha256:${createHash('sha256').update(v).digest('hex')}`;
    if (Array.isArray(v)) return v.map(norm);
    if (v && typeof v === 'object') {
      return Object.fromEntries(Object.keys(v).sort().map((k) => [k, norm((v as Record<string, unknown>)[k])]));
    }
    return v;
  };
  return JSON.stringify(norm(value));
}

/** Implemented (contracts): generated_documents.data_sha256 of a render input. */
export const renderDataSha256 = (data: unknown): string => createHash('sha256').update(canonicalJson(data)).digest('hex');


const FILE_LABEL: Record<TemplateKind, string> = {
  LOAN_AGREEMENT: 'loan-agreement', APPRAISAL_SLIP: 'appraisal-slip', PAYOUT_RECEIPT: 'payout-receipt',
  // Stage 3b
  PAYMENT_RECEIPT: 'receipt', CLOSURE_SLIP: 'closure-slip', TOPUP_ADDENDUM: 'top-up-addendum', PURCHASE_CONSENT: 'purchase-consent-form',
  PURCHASE_SLIP: 'purchase-slip', PART_RELEASE_SLIP: 'part-release-slip', FORECLOSURE_QUOTE: 'foreclosure-quote',
  // Stage 5 (renderers: A undertaking + authority letter, B acknowledgement, D funded-takeover papers)
  TAKEOVER_UNDERTAKING: 'takeover-undertaking', LENDER_AUTHORITY_LETTER: 'lender-authority-letter', TAKEOVER_ACK: 'takeover-acknowledgement',
  FUNDED_TAKEOVER_AGREEMENT: 'funded-takeover-agreement', NEW_LENDER_COMMITMENT: 'new-lender-commitment',
};
/** The 3a kinds are one current per loan; every other (3b) kind records its source instead. */
const ONE_PER_LOAN_KINDS: readonly TemplateKind[] = ['LOAN_AGREEMENT', 'APPRAISAL_SLIP', 'PAYOUT_RECEIPT'];

/**
 * Owner: track E. Stores the PDF (putObject to filesBucket() at generatedDocumentS3Key), inserts the documents row
 * (type = kind, category per DOCUMENT_TYPE_CATEGORY, loan_id, mime application/pdf, sha256) and the
 * generated_documents link, customer event LOAN_DOCUMENT_GENERATED. Inside the caller's transaction for the rows.
 *
 * The object is written first (a key under a fresh document id), so a rolled-back caller leaves at most an
 * unreferenced object, never a row without its file. documents.uploaded_by is NOT NULL: a system call (actor null)
 * records the staff member who booked the loan (loans.created_by).
 */
export async function storeGeneratedPdf(db: DbOrTx, actor: Actor | null, input: StoreGeneratedPdfInput): Promise<{ documentId: string }> {
  await loanForPdf(db, actor, input); // refuse a wrong loan before anything is written
  return recordGeneratedPdf(db, actor, await putGeneratedPdf(input));
}

async function loanForPdf(db: DbOrTx, actor: Actor | null, input: StoreGeneratedPdfInput) {
  if (input.loanId === null) {
    // Stage 3b: a document without a loan (fresh-gold purchase) is filed under the person who made it.
    if (!actor) throw new ValidationError('A document without a loan needs the person who made it.');
    return { subHead: input.source?.type ?? 'document', uploadedBy: actor.staffId };
  }
  const [loan] = await db.select({ customerId: loans.customerId, subHead: loans.subHead, createdBy: loans.createdBy }).from(loans).where(eq(loans.id, input.loanId));
  if (!loan || loan.customerId !== input.customerId) throw new ValidationError('This loan was not found for this customer.');
  const uploadedBy = actor?.staffId ?? loan.createdBy;
  if (!uploadedBy) throw new ValidationError('This loan has no staff member on record to file its documents under.');
  return { subHead: loan.subHead, uploadedBy };
}

/** A generated PDF already written to storage, waiting for its rows (recordGeneratedPdf). */
export interface StoredPdfObject {
  input: StoreGeneratedPdfInput;
  documentId: string;
  s3Key: string;
  sha256: string;
}

/**
 * Checks the input and writes the PDF to storage under a fresh document id — no database work, so callers can write
 * every object before their first audit row (the company-wide audit-chain lock is then never held during storage I/O).
 */
export async function putGeneratedPdf(input: StoreGeneratedPdfInput): Promise<StoredPdfObject> {
  if (!(TEMPLATE_KINDS as readonly string[]).includes(input.kind)) throw new ValidationError('Unknown document kind.');
  if (!/^[0-9a-f]{64}$/.test(input.dataSha256)) throw new ValidationError('The document data hash is not valid.');
  if (input.bytes.length === 0 || Buffer.from(input.bytes.slice(0, 5)).toString('latin1') !== '%PDF-') {
    throw new ValidationError('The generated document is not a PDF.');
  }
  if (input.kind === 'LOAN_AGREEMENT' && !input.templateVersionId) throw new ValidationError('A loan agreement records its template version.');
  if (input.kind === 'APPRAISAL_SLIP' && !input.appraisalId) throw new ValidationError('An appraisal slip records its appraisal.');
  if (input.kind === 'PAYOUT_RECEIPT' && !input.payoutId) throw new ValidationError('A payout receipt records its payout.');
  if (ONE_PER_LOAN_KINDS.includes(input.kind) ? !input.loanId : !input.source) {
    throw new ValidationError(ONE_PER_LOAN_KINDS.includes(input.kind) ? 'A loan document records its loan.' : 'This document records what it was made for.');
  }
  const documentId = randomUUID();
  const s3Key = generatedDocumentS3Key(input.customerId, documentId);
  const sha256 = createHash('sha256').update(input.bytes).digest('hex');
  await putObject(await filesS3(), filesBucket(), s3Key, input.bytes, 'application/pdf');
  return { input, documentId, s3Key, sha256 };
}

/** The rows of a stored PDF (documents, generated_documents, customer event), audit row last. Database work only. */
export async function recordGeneratedPdf(db: DbOrTx, actor: Actor | null, stored: StoredPdfObject): Promise<{ documentId: string }> {
  const { input, documentId, s3Key, sha256 } = stored;
  const loan = await loanForPdf(db, actor, input);
  const uploadedBy = loan.uploadedBy;

  await db.transaction(async (tx) => {
    await tx.insert(documents).values({
      id: documentId, customerId: input.customerId, loanId: input.loanId, type: input.kind, category: DOCUMENT_TYPE_CATEGORY[input.kind],
      s3Key, sha256, mime: 'application/pdf', sizeBytes: input.bytes.length,
      originalName: `${FILE_LABEL[input.kind]}-${loan.subHead.replace(/[^A-Za-z0-9_-]+/g, '-')}.pdf`, uploadedBy,
    });
    await tx.insert(generatedDocuments).values({
      documentId, kind: input.kind, templateVersionId: input.templateVersionId ?? null, isDraft: input.isDraft,
      appraisalId: input.appraisalId ?? null, payoutId: input.payoutId ?? null, dataSha256: input.dataSha256, generatedBy: actor?.staffId ?? null,
      sourceType: input.source?.type ?? null, sourceId: input.source?.id ?? null,
    });
    const summary = { kind: input.kind, loanSubHead: loan.subHead, draft: input.isDraft };
    await tx.insert(customerEvents).values({
      customerId: input.customerId, kind: 'LOAN_DOCUMENT_GENERATED', actorStaffId: actor?.staffId ?? null, entityType: 'document', entityId: documentId,
      summary: toAuditJson(summary) as Record<string, unknown>,
    });
    await recordAudit(tx, {
      actorStaffId: actor?.staffId ?? null, action: 'document.generated', entityType: 'document', entityId: documentId, ip: actor?.ip ?? null,
      after: { ...summary, loanId: input.loanId, sha256, sizeBytes: input.bytes.length, templateVersionId: input.templateVersionId ?? null },
    });
  });
  return { documentId };
}
