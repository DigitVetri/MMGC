import { createHash } from 'node:crypto';
import type { DbOrTx } from '@mmgc/db';
import { notImplemented3a } from '@mmgc/domain';
import type { Actor } from '@mmgc/platform';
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

/**
 * Owner: track E. Stores the PDF (putObject to filesBucket() at generatedDocumentS3Key), inserts the documents row
 * (type = kind, category per DOCUMENT_TYPE_CATEGORY, loan_id, mime application/pdf, sha256) and the
 * generated_documents link, customer event LOAN_DOCUMENT_GENERATED. Inside the caller's transaction for the rows.
 */
export async function storeGeneratedPdf(_db: DbOrTx, _actor: Actor | null, _input: StoreGeneratedPdfInput): Promise<{ documentId: string }> {
  return notImplemented3a('E', 'storeGeneratedPdf');
}
