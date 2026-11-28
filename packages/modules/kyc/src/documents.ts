// Owner: T3 (Documents & checklist). Storage keys and the file-type allowlist are shared contract (implemented).
import type { S3Client } from '@aws-sdk/client-s3';
import type { AiProvider, DocumentSchemaName, ExtractedField } from '@mmgc/ai';
import type { Db, DbOrTx } from '@mmgc/db';
import type { DocumentCategory, DocumentSource, DocumentType, VerificationStatus } from '@mmgc/domain';
import type { Actor } from '@mmgc/platform';
import { notImplemented } from './not-implemented';

/** Files accepted for documents (≤ 10 MB each). */
export const DOCUMENT_MIME_TYPES = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'application/pdf': 'pdf',
} as const;
export type DocumentMime = keyof typeof DOCUMENT_MIME_TYPES;
export const DOCUMENT_MAX_BYTES = 10 * 1024 * 1024;
export const isDocumentMime = (m: string): m is DocumentMime => Object.hasOwn(DOCUMENT_MIME_TYPES, m);

/** S3 key for a customer document: always under the vault/ prefix (spec §2.2). */
export function documentS3Key(customerId: string, documentId: string, mime: DocumentMime): string {
  return `vault/customers/${customerId}/${documentId}.${DOCUMENT_MIME_TYPES[mime]}`;
}

/** Which AI document schema reads a document type (null = AI cannot read it). */
export const AI_SCHEMA_FOR_TYPE: Partial<Record<DocumentType, DocumentSchemaName>> = {
  AADHAAR: 'AADHAAR_CARD', PAN: 'PAN_CARD', PASSBOOK: 'PASSBOOK', CHEQUE: 'CHEQUE',
};

export interface UploadDocumentInput {
  customerId: string;
  type: DocumentType;
  /** Defaults to DOCUMENT_TYPE_CATEGORY[type]. */
  category?: DocumentCategory;
  file: { bytes: Uint8Array; mime: string; name?: string | null };
  /** Fields already known (QR or typed) — never full Aadhaar/PAN/account numbers (those go to the vault). */
  extracted?: Record<string, string | null> | null;
  confidence?: Record<string, number> | null;
  source?: DocumentSource;
  /** YYYY-MM-DD */
  expiryDate?: string | null;
}

export interface DocumentRow {
  id: string;
  customerId: string;
  type: DocumentType;
  category: DocumentCategory;
  version: number;
  supersededAt: Date | null;
  mime: string;
  sizeBytes: number;
  originalName: string | null;
  source: DocumentSource;
  extracted: Record<string, string | null> | null;
  confidence: Record<string, number> | null;
  fieldsConfirmed: boolean;
  verificationStatus: VerificationStatus;
  verifiedByName: string | null;
  verifiedAt: Date | null;
  rejectionReason: string | null;
  expiryDate: string | null;
  uploadedByName: string;
  uploadedAt: Date;
}

/**
 * documents.upload: stores the file (vault/ prefix, SSE), supersedes the current document of the same type,
 * DOCUMENT_UPLOADED event, audit 'document.uploaded'. Returns the new id and version.
 */
export async function uploadCustomerDocument(
  _db: Db, _s3: S3Client, _actor: Actor, _input: UploadDocumentInput,
): Promise<{ documentId: string; version: number }> {
  return notImplemented('T3', 'uploadCustomerDocument');
}

export async function listCustomerDocuments(
  _db: DbOrTx, _actor: Actor, _customerId: string, _opts?: { includeSuperseded?: boolean },
): Promise<DocumentRow[]> {
  return notImplemented('T3', 'listCustomerDocuments');
}

/** Bytes for viewing (customers.view, branch-scoped); audited 'document.viewed' for identity documents. */
export async function getDocumentFile(_db: Db, _s3: S3Client, _actor: Actor, _documentId: string): Promise<{ bytes: Uint8Array; mime: string; name: string }> {
  return notImplemented('T3', 'getDocumentFile');
}

/**
 * AI reader (only when `ai` is non-null): returns suggestions; nothing is saved. Low-confidence fields are flagged
 * in the UI; a person confirms every field with confirmDocumentFields.
 */
export async function readDocumentWithAi(
  _db: Db, _s3: S3Client, _ai: AiProvider, _actor: Actor, _documentId: string,
): Promise<{ fields: Record<string, ExtractedField> }> {
  return notImplemented('T3', 'readDocumentWithAi');
}

/** Saves person-confirmed fields (source stays as read: AI/QR/MANUAL) and records who confirmed. */
export async function confirmDocumentFields(_db: Db, _actor: Actor, _documentId: string, _fields: Record<string, string | null>): Promise<void> {
  return notImplemented('T3', 'confirmDocumentFields');
}

/** documents.verify (COMPLIANCE): VERIFIED, or REJECTED with a reason. Events + audit. */
export async function verifyDocument(
  _db: Db, _actor: Actor, _documentId: string, _input: { decision: 'VERIFIED' | 'REJECTED'; reason?: string },
): Promise<void> {
  return notImplemented('T3', 'verifyDocument');
}

/** Name/DOB mismatches across a customer's documents -> 'documents.mismatch' item for COMPLIANCE (dedupe per customer). */
export async function checkDocumentMismatches(_db: DbOrTx, _customerId: string): Promise<{ mismatches: string[] }> {
  return notImplemented('T3', 'checkDocumentMismatches');
}

/** Worker: documents expiring within 30 days -> 'documents.expiry' items, once per document. Returns how many. */
export async function raiseDocumentExpiryAlerts(_db: DbOrTx, _today: string): Promise<number> {
  return notImplemented('T3', 'raiseDocumentExpiryAlerts');
}

/** documents.auditPack: zip of every current + superseded document with an index CSV; audited 'document.auditPack'. */
export async function buildAuditPack(_db: Db, _s3: S3Client, _actor: Actor, _customerId: string): Promise<{ filename: string; bytes: Uint8Array }> {
  return notImplemented('T3', 'buildAuditPack');
}
