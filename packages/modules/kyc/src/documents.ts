// Owner: T3 (Documents & checklist). Storage keys and the file-type allowlist are shared contract (implemented).
import { createHash, randomUUID } from 'node:crypto';
import type { S3Client } from '@aws-sdk/client-s3';
import { zipSync, strToU8, type Zippable } from 'fflate';
import { AiError, DOCUMENT_SCHEMAS, type AiProvider, type DocumentSchemaName, type ExtractedField } from '@mmgc/ai';
import {
  alias, and, asc, customers, desc, documents, eq, isNull, isUniqueViolation, kycSecrets, lte, isNotNull, sql, staff, type Db, type DbOrTx,
} from '@mmgc/db';
import {
  DOCUMENT_CATEGORIES, DOCUMENT_SOURCES, DOCUMENT_TYPES, DOCUMENT_TYPE_CATEGORY, addDays, isIsoDate, isUuid, todayIST,
  type DocumentCategory, type DocumentSource, type DocumentType, type VerificationStatus,
} from '@mmgc/domain';
import {
  ConflictError, DomainError, NotFoundError, TwoPersonViolation, ValidationError, assertCan, completeActionItemsByDedupeKey,
  createActionItem, deleteObjects, filesBucket, getObjectBytes, lookupHash, parseInput, putObject, recordAudit, type Actor,
} from '@mmgc/platform';
import { getCustomerRef, recordCustomerEvent, storeKycSecret } from '@mmgc/customers';
import { z } from 'zod';
import { markChecklistForUpload } from './checklist';
import { fileLooksLike, findMismatches, maskExtractedForStorage, prepareConfirmedFields, safeFileName } from './document-fields';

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

/** In-app page that shows a customer's documents (the Customer 360 documents view). */
export const documentsHref = (cid: string) => `/customers/${cid}/documents`;

const expiryKey = (documentId: string) => `documents.expiry:${documentId}`;
const rejectedKey = (documentId: string) => `documents.rejected:${documentId}`;
const mismatchKey = (customerId: string) => `documents.mismatch:${customerId}`;

const fieldMap = z.record(z.string().regex(/^[a-zA-Z][a-zA-Z0-9]{0,39}$/), z.string().max(300).nullable())
  .refine((r) => Object.keys(r).length <= 20, { message: 'Too many fields.' });

const uploadSchema = z.object({
  customerId: z.string().min(1),
  type: z.enum(DOCUMENT_TYPES, { message: 'Choose the document type.' }),
  category: z.enum(DOCUMENT_CATEGORIES).optional(),
  file: z.object({
    bytes: z.instanceof(Uint8Array, { message: 'Choose a file to upload.' }),
    mime: z.string(),
    name: z.string().max(500).nullish(),
  }),
  extracted: fieldMap.nullish(),
  confidence: z.record(z.string(), z.number().min(0).max(1)).nullish(),
  source: z.enum(DOCUMENT_SOURCES).optional(),
  expiryDate: z.string().refine(isIsoDate, { message: 'Enter the expiry date as a real date.' }).nullish(),
});

/** Throws ValidationError unless the file is an allowed type, not empty, ≤ 10 MB and really is what it claims. */
function assertFileOk(file: { bytes: Uint8Array; mime: string }): DocumentMime {
  if (!isDocumentMime(file.mime)) throw new ValidationError('Upload a photo (JPEG, PNG, WebP) or a PDF.', { file: 'Upload a photo (JPEG, PNG, WebP) or a PDF.' });
  if (file.bytes.byteLength === 0) throw new ValidationError('The file is empty. Choose the file again.', { file: 'The file is empty.' });
  if (file.bytes.byteLength > DOCUMENT_MAX_BYTES) {
    throw new ValidationError('The file is larger than 10 MB. Take the photo again at a lower size.', { file: 'The file is larger than 10 MB.' });
  }
  if (!fileLooksLike(file.bytes, file.mime)) {
    throw new ValidationError('The file does not look like a photo or PDF. Choose the file again.', { file: 'The file does not look like a photo or PDF.' });
  }
  return file.mime;
}

const sha256Hex = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

/**
 * documents.upload: stores the file (vault/ prefix, SSE), supersedes the current document of the same type,
 * DOCUMENT_UPLOADED event, audit 'document.uploaded'. Returns the new id and version.
 */
export async function uploadCustomerDocument(
  db: Db, s3: S3Client, actor: Actor, input: UploadDocumentInput,
): Promise<{ documentId: string; version: number }> {
  assertCan(actor, 'documents.upload');
  const p = parseInput(uploadSchema, input);
  const ref = await getCustomerRef(db, actor, p.customerId, 'documents.upload');
  const mime = assertFileOk(p.file);
  const documentId = randomUUID();
  const key = documentS3Key(ref.id, documentId, mime);
  const sha256 = sha256Hex(p.file.bytes);
  const extracted = p.extracted && Object.keys(p.extracted).length ? maskExtractedForStorage(p.extracted) : null;
  const source = p.source ?? 'MANUAL';
  const bucket = filesBucket();
  await putObject(s3, bucket, key, p.file.bytes, mime);
  try {
    return await db.transaction(async (tx) => {
      let previous: { id: string; version: number } | undefined;
      if (p.type !== 'OTHER') {
        [previous] = await tx
          .select({ id: documents.id, version: documents.version })
          .from(documents)
          .where(and(eq(documents.customerId, ref.id), eq(documents.type, p.type), isNull(documents.supersededAt), isNull(documents.loanId)))
          .for('update');
        if (previous) await tx.update(documents).set({ supersededAt: sql`now()` }).where(eq(documents.id, previous.id));
      }
      const version = previous ? previous.version + 1 : 1;
      // Fields typed by a person (or read from the signed QR) at upload are confirmed by them; AI-read fields never are.
      const confirmed = extracted && source !== 'AI';
      await tx.insert(documents).values({
        id: documentId,
        customerId: ref.id,
        type: p.type,
        category: p.category ?? DOCUMENT_TYPE_CATEGORY[p.type],
        version,
        supersedesId: previous?.id ?? null,
        s3Key: key,
        sha256,
        mime,
        sizeBytes: p.file.bytes.byteLength,
        originalName: safeFileName(p.file.name),
        extracted,
        confidence: p.confidence ?? null,
        source,
        fieldsConfirmedBy: confirmed ? actor.staffId : null,
        fieldsConfirmedAt: confirmed ? sql`now()` : null,
        expiryDate: p.expiryDate ?? null,
        uploadedBy: actor.staffId,
      });
      if (previous) {
        await completeActionItemsByDedupeKey(tx, expiryKey(previous.id), actor.staffId);
        await completeActionItemsByDedupeKey(tx, rejectedKey(previous.id), actor.staffId);
        await recordCustomerEvent(tx, {
          customerId: ref.id, kind: 'DOCUMENT_SUPERSEDED', actorStaffId: actor.staffId, entityType: 'document', entityId: previous.id,
          summary: { type: p.type, version: previous.version, supersededBy: documentId },
        });
      }
      await markChecklistForUpload(tx, actor, ref.id, p.type);
      await checkDocumentMismatches(tx, ref.id);
      await recordCustomerEvent(tx, {
        customerId: ref.id, kind: 'DOCUMENT_UPLOADED', actorStaffId: actor.staffId, entityType: 'document', entityId: documentId,
        summary: { type: p.type, version },
      });
      await recordAudit(tx, {
        actorStaffId: actor.staffId, action: 'document.uploaded', entityType: 'document', entityId: documentId,
        after: {
          customerId: ref.id, type: p.type, category: p.category ?? DOCUMENT_TYPE_CATEGORY[p.type], version, supersedesId: previous?.id ?? null,
          mime, sizeBytes: p.file.bytes.byteLength, sha256, source, expiryDate: p.expiryDate ?? null,
        },
        ip: actor.ip,
      });
      return { documentId, version };
    });
  } catch (e) {
    await deleteObjects(s3, bucket, [key]).catch(() => undefined);
    if (isUniqueViolation(e)) throw new ConflictError('Another upload of this document finished at the same moment. Reload and check the latest version.');
    throw e;
  }
}

const uploader = alias(staff, 'uploader');
const verifier = alias(staff, 'verifier');

export async function listCustomerDocuments(
  db: DbOrTx, actor: Actor, customerId: string, opts: { includeSuperseded?: boolean } = {},
): Promise<DocumentRow[]> {
  const ref = await getCustomerRef(db, actor, customerId, 'customers.view');
  const rows = await db
    .select({
      id: documents.id, customerId: documents.customerId, type: documents.type, category: documents.category, version: documents.version,
      supersededAt: documents.supersededAt, mime: documents.mime, sizeBytes: documents.sizeBytes, originalName: documents.originalName,
      source: documents.source, extracted: documents.extracted, confidence: documents.confidence, fieldsConfirmedAt: documents.fieldsConfirmedAt,
      verificationStatus: documents.verificationStatus, verifiedByName: verifier.name, verifiedAt: documents.verifiedAt,
      rejectionReason: documents.rejectionReason, expiryDate: documents.expiryDate, uploadedByName: uploader.name, uploadedAt: documents.uploadedAt,
    })
    .from(documents)
    .innerJoin(uploader, eq(uploader.id, documents.uploadedBy))
    .leftJoin(verifier, eq(verifier.id, documents.verifiedBy))
    .where(and(eq(documents.customerId, ref.id), isNull(documents.loanId), opts.includeSuperseded ? undefined : isNull(documents.supersededAt)))
    .orderBy(asc(documents.type), desc(documents.version), desc(documents.uploadedAt));
  return rows.map(({ fieldsConfirmedAt, ...r }) => ({
    ...r,
    extracted: (r.extracted as Record<string, string | null> | null) ?? null,
    confidence: (r.confidence as Record<string, number> | null) ?? null,
    fieldsConfirmed: fieldsConfirmedAt !== null,
  }));
}

/** The document row if it exists and its customer is in the actor's scope for `perm` (NotFound otherwise). */
async function loadDocument(db: DbOrTx, actor: Actor, documentId: string, perm: 'customers.view' | 'documents.upload' | 'documents.verify') {
  assertCan(actor, perm);
  if (!isUuid(documentId)) throw new NotFoundError('This document was not found.');
  const [doc] = await db.select().from(documents).where(eq(documents.id, documentId));
  if (!doc) throw new NotFoundError('This document was not found.');
  try {
    const ref = await getCustomerRef(db, actor, doc.customerId, perm);
    return { doc, ref };
  } catch (e) {
    if (e instanceof NotFoundError) throw new NotFoundError('This document was not found.');
    throw e;
  }
}

const downloadName = (d: { originalName: string | null; type: DocumentType; version: number; mime: string }) =>
  d.originalName ?? `${d.type}-v${d.version}.${DOCUMENT_MIME_TYPES[d.mime as DocumentMime] ?? 'bin'}`;

/** Bytes for viewing (customers.view, branch-scoped); audited 'document.viewed' for identity documents. */
export async function getDocumentFile(db: Db, s3: S3Client, actor: Actor, documentId: string): Promise<{ bytes: Uint8Array; mime: string; name: string }> {
  const { doc } = await loadDocument(db, actor, documentId, 'customers.view');
  const bytes = await getObjectBytes(s3, filesBucket(), doc.s3Key);
  if (doc.category === 'IDENTITY') {
    await recordAudit(db, {
      actorStaffId: actor.staffId, action: 'document.viewed', entityType: 'document', entityId: doc.id,
      after: { customerId: doc.customerId, type: doc.type, version: doc.version }, ip: actor.ip,
    });
  }
  return { bytes, mime: doc.mime, name: downloadName(doc) };
}

/**
 * AI reader (only when `ai` is non-null): returns suggestions; nothing is saved. Low-confidence fields are flagged
 * in the UI; a person confirms every field with confirmDocumentFields.
 * The document is marked as AI-read (source AI) with the per-field confidence; no read value is stored.
 */
export async function readDocumentWithAi(
  db: Db, s3: S3Client, ai: AiProvider, actor: Actor, documentId: string,
): Promise<{ fields: Record<string, ExtractedField> }> {
  const { doc } = await loadDocument(db, actor, documentId, 'documents.upload');
  const schemaName = AI_SCHEMA_FOR_TYPE[doc.type];
  if (!schemaName) throw new ValidationError('This kind of document cannot be read automatically. Enter the details by hand.');
  if (doc.supersededAt) throw new ConflictError('A newer version of this document was uploaded. Open the latest version.');
  const bytes = await getObjectBytes(s3, filesBucket(), doc.s3Key);
  let result;
  try {
    result = await ai.extractDocument(
      { purpose: 'DOCUMENT_UPLOAD', schemaName, images: [{ mediaType: doc.mime as DocumentMime, dataBase64: Buffer.from(bytes).toString('base64') }] },
      { actorStaffId: actor.staffId, entityType: 'document', entityId: doc.id },
    );
  } catch (e) {
    if (e instanceof DomainError) throw e;
    throw new AiError();
  }
  const fields: Record<string, ExtractedField> = {};
  for (const f of DOCUMENT_SCHEMAS[schemaName].fields) {
    const got = result.fields[f];
    const value = typeof got?.value === 'string' && got.value.trim() ? got.value.trim().slice(0, 300) : null;
    const c = typeof got?.confidence === 'number' && Number.isFinite(got.confidence) ? Math.min(1, Math.max(0, got.confidence)) : 0;
    fields[f] = { value, confidence: value === null ? 0 : c };
  }
  const confidence = Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, v.confidence]));
  await db.update(documents).set({ source: 'AI', confidence }).where(eq(documents.id, doc.id));
  return { fields };
}

/**
 * Saves person-confirmed fields (source stays as read: AI/QR/MANUAL) and records who confirmed. Full PAN / account
 * numbers go to the vault (storeKycSecret); the document keeps masked values only.
 */
export async function confirmDocumentFields(db: Db, actor: Actor, documentId: string, fields: Record<string, string | null>): Promise<void> {
  const { doc, ref } = await loadDocument(db, actor, documentId, 'documents.upload');
  if (doc.supersededAt) throw new ConflictError('A newer version of this document was uploaded. Open the latest version.');
  const parsed = parseInput(fieldMap, fields);
  const { stored, vault } = prepareConfirmedFields(doc.type, parsed);
  await db.transaction(async (tx) => {
    for (const v of vault) {
      const hash = lookupHash(v.kind, v.value);
      const [same] = await tx
        .select({ id: kycSecrets.id })
        .from(kycSecrets)
        .where(and(eq(kycSecrets.customerId, ref.id), eq(kycSecrets.kind, v.kind), eq(kycSecrets.lookupHash, hash), isNull(kycSecrets.supersededAt)));
      if (same) continue;
      const s = await storeKycSecret(tx, actor, { customerId: ref.id, kind: v.kind, value: v.value, ifsc: v.ifsc, bankName: v.bankName });
      await recordCustomerEvent(tx, {
        customerId: ref.id, kind: 'KYC_STORED', actorStaffId: actor.staffId, entityType: 'document', entityId: doc.id,
        summary: { kind: v.kind, last4: s.last4 },
      });
    }
    await tx.update(documents).set({ extracted: stored, fieldsConfirmedBy: actor.staffId, fieldsConfirmedAt: sql`now()` }).where(eq(documents.id, doc.id));
    await checkDocumentMismatches(tx, ref.id);
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'document.fieldsConfirmed', entityType: 'document', entityId: doc.id,
      before: { fields: doc.extracted }, after: { fields: stored, source: doc.source, vaultKinds: vault.map((v) => v.kind) }, ip: actor.ip,
    });
  });
}

const verifySchema = z.discriminatedUnion('decision', [
  z.object({ decision: z.literal('VERIFIED'), reason: z.string().optional() }),
  z.object({
    decision: z.literal('REJECTED'),
    reason: z.string({ message: 'Say why the document is rejected.' }).trim().min(3, 'Say why the document is rejected.').max(500),
  }),
], { message: 'Choose verify or reject.' });

/** documents.verify (COMPLIANCE): VERIFIED, or REJECTED with a reason. Events + audit. */
export async function verifyDocument(
  db: Db, actor: Actor, documentId: string, input: { decision: 'VERIFIED' | 'REJECTED'; reason?: string },
): Promise<void> {
  const { doc, ref } = await loadDocument(db, actor, documentId, 'documents.verify');
  const p = parseInput(verifySchema, input);
  if (doc.supersededAt) throw new ConflictError('A newer version of this document was uploaded. Verify the latest version.');
  if (doc.uploadedBy === actor.staffId) throw new TwoPersonViolation('upload and verify the same document');
  const reason = p.decision === 'REJECTED' ? p.reason : null;
  await db.transaction(async (tx) => {
    await tx.update(documents).set({
      verificationStatus: p.decision, verifiedBy: actor.staffId, verifiedAt: sql`now()`, rejectionReason: reason,
    }).where(eq(documents.id, doc.id));
    if (p.decision === 'REJECTED') {
      await createActionItem(tx, {
        kind: 'documents.rejected', assigneeStaffId: doc.uploadedBy, entityType: 'document', entityId: doc.id,
        href: documentsHref(ref.cid), params: { cid: ref.cid, type: doc.type }, dedupeKey: rejectedKey(doc.id),
      });
    } else {
      await completeActionItemsByDedupeKey(tx, rejectedKey(doc.id), actor.staffId);
    }
    await recordCustomerEvent(tx, {
      customerId: ref.id, kind: p.decision === 'VERIFIED' ? 'DOCUMENT_VERIFIED' : 'DOCUMENT_REJECTED', actorStaffId: actor.staffId,
      entityType: 'document', entityId: doc.id, summary: { type: doc.type, version: doc.version, reason },
    });
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: p.decision === 'VERIFIED' ? 'document.verified' : 'document.rejected', entityType: 'document',
      entityId: doc.id, before: { status: doc.verificationStatus, reason: doc.rejectionReason }, after: { status: p.decision, reason },
      reason, ip: actor.ip,
    });
  });
}

async function computeMismatches(db: DbOrTx, customerId: string) {
  const [c] = await db
    .select({ cid: customers.cid, branchId: customers.branchId, fullName: customers.fullName, aadhaarName: customers.aadhaarName, nickname: customers.nickname, dob: customers.dob })
    .from(customers)
    .where(eq(customers.id, customerId));
  if (!c) throw new NotFoundError('This customer was not found.');
  const docs = await db
    .select({ type: documents.type, extracted: documents.extracted })
    .from(documents)
    .where(and(eq(documents.customerId, customerId), isNull(documents.supersededAt), isNull(documents.loanId), isNotNull(documents.extracted)))
    .orderBy(asc(documents.uploadedAt));
  const mismatches = findMismatches({
    customer: c,
    documents: docs.map((d) => ({ type: d.type, extracted: d.extracted as Record<string, unknown> | null })),
  });
  return { customer: c, mismatches };
}

/** Name/DOB mismatches across a customer's documents -> 'documents.mismatch' item for COMPLIANCE (dedupe per customer). */
export async function checkDocumentMismatches(db: DbOrTx, customerId: string): Promise<{ mismatches: string[] }> {
  const { customer: c, mismatches } = await computeMismatches(db, customerId);
  if (mismatches.length) {
    await createActionItem(db, {
      kind: 'documents.mismatch', assigneeRole: 'COMPLIANCE', branchId: c.branchId, entityType: 'customer', entityId: customerId,
      href: documentsHref(c.cid), params: { cid: c.cid, count: mismatches.length }, dedupeKey: mismatchKey(customerId),
    });
  } else {
    await completeActionItemsByDedupeKey(db, mismatchKey(customerId));
  }
  return { mismatches };
}

/** Read-only: the current mismatch codes ('NAME:PAN', 'DOB:AADHAAR' …) for showing on the documents view. customers.view. */
export async function listDocumentMismatches(db: DbOrTx, actor: Actor, customerId: string): Promise<string[]> {
  const ref = await getCustomerRef(db, actor, customerId, 'customers.view');
  return (await computeMismatches(db, ref.id)).mismatches;
}

/** Worker: documents expiring within 30 days -> 'documents.expiry' items, once per document. Returns how many. */
export async function raiseDocumentExpiryAlerts(db: DbOrTx, today: string): Promise<number> {
  if (!isIsoDate(today)) throw new RangeError(`Not a date: ${today}`);
  const due = await db
    .select({
      id: documents.id, type: documents.type, expiryDate: documents.expiryDate, uploadedBy: documents.uploadedBy,
      customerId: documents.customerId, cid: customers.cid, branchId: customers.branchId,
    })
    .from(documents)
    .innerJoin(customers, eq(customers.id, documents.customerId))
    .where(and(
      isNotNull(documents.expiryDate), isNull(documents.supersededAt), isNull(documents.expiryAlertedAt),
      lte(documents.expiryDate, addDays(today, 30)),
    ));
  let raised = 0;
  for (const d of due) {
    const item = await createActionItem(db, {
      kind: 'documents.expiry', assigneeRole: 'OPERATIONS', assigneeStaffId: d.uploadedBy, branchId: d.branchId,
      entityType: 'document', entityId: d.id, href: documentsHref(d.cid),
      params: { cid: d.cid, type: d.type, expiryDate: d.expiryDate }, dedupeKey: expiryKey(d.id),
      dueAt: new Date(`${d.expiryDate}T00:00:00+05:30`),
    });
    await db.update(documents).set({ expiryAlertedAt: sql`now()` }).where(eq(documents.id, d.id));
    if (item) raised += 1;
  }
  return raised;
}

/** CSV cell: quoted when needed; a leading = + - @ is neutralised so a spreadsheet never runs it as a formula. */
function csvCell(v: unknown): string {
  let s = v === null || v === undefined ? '' : v instanceof Date ? v.toISOString() : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

const INDEX_COLUMNS = [
  'file', 'type', 'category', 'version', 'current', 'uploadedBy', 'uploadedAt', 'verification', 'verifiedBy', 'verifiedAt',
  'rejectionReason', 'expiryDate', 'sha256', 'sizeBytes', 'originalName', 'integrity',
] as const;

/** documents.auditPack: zip of every current + superseded document with an index CSV; audited 'document.auditPack'. */
export async function buildAuditPack(db: Db, s3: S3Client, actor: Actor, customerId: string): Promise<{ filename: string; bytes: Uint8Array }> {
  assertCan(actor, 'documents.auditPack');
  const ref = await getCustomerRef(db, actor, customerId, 'documents.auditPack');
  const rows = await db
    .select({
      id: documents.id, type: documents.type, category: documents.category, version: documents.version, supersededAt: documents.supersededAt,
      s3Key: documents.s3Key, sha256: documents.sha256, mime: documents.mime, sizeBytes: documents.sizeBytes, originalName: documents.originalName,
      uploadedByName: uploader.name, uploadedAt: documents.uploadedAt, verificationStatus: documents.verificationStatus,
      verifiedByName: verifier.name, verifiedAt: documents.verifiedAt, rejectionReason: documents.rejectionReason, expiryDate: documents.expiryDate,
    })
    .from(documents)
    .innerJoin(uploader, eq(uploader.id, documents.uploadedBy))
    .leftJoin(verifier, eq(verifier.id, documents.verifiedBy))
    .where(eq(documents.customerId, ref.id))
    .orderBy(asc(documents.type), asc(documents.version), asc(documents.uploadedAt));
  const bucket = filesBucket();
  const zip: Zippable = {};
  const lines = [INDEX_COLUMNS.join(',')];
  let n = 0;
  for (const r of rows) {
    n += 1;
    const ext = DOCUMENT_MIME_TYPES[r.mime as DocumentMime] ?? 'bin';
    const file = `${String(n).padStart(3, '0')}-${r.type}-v${r.version}${r.supersededAt ? '-superseded' : ''}.${ext}`;
    let integrity = 'OK';
    try {
      const bytes = await getObjectBytes(s3, bucket, r.s3Key);
      if (sha256Hex(bytes) !== r.sha256) integrity = 'MISMATCH';
      zip[file] = [bytes, { level: 0 }];
    } catch {
      integrity = 'MISSING';
    }
    lines.push([
      integrity === 'MISSING' ? '' : file, r.type, r.category, r.version, r.supersededAt ? 'no' : 'yes', r.uploadedByName, r.uploadedAt,
      r.verificationStatus, r.verifiedByName, r.verifiedAt, r.rejectionReason, r.expiryDate, r.sha256, r.sizeBytes, r.originalName, integrity,
    ].map(csvCell).join(','));
  }
  zip['index.csv'] = strToU8(`${lines.join('\r\n')}\r\n`);
  const bytes = zipSync(zip, { level: 6 });
  await db.transaction(async (tx) => {
    await recordCustomerEvent(tx, {
      customerId: ref.id, kind: 'AUDIT_PACK_DOWNLOADED', actorStaffId: actor.staffId, entityType: 'customer', entityId: ref.id,
      summary: { files: rows.length },
    });
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'document.auditPack', entityType: 'customer', entityId: ref.id,
      after: { cid: ref.cid, files: rows.length, sizeBytes: bytes.byteLength }, ip: actor.ip,
    });
  });
  return { filename: `audit-pack-${ref.cid}-${todayIST().replace(/-/g, '')}.zip`, bytes };
}
