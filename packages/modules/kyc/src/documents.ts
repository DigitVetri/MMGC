// Owner: T3 (Documents & checklist). Storage keys and the file-type allowlist are shared contract (implemented).
import { createHash, randomUUID } from 'node:crypto';
import type { S3Client } from '@aws-sdk/client-s3';
import { Zip, ZipDeflate, ZipPassThrough, strToU8 } from 'fflate';
import { GetObjectCommand } from '@aws-sdk/client-s3';
import { AiError, DOCUMENT_SCHEMAS, type AiProvider, type DocumentSchemaName, type ExtractedField } from '@mmgc/ai';
import {
  actionItems, alias, and, asc, auditLog, count, customers, desc, documents, eq, gt, gte, inArray, isNull, isUniqueViolation, kycSecrets, loans, lte,
  isNotNull, kycMismatchClearances, ne, not, or, sql, staff,
  type DbOrTx,
} from '@mmgc/db';
import {
  CUSTOMER_UPLOAD_DOCUMENT_TYPES, DOCUMENT_CATEGORIES, DOCUMENT_SOURCES, DOCUMENT_TYPE_CATEGORY, LOAN_DOCUMENT_TYPES, addDays, isIsoDate, isRestrictedDocumentType, isUuid, isValidBankAccount,
  isValidPan, maskAccount, maskPan, normalisePan, todayIST,
  type DocumentCategory, type DocumentSource, type DocumentType, type VerificationStatus,
  AI_BLANK_BELOW, AI_RETYPE_FIELDS,
} from '@mmgc/domain';
import {
  ConflictError, DomainError, ForbiddenError, NotFoundError, TwoPersonViolation, ValidationError, assertCan, can, completeActionItemsByDedupeKey,
  createActionItem, deleteObjects, filesBucket, getObjectBytes, getSetting, lookupHash, parseInput, putObject, recordAudit, scrubText, type Actor,
} from '@mmgc/platform';
import {
  assertRevealBudget, duplicateGateForCustomer, getCustomerRef, guardDuplicateDisclosure, recordCustomerEvent, scrubPhones, storeKycSecret,
} from '@mmgc/customers';
import { z } from 'zod';
import { markChecklistForUpload } from './checklist';
import { prepareImageForAi } from './ai-image';
import { findMismatches, maskExtractedForStorage, maskNumbersInText, prepareConfirmedFields, safeFileName, sniffDocumentMime } from './document-fields';
import { assertDailyReads, assertTypeNotPaused, hashAiValue, recordReaderOutcomes } from './ai-accuracy';
import { setCustomerRiskFlag, syncAllDocumentExpiredFlags, syncDocumentExpiredFlag } from './risk-flags';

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
  /** Staff id of the uploader (the uploader may not verify their own upload). */
  uploadedById: string;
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
  // Stage 3a: loan PDFs and payout proofs are filed by the system, never uploaded here.
  type: z.enum(CUSTOMER_UPLOAD_DOCUMENT_TYPES, { message: 'Choose the document type.' }),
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

/**
 * Throws ValidationError unless the file is not empty, ≤ 10 MB and its bytes are an allowed type. Returns the type
 * sniffed from the bytes (stored and served), never the one the browser claimed.
 */
function assertFileOk(file: { bytes: Uint8Array; mime: string }): DocumentMime {
  if (file.bytes.byteLength === 0) throw new ValidationError('The file is empty. Choose the file again.', { file: 'The file is empty.' });
  if (file.bytes.byteLength > DOCUMENT_MAX_BYTES) {
    throw new ValidationError('The file is larger than 10 MB. Take the photo again at a lower size.', { file: 'The file is larger than 10 MB.' });
  }
  const sniffed = sniffDocumentMime(file.bytes);
  if (!sniffed) {
    throw new ValidationError('The file does not look like a photo or PDF. Choose the file again.', { file: 'The file does not look like a photo or PDF.' });
  }
  return sniffed;
}

const sha256Hex = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

/**
 * documents.upload: stores the file (vault/ prefix, SSE), supersedes the current document of the same type,
 * DOCUMENT_UPLOADED event, audit 'document.uploaded'. Returns the new id and version.
 */
export async function uploadCustomerDocument(
  db: DbOrTx, s3: S3Client, actor: Actor, input: UploadDocumentInput,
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
      await checkDocumentMismatches(tx, ref.id, { actorStaffId: actor.staffId });
      await syncDocumentExpiredFlag(tx, ref.id, todayIST(), actor.staffId);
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
      rejectionReason: documents.rejectionReason, expiryDate: documents.expiryDate, uploadedByName: uploader.name, uploadedById: documents.uploadedBy,
      uploadedAt: documents.uploadedAt,
    })
    .from(documents)
    .innerJoin(uploader, eq(uploader.id, documents.uploadedBy))
    .leftJoin(verifier, eq(verifier.id, documents.verifiedBy))
    .where(and(
      eq(documents.customerId, ref.id), isNull(documents.loanId), not(inArray(documents.type, [...GENERATED_LOAN_DOCUMENT_TYPES])),
      opts.includeSuperseded ? undefined : isNull(documents.supersededAt),
    ))
    .orderBy(asc(documents.type), desc(documents.version), desc(documents.uploadedAt));
  return rows.map(({ fieldsConfirmedAt, ...r }) => ({
    ...r,
    extracted: (r.extracted as Record<string, string | null> | null) ?? null,
    confidence: (r.confidence as Record<string, number> | null) ?? null,
    fieldsConfirmed: fieldsConfirmedAt !== null,
  }));
}

/** The PDFs generated for a booked loan (a payout proof stays with the customer's documents: restricted, revealable). */
const GENERATED_LOAN_DOCUMENT_TYPES = LOAN_DOCUMENT_TYPES.filter((t) => t !== 'PAYMENT_PROOF');

export interface LoanDocumentRow {
  id: string;
  type: DocumentType;
  loanId: string | null;
  loanSubHead: string | null;
  mime: string;
  uploadedAt: Date;
  restricted: boolean;
}

/**
 * Stage 3a (integration): the PDFs generated for the customer's booked loans (agreement, appraisal slip, receipt), for
 * the Documents tab's own list (customers.view, branch-scoped). Filed by the system: never verified or replaced there.
 */
export async function listCustomerLoanDocuments(db: DbOrTx, actor: Actor, customerId: string): Promise<LoanDocumentRow[]> {
  const ref = await getCustomerRef(db, actor, customerId, 'customers.view');
  const rows = await db
    .select({ id: documents.id, type: documents.type, loanId: documents.loanId, loanSubHead: loans.subHead, mime: documents.mime, uploadedAt: documents.uploadedAt })
    .from(documents)
    .leftJoin(loans, eq(loans.id, documents.loanId))
    .where(and(eq(documents.customerId, ref.id), inArray(documents.type, [...GENERATED_LOAN_DOCUMENT_TYPES]), isNull(documents.supersededAt)))
    .orderBy(desc(documents.uploadedAt), asc(documents.type));
  return rows.map((r) => ({ ...r, type: r.type as DocumentType, restricted: isRestrictedDocumentType(r.type as DocumentType) }));
}

/** The document row if it exists and its customer is in the actor's scope for `perm` (NotFound otherwise). */
async function loadDocument(
  db: DbOrTx, actor: Actor, documentId: string, perm: 'customers.view' | 'documents.upload' | 'documents.verify' | 'kyc.reveal',
) {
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

/**
 * Categories whose views are audited: identity and bank documents, and (Stage 3a, I-2) loan agreements. The loan's
 * generated PDFs (agreement, appraisal slip, payout receipt) are audited whatever their category: they carry the
 * customer's details and the loan's money, and this route is the one way they are downloaded (Customer 360 and the loan page).
 */
const AUDITED_VIEW_CATEGORIES: ReadonlySet<DocumentCategory> = new Set(['IDENTITY', 'FINANCIAL', 'LOAN_AGREEMENT']);
const AUDITED_VIEW_TYPES: ReadonlySet<DocumentType> = new Set(GENERATED_LOAN_DOCUMENT_TYPES);
const viewIsAudited = (d: { category: DocumentCategory; type: DocumentType }) => AUDITED_VIEW_CATEGORIES.has(d.category) || AUDITED_VIEW_TYPES.has(d.type);
/** Repeated views by the same person within this window are one audit row (previews, reloads). */
const VIEW_AUDIT_WINDOW = sql`interval '10 minutes'`;

/** Minutes a Compliance officer's reveal of one ID-document image stays open (view, preview and download). */
export const DOCUMENT_REVEAL_MINUTES = 10;
const REVEAL_WINDOW = sql`interval '10 minutes'`;

/** Shown to anyone without kyc.reveal who asks for a restricted image (C1 + m4: identity and bank documents, OTHER). */
export const RESTRICTED_DOCUMENT_MESSAGE = 'This document shows identity or bank details. Only Compliance can open it, after giving a reason.';
const NOT_REVEALED_MESSAGE = 'Give a reason to open this document first (Show document). It then stays open for 10 minutes.';

const revealReasonSchema = z.object({
  reason: z.string({ message: 'Say why you need to see the document' }).trim()
    .min(5, 'Say why you need to see the document').max(300, 'Keep the reason under 300 characters')
    .transform((r) => scrubPhones(scrubText(r))),
});

/** C1: the officer opened this document with a reason within the last DOCUMENT_REVEAL_MINUTES (Forbidden otherwise). */
async function assertDocumentRevealed(db: DbOrTx, actor: Actor, doc: { id: string; customerId: string }, branchId: string): Promise<void> {
  if (!can(actor, 'kyc.reveal', { branchId })) throw new ForbiddenError(RESTRICTED_DOCUMENT_MESSAGE);
  const [open] = await db.select({ seq: auditLog.seq }).from(auditLog).where(and(
    eq(auditLog.action, 'document.revealed'), eq(auditLog.entityType, 'document'), eq(auditLog.entityId, doc.id),
    eq(auditLog.actorStaffId, actor.staffId), gt(auditLog.at, sql`now() - ${REVEAL_WINDOW}`),
  )).limit(1);
  if (!open) throw new ForbiddenError(NOT_REVEALED_MESSAGE);
}

/** D1 (decision 30 Nov): the reason recorded when a verifier opens a pending document from the verify flow. */
export const VERIFY_REVEAL_REASON = 'Opened to verify the document';

/**
 * C1 (PDF §8.1 "everyone except Compliance sees a masked copy"; §17 "every reveal is recorded"): kyc.reveal opens a
 * restricted image (RESTRICTED_DOCUMENT_TYPES: identity and bank documents, OTHER) for DOCUMENT_REVEAL_MINUTES. Audited 'document.revealed'
 * (reason scrubbed, never a number, with its purpose). Returns when the reveal ends.
 * - purpose VIEW (default): a typed reason, counted in the same daily limit as number reveals (assertRevealBudget).
 * - purpose VERIFY (D1, decision 30 Nov): from the verify flow, only for a document still PENDING verification and only
 *   for someone who may verify it (documents.verify, two-person rule as verifyDocument). The officer's first such opening
 *   of this document today is not counted toward the daily limit (m-a: a repeat counts); the reason is recorded
 *   automatically (VERIFY_REVEAL_REASON). A document no longer pending always counts.
 */
export async function revealDocument(
  db: DbOrTx, actor: Actor, documentId: string, input: { reason?: string; purpose?: 'VIEW' | 'VERIFY' },
): Promise<{ until: Date }> {
  assertCan(actor, 'kyc.reveal');
  const verify = input.purpose === 'VERIFY';
  const reason = verify ? VERIFY_REVEAL_REASON : parseInput(revealReasonSchema, { reason: input.reason }).reason;
  const { doc, ref } = await loadDocument(db, actor, documentId, 'kyc.reveal');
  if (!isRestrictedDocumentType(doc.type)) throw new ValidationError('This document can be opened without a reason.');
  if (verify) {
    if (!can(actor, 'documents.verify', { branchId: ref.branchId })) throw new ForbiddenError();
    if (doc.verificationStatus !== 'PENDING' || doc.supersededAt) {
      throw new ValidationError('This document is not waiting for verification. Open it with a reason; that counts toward your daily limit.');
    }
    if (doc.uploadedBy === actor.staffId && (await getSetting(db, 'documents.uploaderMayVerify')) !== true) {
      throw new TwoPersonViolation('upload and verify the same document');
    }
  }
  await db.transaction(async (tx) => {
    // m-a: only the first verify-opening of this document by this officer today is free; a repeat counts.
    const [again] = verify ? await tx.select({ seq: auditLog.seq }).from(auditLog).where(and(
      eq(auditLog.actorStaffId, actor.staffId), eq(auditLog.action, 'document.revealed'), eq(auditLog.entityType, 'document'),
      eq(auditLog.entityId, doc.id), sql`${auditLog.after}->>'purpose' = 'VERIFY'`, gte(auditLog.at, new Date(`${todayIST()}T00:00:00+05:30`)),
    )).limit(1) : [];
    if (!verify || again) await assertRevealBudget(tx, actor);
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'document.revealed', entityType: 'document', entityId: doc.id,
      after: { customerId: ref.id, cid: ref.cid, type: doc.type, version: doc.version, purpose: verify ? 'VERIFY' : 'VIEW' }, reason, ip: actor.ip,
    });
  });
  return { until: new Date(Date.now() + DOCUMENT_REVEAL_MINUTES * 60_000) };
}

/**
 * Bytes for viewing (customers.view, branch-scoped); audited 'document.viewed' for identity, financial and loan documents
 * (viewIsAudited), at most once per staff member and document every 10 minutes. An image that shows a full ID number (C1) is served
 * only to Compliance within DOCUMENT_REVEAL_MINUTES of their revealDocument (ForbiddenError with a plain message otherwise).
 */
export async function getDocumentFile(db: DbOrTx, s3: S3Client, actor: Actor, documentId: string): Promise<{ bytes: Uint8Array; mime: string; name: string }> {
  const { doc, ref } = await loadDocument(db, actor, documentId, 'customers.view');
  if (isRestrictedDocumentType(doc.type)) await assertDocumentRevealed(db, actor, doc, ref.branchId);
  const bytes = await getObjectBytes(s3, filesBucket(), doc.s3Key);
  const [recent] = viewIsAudited(doc)
    ? await db.select({ seq: auditLog.seq }).from(auditLog).where(and(
      eq(auditLog.action, 'document.viewed'), eq(auditLog.entityType, 'document'), eq(auditLog.entityId, doc.id), eq(auditLog.actorStaffId, actor.staffId),
      gt(auditLog.at, sql`now() - ${VIEW_AUDIT_WINDOW}`),
    )).limit(1)
    : [{ seq: 0n }];
  if (!recent) {
    await recordAudit(db, {
      actorStaffId: actor.staffId, action: 'document.viewed', entityType: 'document', entityId: doc.id,
      after: { customerId: doc.customerId, type: doc.type, version: doc.version }, ip: actor.ip,
    });
  }
  return { bytes, mime: doc.mime, name: downloadName(doc) };
}

/** May store full ID numbers for this customer: customers.create or customers.edit for its branch (the vault rule). */
const mayStoreIdNumbers = (actor: Actor, branchId: string) =>
  can(actor, 'customers.edit', { branchId }) || can(actor, 'customers.create', { branchId });

/**
 * AI reader (only when `ai` is non-null): returns suggestions; nothing is saved. Low-confidence fields are flagged
 * in the UI; a person confirms every field with confirmDocumentFields.
 * C1: the result can hold full PAN / account numbers, so the reader needs the permission that stores them
 * (customers.create or customers.edit for the customer's branch), is limited per person per hour
 * (customers.limits.aiReadsPerHour) and every read — failed ones too — is audited 'document.aiRead' with the names of
 * the fields read, never their values. The web action never stores the result (idempotency: false).
 * The document is marked as AI-read (source AI) with the per-field confidence; no read value is stored.
 * A printed Aadhaar goes to AI only when the QR path failed (spec §1): never for a QR-verified customer, and only
 * with `opts.qrUnreadable` (the person says the QR code could not be read). Images are downscaled first.
 */
/**
 * What the AI reader may show for one field. m2: the Aadhaar last 4 is cut to exactly 4 digits (never more, whatever
 * the model returned), and free-text values have Aadhaar / PAN numbers scrubbed. N2 + m-b: the PAN / account number is
 * parsed out of the text the model returned; one this customer already has in the vault comes back masked (showing it
 * again in full would be a reveal), a new one is shown in full to the person who will confirm it, and a value with no
 * parsable number has its long numbers masked.
 */
async function aiFieldValue(db: DbOrTx, customerId: string, field: string, raw: string): Promise<string | null> {
  const onFile = async (kind: 'PAN' | 'BANK_ACCOUNT', value: string) => (await db
    .select({ id: kycSecrets.id }).from(kycSecrets)
    .where(and(eq(kycSecrets.customerId, customerId), eq(kycSecrets.kind, kind), eq(kycSecrets.lookupHash, lookupHash(kind, value)), isNull(kycSecrets.supersededAt)))
  ).length > 0;
  if (field === 'aadhaarLast4') {
    const digits = raw.replace(/\D/g, '');
    return digits.length >= 4 ? digits.slice(-4) : null;
  }
  // m-b: the number is parsed out of whatever text came with it ("PAN: …", "A/c No. …") before the on-file check;
  // a value with no parsable number is returned with any long number in it masked.
  if (field === 'pan') {
    const whole = raw.replace(/[^A-Za-z0-9]/g, '');
    const pan = isValidPan(whole) ? whole : raw.match(/(?<![A-Za-z0-9])[A-Za-z]{5}\d{4}[A-Za-z](?![A-Za-z0-9])/)?.[0] ?? null;
    if (!pan || !isValidPan(pan)) return maskNumbersInText(raw);
    return await onFile('PAN', normalisePan(pan)) ? maskPan(pan) : normalisePan(pan);
  }
  if (field === 'accountNumber') {
    const runs = (raw.match(/\d(?:[\s-]?\d)*/g) ?? []).map((r) => r.replace(/[\s-]+/g, '')).filter((r) => isValidBankAccount(r));
    const account = runs.sort((a, b) => b.length - a.length)[0];
    if (!account) return maskNumbersInText(raw);
    return await onFile('BANK_ACCOUNT', account) ? maskAccount(account) : account;
  }
  return scrubText(raw);
}

export async function readDocumentWithAi(
  db: DbOrTx, s3: S3Client, ai: AiProvider, actor: Actor, documentId: string, opts: { qrUnreadable?: boolean } = {},
): Promise<{ fields: Record<string, ExtractedField> }> {
  const { doc, ref } = await loadDocument(db, actor, documentId, 'documents.upload');
  if (!mayStoreIdNumbers(actor, ref.branchId)) throw new ForbiddenError('Front desk or Compliance reads documents with AI (it shows full ID numbers).');
  const schemaName = AI_SCHEMA_FOR_TYPE[doc.type];
  if (!schemaName) throw new ValidationError('This kind of document cannot be read automatically. Enter the details by hand.');
  if (doc.supersededAt) throw new ConflictError('A newer version of this document was uploaded. Open the latest version.');
  // N2: re-reading a confirmed document would show its stored numbers again in full, without a reason: that is a
  // reveal, and reveals are Compliance's (reason, audited, counted).
  if (doc.fieldsConfirmedAt !== null) {
    throw new ValidationError('The details of this document are already confirmed. If the full number is needed, Compliance can reveal it.');
  }
  if (doc.type === 'AADHAAR') {
    const [c] = await db.select({ qr: customers.aadhaarQrStatus }).from(customers).where(eq(customers.id, ref.id));
    if (c?.qr === 'VERIFIED') {
      throw new ValidationError("This customer's Aadhaar was already read from its QR code, so the printed card is not sent to AI.");
    }
    if (!opts.qrUnreadable) throw new ValidationError('Scan the QR code first. Use AI only when the QR code cannot be read.');
  }
  await assertTypeNotPaused(db, doc.type);
  await assertDailyReads(db, actor);
  const { aiReadsPerHour } = await getSetting(db, 'customers.limits');
  const [{ n } = { n: 0 }] = await db.select({ n: count() }).from(auditLog).where(and(
    eq(auditLog.actorStaffId, actor.staffId), eq(auditLog.action, 'document.aiRead'), gte(auditLog.at, sql`now() - interval '1 hour'`),
  ));
  if (n >= aiReadsPerHour) {
    throw new ConflictError(`You have used the AI reader ${aiReadsPerHour} times in the last hour. Enter the details by hand, or wait a while.`);
  }
  const auditRead = (on: DbOrTx, outcome: 'OK' | 'FAILED', fieldsRead: string[]) => recordAudit(on, {
    actorStaffId: actor.staffId, action: 'document.aiRead', entityType: 'document', entityId: doc.id,
    after: { customerId: ref.id, type: doc.type, version: doc.version, outcome, fieldsRead }, ip: actor.ip,
  });
  let result;
  try {
    const image = await prepareImageForAi(await getObjectBytes(s3, filesBucket(), doc.s3Key), doc.mime as DocumentMime)
      .catch(() => { throw new AiError(); });
    result = await ai.extractDocument(
      { purpose: 'DOCUMENT_UPLOAD', schemaName, images: [{ mediaType: image.mime, dataBase64: Buffer.from(image.bytes).toString('base64') }] },
      { actorStaffId: actor.staffId, entityType: 'document', entityId: doc.id },
    );
  } catch (e) {
    await auditRead(db, 'FAILED', []);
    if (e instanceof DomainError) throw e;
    throw new AiError();
  }
  const fields: Record<string, ExtractedField> = {};
  const hashes: Record<string, string> = {};
  for (const f of DOCUMENT_SCHEMAS[schemaName].fields) {
    const got = result.fields[f];
    const raw = typeof got?.value === 'string' && got.value.trim() ? got.value.trim().slice(0, 300) : null;
    const c = typeof got?.confidence === 'number' && Number.isFinite(got.confidence) ? Math.min(1, Math.max(0, got.confidence)) : 0;
    hashes[f] = hashAiValue(raw);
    // Stage 10 · A: below AI_BLANK_BELOW, or a field that is always retyped, the person types it (the read is still compared).
    const shown = raw !== null && c >= AI_BLANK_BELOW && !(AI_RETYPE_FIELDS as readonly string[]).includes(f);
    const value = shown ? await aiFieldValue(db, ref.id, f, raw) : null;
    fields[f] = { value, confidence: raw === null || (shown && value === null) ? 0 : c };
  }
  const confidence = Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, v.confidence]));
  await db.transaction(async (tx) => {
    await tx.update(documents).set({ source: 'AI', confidence, aiValueHashes: hashes }).where(eq(documents.id, doc.id));
    await auditRead(tx, 'OK', Object.keys(fields).filter((k) => fields[k]!.value !== null));
  });
  return { fields };
}

/** "This is a different person" for a PAN / account number that is on file for other customers (I2). */
export interface DuplicateOverrideInput { reason: string; candidateIds: string[] }

/**
 * Saves person-confirmed fields (source stays as read: AI/QR/MANUAL) and records who confirmed. Full PAN / account
 * numbers go to the vault (storeKycSecret); the document keeps masked values only.
 * I2: a PAN or bank account that is new for this customer goes through the same duplicate gate as registration and
 * edit: if another customer has it, DuplicateCustomerError (nothing saved) unless `opts.duplicateOverride` names every
 * candidate with a reason; then the customer is flagged DUPLICATE_OVERRIDDEN and the override is on the timeline.
 * Candidates shown count toward the person's hourly duplicate-check budget (I1).
 */
export async function confirmDocumentFields(
  db: DbOrTx, actor: Actor, documentId: string, fields: Record<string, string | null>,
  opts: { duplicateOverride?: DuplicateOverrideInput | null } = {},
): Promise<void> {
  const { doc, ref } = await loadDocument(db, actor, documentId, 'documents.upload');
  if (doc.supersededAt) throw new ConflictError('A newer version of this document was uploaded. Open the latest version.');
  const parsed = parseInput(fieldMap, fields);
  const { stored, vault } = prepareConfirmedFields(doc.type, parsed);
  // Full ID numbers go to the KYC vault, which only staff who may edit customer details can write.
  if (vault.length && !mayStoreIdNumbers(actor, ref.branchId)) {
    const msg = 'Front desk or Compliance confirms ID numbers.';
    throw new ValidationError(msg, Object.fromEntries(vault.map((v) => [v.kind === 'PAN' ? 'pan' : 'accountNumber', msg])));
  }
  await guardDuplicateDisclosure(db, actor, 'DOCUMENT_FIELDS', () => db.transaction(async (tx) => {
    const fresh: (typeof vault)[number][] = [];
    for (const v of vault) {
      const [same] = await tx
        .select({ id: kycSecrets.id })
        .from(kycSecrets)
        .where(and(eq(kycSecrets.customerId, ref.id), eq(kycSecrets.kind, v.kind), eq(kycSecrets.lookupHash, lookupHash(v.kind, v.value)), isNull(kycSecrets.supersededAt)));
      if (!same) fresh.push(v);
    }
    const pan = fresh.find((v) => v.kind === 'PAN');
    const account = fresh.find((v) => v.kind === 'BANK_ACCOUNT');
    if (pan || account) {
      await duplicateGateForCustomer(tx, actor, ref.id, {
        panHash: pan ? lookupHash('PAN', pan.value) : null,
        bankAccountHash: account ? lookupHash('BANK_ACCOUNT', account.value) : null,
      }, opts.duplicateOverride);
    }
    for (const v of fresh) {
      const s = await storeKycSecret(tx, actor, { customerId: ref.id, kind: v.kind, value: v.value, ifsc: v.ifsc, bankName: v.bankName });
      await recordCustomerEvent(tx, {
        customerId: ref.id, kind: 'KYC_STORED', actorStaffId: actor.staffId, entityType: 'document', entityId: doc.id,
        summary: { kind: v.kind, last4: s.last4 },
      });
    }
    if (doc.aiValueHashes && doc.fieldsConfirmedAt === null) {
      await recordReaderOutcomes(tx, actor, { docType: doc.type, entityId: doc.id, hashes: doc.aiValueHashes, confidence: (doc.confidence ?? {}) as Record<string, number>, confirmed: parsed });
    }
    await tx.update(documents).set({ extracted: stored, fieldsConfirmedBy: actor.staffId, fieldsConfirmedAt: sql`now()`, aiValueHashes: null }).where(eq(documents.id, doc.id));
    await checkDocumentMismatches(tx, ref.id, { actorStaffId: actor.staffId });
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'document.fieldsConfirmed', entityType: 'document', entityId: doc.id,
      before: { fields: doc.extracted }, after: { fields: stored, source: doc.source, vaultKinds: vault.map((v) => v.kind) }, ip: actor.ip,
      reason: opts.duplicateOverride?.reason ?? null,
    });
  }));
}

const verifySchema = z.discriminatedUnion('decision', [
  z.object({ decision: z.literal('VERIFIED'), reason: z.string().optional() }),
  z.object({
    decision: z.literal('REJECTED'),
    reason: z.string({ message: 'Say why the document is rejected.' }).trim().min(3, 'Say why the document is rejected.').max(500)
      .transform((r) => scrubPhones(scrubText(r))),
  }),
], { message: 'Choose verify or reject.' });

/**
 * documents.verify (COMPLIANCE): VERIFIED, or REJECTED with a reason. Events + audit.
 * Two-person rule: the uploader may not verify their own upload, unless the MD setting documents.uploaderMayVerify is
 * true (decision 30 Nov; not set = not allowed); every such self-verify is audited with selfVerified: true.
 */
export async function verifyDocument(
  db: DbOrTx, actor: Actor, documentId: string, input: { decision: 'VERIFIED' | 'REJECTED'; reason?: string },
): Promise<void> {
  const { doc: seen, ref } = await loadDocument(db, actor, documentId, 'documents.verify');
  // Stage 3a (integration): generated loan PDFs and payout proofs are not identity documents to verify.
  if ((LOAN_DOCUMENT_TYPES as readonly string[]).includes(seen.type)) {
    throw new ValidationError('Loan documents and payment proofs are not checked here: they come from the loan and its payout.');
  }
  const p = parseInput(verifySchema, input);
  const selfVerified = seen.uploadedBy === actor.staffId;
  if (selfVerified && (await getSetting(db, 'documents.uploaderMayVerify')) !== true) throw new TwoPersonViolation('upload and verify the same document');
  const reason = p.decision === 'REJECTED' ? p.reason : null;
  await db.transaction(async (tx) => {
    // Lock the row and re-check: a new version may have been uploaded since the page was opened.
    const [doc] = await tx.select().from(documents).where(eq(documents.id, seen.id)).for('update');
    if (!doc || doc.supersededAt) throw new ConflictError('A newer version of this document was uploaded. Verify the latest version.');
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
      entityId: doc.id, before: { status: doc.verificationStatus, reason: doc.rejectionReason }, after: { status: p.decision, reason, selfVerified },
      reason, ip: actor.ip,
    });
  });
}

async function computeMismatches(db: DbOrTx, customerId: string) {
  const [c] = await db
    .select({ cid: customers.cid, branchId: customers.branchId, fullName: customers.fullName, aadhaarName: customers.aadhaarName, dob: customers.dob })
    .from(customers)
    .where(eq(customers.id, customerId));
  if (!c) throw new NotFoundError('This customer was not found.');
  const docs = await db
    .select({ id: documents.id, type: documents.type, extracted: documents.extracted })
    .from(documents)
    .where(and(eq(documents.customerId, customerId), isNull(documents.supersededAt), isNull(documents.loanId), isNotNull(documents.extracted)))
    .orderBy(asc(documents.uploadedAt));
  const mismatches = findMismatches({
    customer: c,
    documents: docs.map((d) => ({ type: d.type, extracted: d.extracted as Record<string, unknown> | null })),
  });
  // Stage 10 · B: a clearance holds for exactly these mismatches on exactly these documents and details.
  const fingerprint = createHash('sha256').update(JSON.stringify([[...mismatches].sort(), docs.map((d) => d.id).sort(), c.fullName, c.aadhaarName, c.dob])).digest('hex');
  const cleared = mismatches.length > 0
    && (await db.select({ id: kycMismatchClearances.id }).from(kycMismatchClearances).where(and(eq(kycMismatchClearances.customerId, customerId), eq(kycMismatchClearances.fingerprint, fingerprint)))).length > 0;
  return { customer: c, mismatches, fingerprint, cleared };
}

/** Stage 10 · B — documents.verify (Compliance): clear this customer's current mismatches with a reason. Someone who uploaded
 *  one of the documents cannot clear them. */
export async function clearDocumentMismatches(db: DbOrTx, actor: Actor, customerId: string, reason: string): Promise<void> {
  const ref = await getCustomerRef(db, actor, customerId, 'documents.verify');
  const why = parseInput(z.string().trim().min(5, 'Say why the details are right.').max(500), reason);
  await db.transaction(async (tx) => {
    const m = await computeMismatches(tx, ref.id);
    if (!m.mismatches.length || m.cleared) throw new ConflictError('There is nothing to clear.');
    const [mine] = await tx.select({ id: documents.id }).from(documents)
      .where(and(eq(documents.customerId, ref.id), isNull(documents.supersededAt), eq(documents.uploadedBy, actor.staffId)));
    if (mine) throw new TwoPersonViolation('upload a document and clear its mismatch');
    await tx.insert(kycMismatchClearances).values({ customerId: ref.id, fingerprint: m.fingerprint, codes: m.mismatches, reason: why, clearedBy: actor.staffId });
    await setCustomerRiskFlag(tx, ref.id, 'NAME_MISMATCH', false, actor.staffId);
    await completeActionItemsByDedupeKey(tx, mismatchKey(ref.id));
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'documents.mismatchCleared', entityType: 'customer', entityId: ref.id, reason: why, after: { codes: m.mismatches }, ip: actor.ip });
  });
}

/** Stage 10 · B — before a new gold loan: an uncleared mismatch refuses or only warns, per kyc.mismatchAction (unset → refused). */
export async function assertMismatchGate(db: DbOrTx, customerId: string): Promise<{ warning: string[] | null }> {
  const m = await computeMismatches(db, customerId);
  if (!m.mismatches.length || m.cleared) return { warning: null };
  const cfg = await getSetting(db, 'kyc.mismatchAction');
  if (!cfg) throw new ValidationError('An MD must choose what a document mismatch does, in Settings.');
  if (cfg.mode === 'BLOCK_UNTIL_CLEARED') throw new ConflictError(`This customer's documents do not match (${m.mismatches.join(', ')}). Compliance must check and clear them first.`);
  return { warning: m.mismatches };
}

/**
 * Name/DOB mismatches across a customer's documents -> 'documents.mismatch' item for COMPLIANCE (dedupe per customer)
 * and the NAME_MISMATCH risk flag (set / cleared atomically; RISK_FLAGS_CHANGED only when it changes).
 */
export async function checkDocumentMismatches(
  db: DbOrTx, customerId: string, opts: { actorStaffId?: string | null } = {},
): Promise<{ mismatches: string[] }> {
  const { customer: c, mismatches: found, cleared } = await computeMismatches(db, customerId);
  const mismatches = cleared ? [] : found;
  // NAME_MISMATCH is about names only; a date-of-birth difference raises the Compliance item but not this flag.
  await setCustomerRiskFlag(db, customerId, 'NAME_MISMATCH', mismatches.some((m) => m.startsWith('NAME:')), opts.actorStaffId ?? null);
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
  const m = await computeMismatches(db, ref.id);
  return m.cleared ? [] : m.mismatches;
}

/** dd-mm-yyyy, the date format staff read in My actions. */
const ddmmyyyy = (ymd: string) => `${ymd.slice(8, 10)}-${ymd.slice(5, 7)}-${ymd.slice(0, 4)}`;

/**
 * Worker: current documents expiring within 30 days (a vehicle's insurance: vehicles.insuranceReminderDays) (or already expired) -> 'documents.expiry' items, one open item per
 * document (dedupe key; the item + the first expiry_alerted_at in one transaction per document). I5: the item closes
 * when a new version replaces the document; one closed without that (by hand) is raised again on the next run while the
 * document is still current. Also brings every customer's DOCUMENT_EXPIRED risk flag in line. Returns how many items
 * were raised.
 */
export async function raiseDocumentExpiryAlerts(db: DbOrTx, today: string): Promise<number> {
  if (!isIsoDate(today)) throw new RangeError(`Not a date: ${today}`);
  // Final review P-I9: a vehicle's insurance is reminded `vehicles.insuranceReminderDays` ahead (the MD's setting);
  // every other document 30 days ahead.
  const insuranceDays = await getSetting(db, 'vehicles.insuranceReminderDays');
  const due = await db
    .select({
      id: documents.id, type: documents.type, expiryDate: documents.expiryDate, uploadedBy: documents.uploadedBy,
      customerId: documents.customerId, cid: customers.cid, branchId: customers.branchId,
    })
    .from(documents)
    .innerJoin(customers, eq(customers.id, documents.customerId))
    .where(and(
      isNotNull(documents.expiryDate), isNull(documents.supersededAt),
      or(
        and(eq(documents.type, 'VEHICLE_INSURANCE'), lte(documents.expiryDate, addDays(today, insuranceDays))),
        and(ne(documents.type, 'VEHICLE_INSURANCE'), lte(documents.expiryDate, addDays(today, 30))),
      ),
      // Not while an alert for it is still open (the dedupe key would refuse a second one anyway).
      sql`NOT EXISTS (SELECT 1 FROM ${actionItems} WHERE ${actionItems.dedupeKey} = 'documents.expiry:' || ${documents.id}::text AND ${actionItems.doneAt} IS NULL)`,
    ));
  let raised = 0;
  for (const d of due) {
    const item = await db.transaction(async (tx) => {
      const created = await createActionItem(tx, {
        kind: 'documents.expiry', assigneeRole: 'OPERATIONS', assigneeStaffId: d.uploadedBy, branchId: d.branchId,
        entityType: 'document', entityId: d.id, href: documentsHref(d.cid),
        params: { cid: d.cid, type: d.type, expiryDate: ddmmyyyy(d.expiryDate!) }, dedupeKey: expiryKey(d.id),
        dueAt: new Date(`${d.expiryDate}T00:00:00+05:30`),
      });
      await tx.update(documents).set({ expiryAlertedAt: sql`now()` }).where(and(eq(documents.id, d.id), isNull(documents.expiryAlertedAt)));
      return created;
    });
    if (item) raised += 1;
  }
  await syncAllDocumentExpiredFlags(db, today);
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

/** An object's bytes as they arrive from S3 (Node stream, web stream, or a whole-body fallback). */
async function* objectChunks(s3: S3Client, bucket: string, key: string): AsyncGenerator<Uint8Array> {
  const r = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
  const body = r.Body as unknown;
  if (!body) throw new Error('empty object');
  if (typeof (body as AsyncIterable<Uint8Array>)[Symbol.asyncIterator] === 'function') {
    for await (const ch of body as AsyncIterable<Uint8Array>) yield ch;
    return;
  }
  yield await (body as { transformToByteArray(): Promise<Uint8Array> }).transformToByteArray();
}

/**
 * documents.auditPack, streamed: the audit row and timeline event are written first (the download is the audited act),
 * then the zip is produced one S3 object at a time (stored, hashed while streaming) with index.csv last, whose
 * integrity column compares each file's sha256 with the stored one (OK / MISMATCH / MISSING).
 * C1: images that show a full ID number go into the pack only for Compliance (kyc.reveal), who must give a reason
 * (`opts.reason`); that pack counts as one reveal ('document.revealed' on the customer, same daily limit). For anyone
 * else they are left out and index.csv says RESTRICTED.
 */
export async function streamAuditPack(
  db: DbOrTx, s3: S3Client, actor: Actor, customerId: string, opts: { reason?: string | null } = {},
): Promise<{ filename: string; files: number; stream: ReadableStream<Uint8Array> }> {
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
  const restricted = rows.filter((r) => isRestrictedDocumentType(r.type));
  const includeRestricted = restricted.length > 0 && can(actor, 'kyc.reveal', { branchId: ref.branchId });
  if (includeRestricted && (opts.reason ?? '').trim().length < 5) {
    const msg = 'This pack includes ID documents that show full numbers. Say why you need them.';
    throw new ValidationError(msg, { reason: msg });
  }
  const reason = includeRestricted ? parseInput(revealReasonSchema, { reason: opts.reason ?? '' }).reason : null;
  await db.transaction(async (tx) => {
    if (includeRestricted) {
      await assertRevealBudget(tx, actor);
      await recordAudit(tx, {
        actorStaffId: actor.staffId, action: 'document.revealed', entityType: 'customer', entityId: ref.id,
        after: { cid: ref.cid, auditPack: true, documents: restricted.length }, reason, ip: actor.ip,
      });
    }
    await recordCustomerEvent(tx, {
      customerId: ref.id, kind: 'AUDIT_PACK_DOWNLOADED', actorStaffId: actor.staffId, entityType: 'customer', entityId: ref.id,
      summary: { files: rows.length },
    });
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'document.auditPack', entityType: 'customer', entityId: ref.id,
      after: { cid: ref.cid, files: rows.length, restrictedIncluded: includeRestricted ? restricted.length : 0, restrictedLeftOut: includeRestricted ? 0 : restricted.length },
      reason, ip: actor.ip,
    });
  });
  const bucket = filesBucket();

  async function* chunks(): AsyncGenerator<Uint8Array> {
    const out: Uint8Array[] = [];
    let failure: Error | null = null;
    const zip = new Zip((err, data) => { if (err) failure = err; else out.push(data); });
    const drain = function* () {
      if (failure) throw failure;
      while (out.length) yield out.shift()!;
    };
    const lines = [INDEX_COLUMNS.join(',')];
    let n = 0;
    for (const r of rows) {
      n += 1;
      const ext = DOCUMENT_MIME_TYPES[r.mime as DocumentMime] ?? 'bin';
      const file = `${String(n).padStart(3, '0')}-${r.type}-v${r.version}${r.supersededAt ? '-superseded' : ''}.${ext}`;
      if (isRestrictedDocumentType(r.type) && !includeRestricted) {
        lines.push(['', r.type, r.category, r.version, r.supersededAt ? 'no' : 'yes', r.uploadedByName, r.uploadedAt, r.verificationStatus,
          r.verifiedByName, r.verifiedAt, r.rejectionReason, r.expiryDate, r.sha256, r.sizeBytes, r.originalName, 'RESTRICTED'].map(csvCell).join(','));
        continue;
      }
      let integrity = 'OK';
      let entry: ZipPassThrough | null = null;
      const hash = createHash('sha256');
      try {
        for await (const ch of objectChunks(s3, bucket, r.s3Key)) {
          if (!entry) { entry = new ZipPassThrough(file); zip.add(entry); }
          hash.update(ch);
          entry.push(ch);
          yield* drain();
        }
        if (!entry) { entry = new ZipPassThrough(file); zip.add(entry); }
        entry.push(new Uint8Array(0), true);
        yield* drain();
        if (hash.digest('hex') !== r.sha256) integrity = 'MISMATCH';
      } catch (e) {
        if (entry) throw e; // a file broke off half-way: the zip cannot be finished honestly
        integrity = 'MISSING';
      }
      lines.push([
        integrity === 'MISSING' ? '' : file, r.type, r.category, r.version, r.supersededAt ? 'no' : 'yes', r.uploadedByName, r.uploadedAt,
        r.verificationStatus, r.verifiedByName, r.verifiedAt, r.rejectionReason, r.expiryDate, r.sha256, r.sizeBytes, r.originalName, integrity,
      ].map(csvCell).join(','));
    }
    const index = new ZipDeflate('index.csv', { level: 6 });
    zip.add(index);
    index.push(strToU8(`${lines.join('\r\n')}\r\n`), true);
    zip.end();
    yield* drain();
  }

  const it = chunks();
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { value, done } = await it.next();
        if (done) controller.close(); else controller.enqueue(value);
      } catch (e) {
        controller.error(e);
      }
    },
    async cancel() { await it.return(undefined); },
  });
  return { filename: `audit-pack-${ref.cid}-${todayIST().replace(/-/g, '')}.zip`, files: rows.length, stream };
}

/** documents.auditPack as one byte array (streamAuditPack collected; for small packs and tests). */
export async function buildAuditPack(
  db: DbOrTx, s3: S3Client, actor: Actor, customerId: string, opts: { reason?: string | null } = {},
): Promise<{ filename: string; bytes: Uint8Array }> {
  const pack = await streamAuditPack(db, s3, actor, customerId, opts);
  const parts: Uint8Array[] = [];
  const reader = pack.stream.getReader();
  for (let r = await reader.read(); !r.done; r = await reader.read()) parts.push(r.value);
  return { filename: pack.filename, bytes: new Uint8Array(Buffer.concat(parts)) };
}

/** Stage 10 · B — documents.verify: customers whose documents do not match (an open documents.mismatch item), with the codes. */
export async function mismatchQueue(db: DbOrTx, actor: Actor): Promise<{ customerId: string; cid: string; name: string; codes: string[] }[]> {
  assertCan(actor, 'documents.verify');
  const open = await db.selectDistinct({ id: actionItems.entityId }).from(actionItems)
    .where(and(eq(actionItems.kind, 'documents.mismatch'), isNull(actionItems.doneAt), isNotNull(actionItems.entityId)));
  const out = [];
  for (const o of open) {
    const m = await computeMismatches(db, o.id!);
    if (m.mismatches.length && !m.cleared) out.push({ customerId: o.id!, cid: m.customer.cid, name: m.customer.fullName, codes: m.mismatches });
  }
  return out.sort((a, b) => a.cid.localeCompare(b.cid));
}
