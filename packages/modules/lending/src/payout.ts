// Owner: 3a track D (Payout + booking + ledger). Replace the bodies, keep the signatures.
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  alias, and, approvalChainVersions, asc, customers, desc, documents, eq, inArray, isNull, isUniqueViolation, kycSecrets,
  ledgerAccounts, ne, payouts, requestHistory, requests, sql, staff, max, violatedConstraint, type DbOrTx, type Tx,
} from '@mmgc/db';
import {
  FLAGGED_LOAN_RISK_FLAGS, PAYOUT_MODES, PAYOUT_PURPOSES, REQUEST_TYPES, chainDefinitionSchema, maskUpiId, formatINR, todayIST,
  type ChainStep, type PayoutMode, type PayoutPurpose,
} from '@mmgc/domain';
import { ensureBranchCashAccount, payoutSourceAccounts } from '@mmgc/ledger';
import {
  ConflictError, ForbiddenError, NotFoundError, StaleEditError, ValidationError, assertCan, assertDifferentPeople, branchScope, can,
  completeActionItemsByDedupeKey, createActionItem, deleteObjects, filesBucket, getObjectBytes, getSetting, getSettingStrict, parseInput, putObject, recordAudit,
  type Actor,
} from '@mmgc/platform';
// Minor 1: the one byte sniffer (platform), shared with customer documents and jewel photos.
import { sniffDocumentMime as sniffProofMime } from '@mmgc/platform';
import { REQUEST_TYPE_REGISTRY, assertFundedAtPrepare, completePayoutStep, requestTypeEntry, requestCustomerId } from '@mmgc/workflow';
import { completePayout, payoutAmountPreview, payoutTermsFor, type PayoutAmountPreview } from './payout-completion';
import { checkPhotoSize, stripPhotoMetadata } from './photo-image';
import type { FundingCheck, PayoutRow } from './types-3a';
import type { PayoutCompletion } from './types-3b';
import { assertCheckerAllowed, closePayoutUncheckedItems } from './payout-thresholds';

/** Stage 3b: the request types whose chains pay out (registry payoutPurpose). */
const PAYOUT_REQUEST_TYPES = REQUEST_TYPES.filter((t) => REQUEST_TYPE_REGISTRY[t].payoutPurpose !== null);

/**
 * The payout purpose the prepare form sends for a request (registry payoutPurpose by its type: GOLD_LOAN / EMI_LOAN →
 * LOAN_DISBURSAL, LOAN_TOPUP → TOPUP, GOLD_PURCHASE → GOLD_PURCHASE, CREDIT_REFUND → REFUND); null when the request is
 * not found or its type pays nothing out (preparePayout then refuses with its own message).
 */
export async function payoutPurposeOfRequest(db: DbOrTx, requestId: string): Promise<PayoutPurpose | null> {
  if (!z.uuid().safeParse(requestId).success) return null;
  const [r] = await db.select({ type: requests.type }).from(requests).where(eq(requests.id, requestId));
  return r ? requestTypeEntry(r.type).payoutPurpose : null;
}

type S3 = Parameters<typeof putObject>[0];

/** Prepare-form value meaning "this branch's cash account" before it exists (ensurePayoutCashAccount creates it). */
export const BRANCH_CASH = 'BRANCH_CASH';

/** Stage 7 replaces this hook with the real funding check. */
export const noFundingCheck: FundingCheck = async () => ({ ok: true });

/**
 * Cash hard block (no override): a CASH payout at or above cash.limits.loanCashBlockAtPaise (read with
 * getSettingStrict — fails closed) throws ValidationError. The DB trigger payouts_cash_limit repeats the per-payout rule.
 */
export async function assertCashAllowed(db: DbOrTx, amountPaise: bigint, mode: PayoutMode): Promise<void> {
  if (mode !== 'CASH') return;
  const limits = await getSettingStrict(db, 'cash.limits');
  const limit = BigInt(limits.loanCashBlockAtPaise);
  if (amountPaise >= limit) {
    const message = `Cash payouts must be below ${formatINR(limit)}. Pay ${formatINR(amountPaise)} by bank transfer or UPI.`;
    throw new ValidationError(message, { mode: message });
  }
}

// ---------- helpers ----------

/** The chain step a request is waiting at (from its pinned chain version). */
async function currentChainStep(db: DbOrTx, r: { type: string; chainVersion: number; currentStep: string | null }): Promise<ChainStep | null> {
  if (!r.currentStep) return null;
  const [c] = await db
    .select({ definition: approvalChainVersions.definition })
    .from(approvalChainVersions)
    .where(and(eq(approvalChainVersions.requestType, r.type), eq(approvalChainVersions.version, r.chainVersion)));
  const def = c ? chainDefinitionSchema.safeParse(c.definition) : null;
  return def?.success ? def.data.steps.find((s) => s.code === r.currentStep) ?? null : null;
}

async function chainSteps(db: DbOrTx, r: { type: string; chainVersion: number }): Promise<ChainStep[]> {
  const [c] = await db
    .select({ definition: approvalChainVersions.definition })
    .from(approvalChainVersions)
    .where(and(eq(approvalChainVersions.requestType, r.type), eq(approvalChainVersions.version, r.chainVersion)));
  const def = c ? chainDefinitionSchema.safeParse(c.definition) : null;
  return def?.success ? def.data.steps : [];
}

const lockRequest = async (tx: Tx, id: string) => (await tx.select().from(requests).where(eq(requests.id, id)).for('update'))[0];
const lockPayout = async (tx: Tx, id: string) => (await tx.select().from(payouts).where(eq(payouts.id, id)).for('update'))[0];

const uuid = (msg: string) => z.uuid(msg);
const version = z.coerce.number().int().min(1);
const optionalText = (maxLen: number) => z.string().trim().max(maxLen).nullish().transform((v) => (v ? v : null));

// ---------- prepare ----------

const prepareSchema = z
  .object({
    requestId: uuid('Pick a request'),
    expectedVersion: version,
    purpose: z.enum(PAYOUT_PURPOSES),
    mode: z.enum(PAYOUT_MODES, 'Choose cash, bank transfer or UPI'),
    reference: optionalText(64),
    proofDocumentId: z.uuid().nullish().transform((v) => v ?? null),
    sourceAccountId: uuid('Choose the account the money comes from'),
    beneficiaryKycSecretId: z.uuid().nullish().transform((v) => v ?? null),
    beneficiaryUpiSecretId: z.uuid().nullish().transform((v) => v ?? null),
  })
  .superRefine((v, ctx) => {
    const issue = (path: string, message: string) => ctx.addIssue({ code: 'custom', path: [path], message });
    if (v.mode !== 'CASH' && (!v.reference || v.reference.length < 4)) issue('reference', 'Enter the UTR / UPI reference (at least 4 characters)');
    if (v.reference && !/^[A-Za-z0-9/-]+$/.test(v.reference)) issue('reference', 'Use letters, digits, / or - only');
    if (v.mode === 'BANK' && !v.beneficiaryKycSecretId) issue('beneficiaryKycSecretId', 'Choose the customer’s bank account');
    if (v.mode !== 'BANK' && v.beneficiaryKycSecretId) issue('beneficiaryKycSecretId', 'A bank account is only for bank transfers');
    if (v.mode === 'UPI' && !v.beneficiaryUpiSecretId) issue('beneficiaryUpiSecretId', 'Choose the customer’s UPI id');
    if (v.mode !== 'UPI' && v.beneficiaryUpiSecretId) issue('beneficiaryUpiSecretId', 'A UPI id is only for UPI payouts');
  });

/** Where a request's payment proofs are stored; the prefix is the link between a proof and its request. */
export const payoutProofPrefix = (customerId: string, requestId: string) => `vault/customers/${customerId}/payout-proofs/${requestId}/`;

/**
 * Checks a proof can be attached to this request's payout: a PAYMENT_PROOF of this customer uploaded for THIS request
 * (its key prefix, set by uploadPayoutProof) by the payout's PREPARER (I-1: the evidence is the preparer's; the second
 * person only checks it — DB trigger payouts_proof_by_preparer repeats this), not a loan document, and not the proof of
 * another live payout. Returns who uploaded it.
 */
async function assertProof(
  db: DbOrTx,
  documentId: string,
  link: { customerId: string | null; requestId: string; preparedBy: string; payoutId?: string },
): Promise<{ uploadedBy: string }> {
  const refuse = (): never => {
    throw new ValidationError('The payment proof was not uploaded for this payout. Upload it again.', { proofDocumentId: 'Upload the payment proof again' });
  };
  const [doc] = await db
    .select({ type: documents.type, customerId: documents.customerId, loanId: documents.loanId, s3Key: documents.s3Key, uploadedBy: documents.uploadedBy, sha256: documents.sha256 })
    .from(documents)
    .where(eq(documents.id, documentId));
  if (!doc || !link.customerId || doc.type !== 'PAYMENT_PROOF' || doc.customerId !== link.customerId || doc.loanId) return refuse();
  if (!doc.s3Key.startsWith(payoutProofPrefix(link.customerId, link.requestId))) return refuse();
  const others = await db
    .select({ id: payouts.id })
    .from(payouts)
    .where(and(eq(payouts.proofDocumentId, documentId), ne(payouts.status, 'CANCELLED'), link.payoutId ? ne(payouts.id, link.payoutId) : undefined));
  if (others.length > 0) return refuse();
  // Money M-3: the same file (by its content hash) never evidences two live payouts.
  const sameFile = await db
    .select({ id: payouts.id })
    .from(payouts)
    .innerJoin(documents, eq(documents.id, payouts.proofDocumentId))
    .where(and(eq(documents.sha256, doc.sha256), ne(documents.id, documentId), ne(payouts.status, 'CANCELLED'), link.payoutId ? ne(payouts.id, link.payoutId) : undefined));
  if (sameFile.length > 0) {
    throw new ValidationError('This payment proof is already attached to another payout. Upload the proof of this transfer.', { proofDocumentId: 'Upload the proof of this transfer' });
  }
  return { uploadedBy: doc.uploadedBy };
}

const referenceUsed = () => {
  const message = 'This UTR / UPI reference is already used by another payout. Check the reference of this transfer.';
  return new ValidationError(message, { reference: message });
};

/** Money M-3: one bank / UPI transfer (its reference, case-insensitive) evidences one live payout (DB: payouts_reference_once). */
async function assertReferenceUnused(db: DbOrTx, reference: string): Promise<void> {
  const [used] = await db
    .select({ id: payouts.id })
    .from(payouts)
    .where(and(sql`upper(${payouts.reference}) = upper(${reference})`, ne(payouts.mode, 'CASH'), ne(payouts.status, 'CANCELLED')))
    .limit(1);
  if (used) throw referenceUsed();
}

/**
 * Decision Q5: a UPI payout goes only to the customer's own current UPI id saved in the vault (kind UPI_ID); refuses a
 * replaced or someone else's id (the DB trigger payouts_accounts_check repeats it).
 */
async function assertBeneficiaryUpi(db: DbOrTx, secretId: string, customerId: string | null, message: string): Promise<void> {
  const [sec] = await db.select().from(kycSecrets).where(eq(kycSecrets.id, secretId));
  if (!sec || sec.kind !== 'UPI_ID' || !customerId || sec.customerId !== customerId || sec.supersededAt) {
    throw new ValidationError(message, { beneficiaryUpiSecretId: message });
  }
}

/** A customer's current bank account in the vault (BANK payouts); refuses a replaced or someone else's account. */
async function assertBeneficiaryBank(db: DbOrTx, secretId: string, customerId: string | null, message: string): Promise<void> {
  const [sec] = await db.select().from(kycSecrets).where(eq(kycSecrets.id, secretId));
  if (!sec || sec.kind !== 'BANK_ACCOUNT' || !customerId || sec.customerId !== customerId || sec.supersededAt) {
    throw new ValidationError(message, { beneficiaryKycSecretId: message });
  }
}

/**
 * payout.prepare (Accounts): PreparePayoutInput for a request waiting on its PAYOUT_PREPARE step. Amount, loan and concern
 * from payoutTermsFor (Stage 3b dispatcher: GOLD_LOAN = the request amount, its 3a checks; 3b types ask their track);
 * purpose = the request type's (registry), beneficiary CUSTOMER; cash block (assertCashAllowed);
 * funding check hook; inserts payouts (PREPARED) and completes the step (completePayoutStep — which writes its
 * approvals row) in one transaction; audit 'payout.prepared'.
 */
export async function preparePayout(db: DbOrTx, actor: Actor, input: unknown, funding: FundingCheck = noFundingCheck): Promise<{ payoutId: string }> {
  assertCan(actor, 'payout.prepare');
  const v = parseInput(prepareSchema, input);
  return db.transaction(async (tx) => {
    const r = await lockRequest(tx, v.requestId);
    if (!r) throw new NotFoundError('This request was not found.');
    assertCan(actor, 'payout.prepare', { branchId: r.branchId });
    const purpose = requestTypeEntry(r.type).payoutPurpose;
    if (!purpose) throw new ValidationError('This request has no payout.');
    if (v.purpose !== purpose) throw new ValidationError('This payout’s purpose does not match its request.', { purpose: 'Choose the request’s purpose' });
    if (r.version !== v.expectedVersion) throw new StaleEditError();
    const step = await currentChainStep(tx, r);
    if (r.status !== 'PENDING' || step?.kind !== 'PAYOUT_PREPARE') throw new ConflictError('This request is not waiting for a payout to be prepared.');
    assertDifferentPeople(r.raisedBy, actor.staffId, 'raise a request and prepare its payout');
    const terms = await payoutTermsFor(tx, actor, r);
    const amountPaise = terms.amountPaise;

    const [acc] = await tx.select().from(ledgerAccounts).where(eq(ledgerAccounts.id, v.sourceAccountId));
    const sourceOk = acc?.active && (v.mode === 'CASH' ? acc.kind === 'CASH' && acc.branchId === r.branchId : acc.kind === 'BANK');
    if (!sourceOk) {
      const message = v.mode === 'CASH' ? 'Choose the cash account of this branch.' : 'Choose one of MMGC’s bank accounts.';
      throw new ValidationError(message, { sourceAccountId: message });
    }
    assertSourceAvailable(acc!);
    if (v.beneficiaryKycSecretId) await assertBeneficiaryBank(tx, v.beneficiaryKycSecretId, r.customerId, 'Choose a current bank account of this customer.');
    if (v.beneficiaryUpiSecretId) await assertBeneficiaryUpi(tx, v.beneficiaryUpiSecretId, r.customerId, 'Choose a current UPI id of this customer.');
    if (v.proofDocumentId) {
      const { uploadedBy } = await assertProof(tx, v.proofDocumentId, { customerId: r.customerId, requestId: r.id, preparedBy: actor.staffId });
      if (uploadedBy !== actor.staffId) {
        throw new ValidationError('Attach a payment proof you uploaded yourself.', { proofDocumentId: 'Upload the payment proof yourself' });
      }
    }
    if (v.mode !== 'CASH' && v.reference) await assertReferenceUnused(tx, v.reference);
    await assertCashAllowed(tx, amountPaise, v.mode);
    // Stage 7 · G: the funding check again at prepare, for request types in scope (E).
    await assertFundedAtPrepare(tx, { id: r.id, type: r.type, branchId: r.branchId }, amountPaise);
    if (terms.concernId) {
      const f = await funding({ branchId: r.branchId, concernId: terms.concernId, amountPaise, mode: v.mode });
      if (!f.ok) throw new ValidationError(f.message);
    }

    let payoutId: string;
    try {
      const [p] = await tx
        .insert(payouts)
        .values({
          requestId: r.id, purpose, beneficiaryType: 'CUSTOMER', customerId: r.customerId, branchId: r.branchId, amountPaise, loanId: terms.loanId,
          mode: v.mode, reference: v.reference, proofDocumentId: v.proofDocumentId, sourceAccountId: acc!.id,
          beneficiaryKycSecretId: v.beneficiaryKycSecretId, beneficiaryUpiSecretId: v.beneficiaryUpiSecretId, preparedBy: actor.staffId,
        })
        .returning({ id: payouts.id });
      payoutId = p!.id;
    } catch (e) {
      if (isUniqueViolation(e) && violatedConstraint(e) === 'payouts_reference_once') throw referenceUsed();
      if (isUniqueViolation(e)) throw new ConflictError('A payout for this request has already been prepared.');
      throw e;
    }
    await completePayoutStep(tx, actor, { requestId: r.id, expectedVersion: r.version, kind: 'PAYOUT_PREPARE' });
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'payout.prepared', entityType: 'payout', entityId: payoutId,
      after: { requestId: r.id, ref: r.ref, amountPaise, mode: v.mode, purpose: v.purpose, reference: v.reference, proof: Boolean(v.proofDocumentId), sourceCode: acc!.code },
      ip: actor.ip,
    });
    return { payoutId };
  });
}

/**
 * payout.prepare: the branch cash account of a request's branch, created on first use (CASH:<branch>). Called when a
 * cash payout is prepared, never on a page load.
 */
export async function ensurePayoutCashAccount(db: DbOrTx, actor: Actor, requestId: string): Promise<{ id: string }> {
  assertCan(actor, 'payout.prepare');
  if (!z.uuid().safeParse(requestId).success) throw new NotFoundError('This request was not found.');
  const [r] = await db.select({ branchId: requests.branchId }).from(requests).where(eq(requests.id, requestId));
  if (!r) throw new NotFoundError('This request was not found.');
  assertCan(actor, 'payout.prepare', { branchId: r.branchId });
  const { id } = await ensureBranchCashAccount(db, r.branchId);
  return { id };
}

// ---------- check (= booking) ----------

const checkSchema = z.object({
  payoutId: uuid('Pick a payout'),
  expectedVersion: version,
  /** D-4 (optional): photos of the whole lot taken at the counter (uploadPayoutLotPhoto); else the jewels' appraisal photos. */
  referencePhotoKeys: z.array(z.string().max(300)).max(8, 'At most 8 photos of the lot').optional(),
});

/**
 * payout.check + loans.book: a different person than the preparer (service + DB CHECK + approvals differentFrom).
 * One transaction: assertCashAllowed again (the limit may have changed since prepare; the DB trigger re-checks at PAID
 * too) → payout checked → completePayout (Stage 3b dispatcher: GOLD_LOAN → bookGoldLoan; 3b purposes → their track)
 * → payout PAID with loan + ledger transaction (BANK / UPI need the proof
 * document — DB CHECK payouts_proof) → completePayoutStep(PAYOUT_CHECK) → audit. Database work only (I6): the booking
 * writes the loan's documents outbox row (loan_document_jobs); the PDFs are generated after the commit (the action's
 * after-commit run, else the worker's loan-documents job — D-7).
 */
export async function checkPayout(db: DbOrTx, actor: Actor, input: unknown): Promise<PayoutCompletion> {
  assertCan(actor, 'payout.check');
  assertCan(actor, 'loans.book');
  const v = parseInput(checkSchema, input);
  const booked = await db.transaction(async (tx) => {
    const p = await lockPayout(tx, v.payoutId);
    if (!p) throw new NotFoundError('This payout was not found.');
    assertCan(actor, 'payout.check', { branchId: p.branchId });
    assertCan(actor, 'loans.book', { branchId: p.branchId });
    if (p.status !== 'PREPARED') throw new ConflictError('This payout was already checked or cancelled.');
    if (p.version !== v.expectedVersion) throw new StaleEditError();
    assertDifferentPeople(p.preparedBy, actor.staffId, 'prepare and check the same payout');
    const r = await lockRequest(tx, p.requestId);
    if (!r) throw new NotFoundError('This request was not found.');
    assertDifferentPeople(r.raisedBy, actor.staffId, 'raise a request and check its payout');
    const step = await currentChainStep(tx, r);
    if (r.status !== 'PENDING' || step?.kind !== 'PAYOUT_CHECK') throw new ConflictError('This request is not waiting for its payout to be checked.');
    if (p.mode !== 'CASH' && !p.proofDocumentId) {
      throw new ValidationError('Attach the bank or UPI payment proof before checking this payout.', { proofDocumentId: 'Attach the payment proof' });
    }
    if (p.proofDocumentId) {
      // I-1: the checker never supplied the evidence they check (DB trigger payouts_proof_by_preparer repeats it at PAID).
      const { uploadedBy } = await assertProof(tx, p.proofDocumentId, { customerId: p.customerId, requestId: r.id, preparedBy: p.preparedBy, payoutId: p.id });
      assertDifferentPeople(uploadedBy, actor.staffId, 'upload a payment proof and check it');
    }
    // The beneficiary account may have been replaced or removed since the payout was prepared.
    if (p.beneficiaryKycSecretId) {
      await assertBeneficiaryBank(tx, p.beneficiaryKycSecretId, p.customerId,
        'The customer’s bank account changed after this payout was prepared. Cancel the payout and prepare it again.');
    }
    // Decision Q5: likewise the customer's UPI id.
    if (p.beneficiaryUpiSecretId) {
      await assertBeneficiaryUpi(tx, p.beneficiaryUpiSecretId, p.customerId,
        'The customer’s UPI id changed after this payout was prepared. Cancel the payout and prepare it again.');
    }
    await assertCashAllowed(tx, p.amountPaise, p.mode);
    // Stage 8 · A: above payments.checkerThresholds only the Accounts Head checks.
    await assertCheckerAllowed(tx, actor, p.amountPaise);
    // Stage 5 (PO v6 stage5 Q1): an account marked unavailable after preparing is refused at the check too (DB repeats it).
    const [src] = await tx.select().from(ledgerAccounts).where(eq(ledgerAccounts.id, p.sourceAccountId));
    if (src) assertSourceAvailable(src);

    // D-4 counter photos of the whole lot (optional, GOLD_LOAN): only this payout's keys.
    const counter = v.referencePhotoKeys ?? [];
    if (counter.some((k) => !isPayoutLotPhotoKey(p.id, k))) {
      throw new ValidationError('Those lot photos do not belong to this payout. Take them again.', { referencePhotoKeys: 'Take the lot photos again' });
    }
    const done = await completePayout(tx, actor, { payout: p, request: r, businessDate: todayIST(), referencePhotoKeys: counter });
    await tx
      .update(payouts)
      .set({ status: 'PAID', checkedBy: actor.staffId, checkedAt: new Date(), loanId: done.loanId ?? p.loanId, ledgerTransactionId: done.ledgerTransactionId, version: p.version + 1 })
      .where(and(eq(payouts.id, p.id), eq(payouts.version, p.version)));
    await completePayoutStep(tx, actor, { requestId: r.id, expectedVersion: r.version, kind: 'PAYOUT_CHECK' });
    await closePayoutUncheckedItems(tx, p.id);
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'payout.checked', entityType: 'payout', entityId: p.id,
      after: {
        requestId: r.id, ref: r.ref, amountPaise: p.amountPaise, mode: p.mode, completed: done.kind, loanId: done.loanId,
        subHead: 'subHead' in done ? done.subHead : null, ledgerTransactionId: done.ledgerTransactionId,
      },
      ip: actor.ip,
    });
    return done;
  });
  return booked;
}

/** D-4: where the counter photos of a payout's whole lot are kept until the lot exists (the key is the link). */
export const payoutLotPhotoPrefix = (payoutId: string) => `vault/payouts/${payoutId}/lot/`;
/**
 * Security m2: exactly a key uploadPayoutLotPhoto makes for THIS payout (prefix + a fresh uuid + its extension) — never
 * just a prefix, so `…/lot/../../customers/…` or any other object can never become a lot's reference photo.
 */
export const isPayoutLotPhotoKey = (payoutId: string, key: string): boolean =>
  new RegExp(`^vault/payouts/${payoutId}/lot/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\\.(jpg|png|webp)$`).test(key) && z.uuid().safeParse(payoutId).success;
export const LOT_PHOTO_MAX_BYTES = 10 * 1024 * 1024;
const LOT_PHOTO_EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };

/**
 * D-4: payout.check — stores one photo of the whole lot, taken at the counter before checking (jpeg/png/webp by its
 * bytes, ≤ 10 MB, ≤ 40 MP, camera metadata removed). Storage only (no row): the key, under payoutLotPhotoPrefix, is
 * passed to checkPayout, which makes those photos the lot's reference photos. Audit 'payout.lot_photo_uploaded'.
 */
export async function uploadPayoutLotPhoto(
  db: DbOrTx, s3: S3, actor: Actor, input: { payoutId: string; file: { bytes: Uint8Array; mime: string } },
): Promise<{ key: string }> {
  assertCan(actor, 'payout.check');
  if (!z.uuid().safeParse(input.payoutId).success) throw new NotFoundError('This payout was not found.');
  const notPhoto = 'Use a JPEG, PNG or WebP photo.';
  if (input.file.bytes.byteLength === 0 || input.file.bytes.byteLength > LOT_PHOTO_MAX_BYTES) {
    throw new ValidationError('The photo must be at most 10 MB.', { lotPhoto: 'At most 10 MB' });
  }
  const mime = sniffProofMime(input.file.bytes);
  if (!mime || !LOT_PHOTO_EXT[mime]) throw new ValidationError(notPhoto, { lotPhoto: notPhoto });
  const size = checkPhotoSize(input.file.bytes, mime);
  if (size !== 'ok') throw new ValidationError('This photo cannot be used (unreadable or too large). Take it again.', { lotPhoto: 'Take it again' });
  const [p] = await db.select({ id: payouts.id, status: payouts.status, branchId: payouts.branchId, preparedBy: payouts.preparedBy }).from(payouts).where(eq(payouts.id, input.payoutId));
  if (!p) throw new NotFoundError('This payout was not found.');
  assertCan(actor, 'payout.check', { branchId: p.branchId });
  // The counter photos are the checker's (the second person): never the preparer's.
  assertDifferentPeople(p.preparedBy, actor.staffId, 'prepare a payout and take its lot photos');
  if (p.status !== 'PREPARED') throw new ConflictError('This payout was already checked or cancelled.');
  const key = `${payoutLotPhotoPrefix(p.id)}${randomUUID()}.${LOT_PHOTO_EXT[mime]}`;
  // Storage first, before any lock or audit row (I6); the audit row records the key.
  await putObject(s3, filesBucket(), key, stripPhotoMetadata(input.file.bytes, mime), mime);
  await recordAudit(db, { actorStaffId: actor.staffId, action: 'payout.lot_photo_uploaded', entityType: 'payout', entityId: p.id, after: { key, mime }, ip: actor.ip });
  return { key };
}

// ---------- cancel ----------

const cancelSchema = z.object({
  payoutId: uuid('Pick a payout'),
  expectedVersion: version,
  reason: z.string().trim().min(3, 'Say why the payout is cancelled (at least 3 characters)').max(500, 'At most 500 characters'),
});

/** CancelPayoutInput: a PREPARED payout is cancelled (reason); the request starts a new round at PAYOUT_PREPARE (D-1). */
export async function cancelPayout(db: DbOrTx, actor: Actor, input: unknown): Promise<void> {
  if (!can(actor, 'payout.prepare') && !can(actor, 'payout.check')) throw new ForbiddenError();
  const v = parseInput(cancelSchema, input);
  await db.transaction(async (tx) => {
    const p = await lockPayout(tx, v.payoutId);
    if (!p) throw new NotFoundError('This payout was not found.');
    if (!can(actor, 'payout.prepare', { branchId: p.branchId }) && !can(actor, 'payout.check', { branchId: p.branchId })) throw new ForbiddenError();
    if (p.status !== 'PREPARED') throw new ConflictError('Only a payout that has not been checked can be cancelled.');
    if (p.version !== v.expectedVersion) throw new StaleEditError();
    await tx
      .update(payouts)
      .set({ status: 'CANCELLED', cancelledBy: actor.staffId, cancelledAt: new Date(), cancelReason: v.reason, version: p.version + 1 })
      .where(eq(payouts.id, p.id));
    await closePayoutUncheckedItems(tx, p.id);
    const r = await lockRequest(tx, p.requestId);
    if (r && r.status === 'PENDING') {
      // D-1 (controller decision): the request starts a NEW ROUND at its PAYOUT_PREPARE step, so the next prepare and
      // check get their own approvals rows (one per request, round and step) and the next payout its own round
      // (UNIQUE payouts (request_id, request_round)). Who approved the earlier round still may not prepare or check it.
      const steps = await chainSteps(tx, r);
      const prepare = steps.find((s) => s.kind === 'PAYOUT_PREPARE');
      if (prepare) {
        const sla = (await getSetting(tx, 'sla.hours')) as Record<string, number | undefined>;
        const hours = sla[prepare.slaKey];
        const now = new Date();
        // sla.hours has operational placeholder defaults (Settings); a step missing from a saved value gets no deadline.
        const dueAt = typeof hours === 'number' ? new Date(now.getTime() + hours * 3_600_000) : null;
        const round = r.round + 1;
        await tx
          .update(requests)
          .set({
            round, currentStep: prepare.code, assigneeRole: prepare.assigneeRole, assigneeStaffId: null, stepStartedAt: now,
            slaDueAt: dueAt, escalationLevel: 0, escalatedAt: null, version: r.version + 1,
          })
          .where(eq(requests.id, r.id));
        const [h] = await tx.select({ n: max(requestHistory.seq) }).from(requestHistory).where(eq(requestHistory.requestId, r.id));
        await tx.insert(requestHistory).values({
          requestId: r.id, seq: (h?.n ?? 0) + 1, action: 'REASSIGNED', actorStaffId: actor.staffId, round, fromStep: r.currentStep,
          toStep: prepare.code, fromStatus: 'PENDING', toStatus: 'PENDING', reason: `Payout cancelled: ${v.reason}`,
          details: { payoutId: p.id, fromRound: r.round },
        });
        if (r.currentStep) await completeActionItemsByDedupeKey(tx, `workflow.step:${r.id}:${r.round}:${r.currentStep}`, actor.staffId);
        await createActionItem(tx, {
          kind: 'workflow.stepPending', assigneeRole: prepare.assigneeRole, branchId: r.branchId, entityType: 'request', entityId: r.id,
          href: '/accounts/payouts', params: { ref: r.ref, step: prepare.code, customer: (await tx.select({ cid: customers.cid }).from(customers).where(eq(customers.id, requestCustomerId(r))))[0]?.cid ?? '' }, dedupeKey: `workflow.step:${r.id}:${round}:${prepare.code}`,
          dueAt,
        });
      }
    }
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'payout.cancelled', entityType: 'payout', entityId: p.id,
      after: { requestId: p.requestId, amountPaise: p.amountPaise, mode: p.mode }, reason: v.reason, ip: actor.ip,
    });
  });
}

// ---------- proof ----------

/** Files accepted as payment proof (same allowlist as customer documents). */
export const PAYMENT_PROOF_MIME_TYPES: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'application/pdf': 'pdf' };
export const PAYMENT_PROOF_MAX_BYTES = 10 * 1024 * 1024;

/** A file name safe to keep and to send back in Content-Disposition (letters, digits, . _ - only; ≤ 100 chars). */
export function safeFileName(name: string | null | undefined, fallback: string): string {
  const cleaned = (name ?? '').normalize('NFKD').replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^[._]+/, '').slice(0, 100);
  return cleaned || fallback;
}

/**
 * payout.prepare: stores a bank / UPI payment proof (screenshot or PDF ≤ 10 MB) as the customer's PAYMENT_PROOF
 * document under payoutProofPrefix(customer, request) — the link to its request — for a GOLD_LOAN request waiting
 * at its payout steps. The type is sniffed from the bytes (stored as sniffed); a photo's camera metadata (EXIF incl.
 * GPS, XMP, text chunks) is removed before it is stored, as for jewel and lot photos. The object is written first; if
 * the database write fails it is deleted again, so no row ever points at a missing file. When the caller's own
 * transaction may still fail at commit (the route's idempotency transaction), `onStored` hands it the key so it can
 * remove the object then (discardUncommittedProof).
 */
export async function uploadPayoutProof(
  db: DbOrTx,
  s3: S3,
  actor: Actor,
  input: { requestId: string; file: { bytes: Uint8Array; mime: string; name?: string | null } },
  hooks: { onStored?: (s3Key: string) => void } = {},
): Promise<{ documentId: string }> {
  assertCan(actor, 'payout.prepare');
  if (!z.uuid().safeParse(input.requestId).success) throw new NotFoundError('This request was not found.');
  const notAllowed = 'Upload a JPEG, PNG, WebP image or a PDF.';
  if (!PAYMENT_PROOF_MIME_TYPES[input.file.mime]) throw new ValidationError(notAllowed, { proof: notAllowed });
  if (input.file.bytes.byteLength === 0 || input.file.bytes.byteLength > PAYMENT_PROOF_MAX_BYTES) {
    throw new ValidationError('The proof must be a file of at most 10 MB.', { proof: 'The file must be at most 10 MB' });
  }
  const mime = sniffProofMime(input.file.bytes);
  if (!mime) throw new ValidationError(`This file is not an image or a PDF. ${notAllowed}`, { proof: notAllowed });
  const [r] = await db.select().from(requests).where(eq(requests.id, input.requestId));
  if (!r) throw new NotFoundError('This request was not found.');
  assertCan(actor, 'payout.prepare', { branchId: r.branchId });
  const step = await currentChainStep(db, r);
  if (!(PAYOUT_REQUEST_TYPES as readonly string[]).includes(r.type) || r.status !== 'PENDING' || (step?.kind !== 'PAYOUT_PREPARE' && step?.kind !== 'PAYOUT_CHECK')) {
    throw new ConflictError('This request is not waiting for a payout.');
  }
  if (step?.kind === 'PAYOUT_CHECK') {
    // I-1: once prepared, only the preparer supplies the proof (the checker never supplies the evidence they check).
    const [live] = await db.select({ preparedBy: payouts.preparedBy }).from(payouts).where(and(eq(payouts.requestId, r.id), eq(payouts.status, 'PREPARED')));
    if (!live || live.preparedBy !== actor.staffId) throw new ForbiddenError('Only the person who prepared this payout can upload its payment proof.');
  }
  const documentId = randomUUID();
  const ext = PAYMENT_PROOF_MIME_TYPES[mime]!;
  const s3Key = `${payoutProofPrefix(requestCustomerId(r), r.id)}${documentId}.${ext}`;
  // Security m3: a phone photo of a bank slip keeps no GPS / camera metadata (a PDF is stored as uploaded).
  const bytes = mime === 'application/pdf' ? input.file.bytes : stripPhotoMetadata(input.file.bytes, mime);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  await putObject(s3, filesBucket(), s3Key, bytes, mime);
  hooks.onStored?.(s3Key);
  try {
    await db.transaction(async (tx) => {
      await tx.insert(documents).values({
        id: documentId, customerId: requestCustomerId(r), type: 'PAYMENT_PROOF', category: 'PAYMENT', s3Key, sha256, mime,
        sizeBytes: bytes.byteLength, originalName: input.file.name ? safeFileName(input.file.name, `payment-proof.${ext}`) : null,
        uploadedBy: actor.staffId,
      });
      await recordAudit(tx, {
        actorStaffId: actor.staffId, action: 'payout.proof_uploaded', entityType: 'document', entityId: documentId,
        after: { requestId: r.id, ref: r.ref, mime, sizeBytes: bytes.byteLength }, ip: actor.ip,
      });
    });
  } catch (e) {
    await deleteObjects(s3, filesBucket(), [s3Key]).catch(() => {
      console.error('[payout] orphan proof object could not be removed', { documentId });
    });
    throw e;
  }
  return { documentId };
}

/**
 * Money M-5 / security m12: removes a proof object whose document row never committed (the caller's transaction failed
 * after uploadPayoutProof wrote the object). The row is looked up first on the pool, so an object a committed row points
 * at is never removed. Best effort: a failure is logged (key-free) and the object waits for the Stage 10 orphan sweep.
 */
export async function discardUncommittedProof(db: DbOrTx, s3: S3, s3Key: string): Promise<void> {
  try {
    const [row] = await db.select({ id: documents.id }).from(documents).where(eq(documents.s3Key, s3Key));
    if (!row) await deleteObjects(s3, filesBucket(), [s3Key]);
  } catch (e) {
    console.error('[payout] uncommitted proof object could not be removed', { name: e instanceof Error ? e.name : typeof e });
  }
}

const attachSchema = z.object({ payoutId: uuid('Pick a payout'), expectedVersion: version, proofDocumentId: uuid('Upload the payment proof') });

/**
 * payout.prepare, and only the payout's PREPARER (I-1, PDF §13.1: one person prepares, another checks — the proof is the
 * preparer's evidence): attaches (or replaces) the proof of a PREPARED payout before it is checked, with a proof the
 * preparer uploaded. Audit 'payout.proof_attached'.
 */
export async function attachPayoutProof(db: DbOrTx, actor: Actor, input: unknown): Promise<void> {
  assertCan(actor, 'payout.prepare');
  const v = parseInput(attachSchema, input);
  await db.transaction(async (tx) => {
    const p = await lockPayout(tx, v.payoutId);
    if (!p) throw new NotFoundError('This payout was not found.');
    assertCan(actor, 'payout.prepare', { branchId: p.branchId });
    if (p.preparedBy !== actor.staffId) throw new ForbiddenError('Only the person who prepared this payout can attach its payment proof.');
    if (p.status !== 'PREPARED') throw new ConflictError('The proof can only be changed before the payout is checked.');
    if (p.version !== v.expectedVersion) throw new StaleEditError();
    const { uploadedBy } = await assertProof(tx, v.proofDocumentId, { customerId: p.customerId, requestId: p.requestId, preparedBy: p.preparedBy, payoutId: p.id });
    if (uploadedBy !== actor.staffId) {
      throw new ValidationError('Attach a payment proof you uploaded yourself.', { proofDocumentId: 'Upload the payment proof yourself' });
    }
    await tx.update(payouts).set({ proofDocumentId: v.proofDocumentId, version: p.version + 1 }).where(eq(payouts.id, p.id));
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'payout.proof_attached', entityType: 'payout', entityId: p.id,
      before: { proofDocumentId: p.proofDocumentId }, after: { proofDocumentId: v.proofDocumentId }, ip: actor.ip,
    });
  });
}

/** payout.prepare or payout.check: the proof file of a payout (for the checker to compare with the bank). */
export async function getPayoutProofFile(db: DbOrTx, s3: S3, actor: Actor, payoutId: string): Promise<{ bytes: Uint8Array; mime: string; name: string }> {
  if (!can(actor, 'payout.prepare') && !can(actor, 'payout.check')) throw new ForbiddenError();
  if (!z.uuid().safeParse(payoutId).success) throw new NotFoundError('This payout was not found.');
  const [row] = await db
    .select({ branchId: payouts.branchId, status: payouts.status, documentId: documents.id, s3Key: documents.s3Key, mime: documents.mime, name: documents.originalName })
    .from(payouts)
    .innerJoin(documents, eq(documents.id, payouts.proofDocumentId))
    .where(eq(payouts.id, payoutId));
  if (!row) throw new NotFoundError('This payout has no proof attached.');
  if (!can(actor, 'payout.prepare', { branchId: row.branchId }) && !can(actor, 'payout.check', { branchId: row.branchId })) throw new NotFoundError();
  // The proof shows the customer's account number (a restricted image, Compliance-only on the Documents tab). Here it
  // is a per-item exemption: only this payout's proof, only while the payout waits for its check, every view audited.
  if (row.status !== 'PREPARED') throw new NotFoundError('This payout is no longer waiting for its check. Compliance can open the proof from the customer’s documents.');
  await recordAudit(db, { actorStaffId: actor.staffId, action: 'payout.proof_viewed', entityType: 'payout', entityId: payoutId, after: { documentId: row.documentId }, ip: actor.ip });
  const ext = PAYMENT_PROOF_MIME_TYPES[row.mime] ?? 'bin';
  return { bytes: await getObjectBytes(s3, filesBucket(), row.s3Key), mime: row.mime, name: safeFileName(row.name, `payment-proof.${ext}`) };
}

// ---------- lists ----------

const preparer = alias(staff, 'preparer');
const upiSecret = alias(kycSecrets, 'upi_secret');

const payoutRowCols = {
  id: payouts.id, requestId: payouts.requestId, requestRef: requests.ref, customerId: payouts.customerId, customerCid: customers.cid,
  customerName: customers.fullName, branchId: payouts.branchId, amountPaise: payouts.amountPaise, purpose: payouts.purpose,
  beneficiaryType: payouts.beneficiaryType, mode: payouts.mode, reference: payouts.reference, status: payouts.status, preparedBy: payouts.preparedBy,
  preparedByName: preparer.name, preparedAt: payouts.preparedAt, checkedBy: payouts.checkedBy, checkedAt: payouts.checkedAt, loanId: payouts.loanId,
  version: payouts.version,
};

function payoutScope(actor: Actor) {
  const viaPrepare = can(actor, 'payout.prepare') ? branchScope(actor, 'payout.prepare') : undefined;
  const viaCheck = can(actor, 'payout.check') ? branchScope(actor, 'payout.check') : undefined;
  if (viaPrepare === null || viaCheck === null) return null;
  return viaPrepare ?? viaCheck ?? actor.branchId;
}

/** payout.prepare or payout.check; waiting = PREPARED (to check) plus requests at PAYOUT_PREPARE. */
export async function listPayouts(db: DbOrTx, actor: Actor, query: { status?: 'PREPARED' | 'PAID' | 'CANCELLED' }): Promise<PayoutRow[]> {
  if (!can(actor, 'payout.prepare') && !can(actor, 'payout.check')) throw new ForbiddenError();
  const scope = payoutScope(actor);
  const rows = await db
    .select(payoutRowCols)
    .from(payouts)
    .innerJoin(requests, eq(requests.id, payouts.requestId))
    .leftJoin(customers, eq(customers.id, payouts.customerId))
    .innerJoin(preparer, eq(preparer.id, payouts.preparedBy))
    .where(and(query.status ? eq(payouts.status, query.status) : undefined, scope === null ? undefined : eq(payouts.branchId, scope)))
    .orderBy(query.status === 'PREPARED' ? asc(payouts.preparedAt) : desc(payouts.preparedAt))
    .limit(200);
  return rows.map((r) => ({ ...r, preparedByName: r.preparedByName ?? '' }));
}

/** A request waiting for its payout to be prepared, with what the prepare form needs. */
export interface PayoutPrepareRow {
  requestId: string;
  ref: string;
  version: number;
  customerId: string;
  customerCid: string;
  customerName: string;
  branchId: string;
  amountPaise: bigint;
  raisedBy: string;
  raisedByName: string;
  stepStartedAt: Date | null;
  slaDueAt: Date | null;
  /** The customer's current bank accounts (vault; last 4 digits only) for a bank transfer. */
  bankAccounts: { id: string; bankName: string | null; last4: string; ifsc: string | null }[];
  /** Decision Q5: the customer's current saved UPI ids (masked) — a UPI payout picks one of these. */
  upiIds: { id: string; masked: string }[];
  /** Accounts the money may come from (branch cash; MMGC's bank accounts). */
  sourceAccounts: { id: string; code: string; name: string; kind: string; bankName: string | null; last4: string | null }[];
  /**
   * M2 C-6: what is taken off the request's amount before it is paid out — a top-up nets the interest and penal due
   * (MMGC 1.3), an EMI loan the broken-period interest the scheme deducts — so `amountPaise` is the payout itself (what
   * preparePayout records); null when nothing is taken off.
   */
  deduction: { grossPaise: bigint; interestPaise: bigint; penalPaise: bigint } | null;
  /** Why the payout amount cannot be worked out today (preparing it is refused with the same words); null when it can. */
  amountProblem: string | null;
}

/** payout.prepare or payout.check: requests (of every type that pays out) waiting at a PAYOUT_PREPARE step (oldest first). */
export async function listPayoutsToPrepare(db: DbOrTx, actor: Actor): Promise<PayoutPrepareRow[]> {
  if (!can(actor, 'payout.prepare') && !can(actor, 'payout.check')) throw new ForbiddenError();
  const scope = payoutScope(actor);
  const raiser = alias(staff, 'raiser');
  const pending = await db
    .select({
      requestId: requests.id, ref: requests.ref, version: requests.version, type: requests.type, chainVersion: requests.chainVersion,
      currentStep: requests.currentStep, customerId: requests.customerId, customerCid: customers.cid, customerName: customers.fullName,
      branchId: requests.branchId, amountPaise: requests.amountPaise, raisedBy: requests.raisedBy, raisedByName: raiser.name,
      stepStartedAt: requests.stepStartedAt, slaDueAt: requests.slaDueAt, data: requests.data,
    })
    .from(requests)
    .innerJoin(customers, eq(customers.id, requests.customerId))
    .innerJoin(raiser, eq(raiser.id, requests.raisedBy))
    .where(and(eq(requests.status, 'PENDING'), inArray(requests.type, [...PAYOUT_REQUEST_TYPES]), scope === null ? undefined : eq(requests.branchId, scope)))
    .orderBy(asc(requests.stepStartedAt))
    .limit(500);
  // One chain definition per (type, version), however many requests are waiting.
  const chains = new Map<string, Promise<ChainStep[]>>();
  const waiting = [];
  for (const r of pending) {
    const key = `${r.type}:${r.chainVersion}`;
    if (!chains.has(key)) chains.set(key, chainSteps(db, r));
    if ((await chains.get(key))!.find((s) => s.code === r.currentStep)?.kind === 'PAYOUT_PREPARE') waiting.push(r);
  }
  if (waiting.length === 0) return [];
  const secrets = await db
    .select({
      id: kycSecrets.id, kind: kycSecrets.kind, customerId: kycSecrets.customerId, bankName: kycSecrets.bankName, last4: kycSecrets.last4,
      ifsc: kycSecrets.ifsc, upiHandle: kycSecrets.upiHandle,
    })
    .from(kycSecrets)
    .where(and(
      inArray(kycSecrets.customerId, waiting.map((w) => requestCustomerId(w))), inArray(kycSecrets.kind, ['BANK_ACCOUNT', 'UPI_ID']), isNull(kycSecrets.supersededAt),
    ));
  const sources = new Map<string, PayoutPrepareRow['sourceAccounts']>();
  for (const b of new Set(waiting.map((w) => w.branchId))) sources.set(b, await payoutSourceAccounts(db, b));
  const amounts = new Map<string, PayoutAmountPreview>();
  for (const w of waiting) amounts.set(w.requestId, await payoutAmountPreview(db, w));
  return waiting.map((w) => ({
    requestId: w.requestId, ref: w.ref, version: w.version, customerId: requestCustomerId(w), customerCid: w.customerCid, customerName: w.customerName,
    branchId: w.branchId, ...amounts.get(w.requestId)!, raisedBy: w.raisedBy, raisedByName: w.raisedByName, stepStartedAt: w.stepStartedAt,
    slaDueAt: w.slaDueAt,
    bankAccounts: secrets.filter((s) => s.customerId === requestCustomerId(w) && s.kind === 'BANK_ACCOUNT')
      .map((s) => ({ id: s.id, bankName: s.bankName, last4: s.last4, ifsc: s.ifsc })),
    upiIds: secrets.filter((s) => s.customerId === w.customerId && s.kind === 'UPI_ID').map((s) => ({ id: s.id, masked: maskUpiId(s.last4, s.upiHandle ?? '') })),
    sourceAccounts: sources.get(w.branchId) ?? [],
  }));
}

/** A prepared payout with what the checker compares (proof, source, beneficiary — last 4 only). */
export interface PayoutCheckRow extends PayoutRow {
  proofDocumentId: string | null;
  sourceAccount: { code: string; name: string };
  beneficiaryBank: { bankName: string | null; last4: string } | null;
  /** Decision Q5: the customer's saved UPI id the payout goes to, masked. */
  beneficiaryUpi: string | null;
  raisedBy: string;
}

/** payout.prepare or payout.check: PREPARED payouts waiting for the second person (oldest first). */
export async function listPayoutsToCheck(db: DbOrTx, actor: Actor): Promise<PayoutCheckRow[]> {
  if (!can(actor, 'payout.prepare') && !can(actor, 'payout.check')) throw new ForbiddenError();
  const scope = payoutScope(actor);
  const rows = await db
    .select({
      ...payoutRowCols, proofDocumentId: payouts.proofDocumentId, sourceCode: ledgerAccounts.code, sourceName: ledgerAccounts.name,
      bankName: kycSecrets.bankName, bankLast4: kycSecrets.last4, upiLast4: upiSecret.last4, upiHandle: upiSecret.upiHandle, raisedBy: requests.raisedBy,
    })
    .from(payouts)
    .innerJoin(requests, eq(requests.id, payouts.requestId))
    .leftJoin(customers, eq(customers.id, payouts.customerId))
    .innerJoin(preparer, eq(preparer.id, payouts.preparedBy))
    .innerJoin(ledgerAccounts, eq(ledgerAccounts.id, payouts.sourceAccountId))
    .leftJoin(kycSecrets, eq(kycSecrets.id, payouts.beneficiaryKycSecretId))
    .leftJoin(upiSecret, eq(upiSecret.id, payouts.beneficiaryUpiSecretId))
    .where(and(eq(payouts.status, 'PREPARED'), scope === null ? undefined : eq(payouts.branchId, scope)))
    .orderBy(asc(payouts.preparedAt))
    .limit(500);
  return rows.map(({ sourceCode, sourceName, bankName, bankLast4, upiLast4, upiHandle, ...r }) => ({
    ...r, preparedByName: r.preparedByName ?? '', sourceAccount: { code: sourceCode, name: sourceName },
    beneficiaryBank: bankLast4 ? { bankName, last4: bankLast4 } : null,
    beneficiaryUpi: upiLast4 ? maskUpiId(upiLast4, upiHandle ?? '') : null,
  }));
}

// ---------------------------------------------------------------------------------------------------------------- Stage 5

/** Plain words for a payout whose paying account Accounts marked unavailable (frozen / unusable — PO v6 stage5 Q1). */
export const SOURCE_UNAVAILABLE_MESSAGE =
  'This MMGC account is marked unavailable. Cancel this payout and prepare it again from another account.';

/**
 * Stage 5 (contracts): every payout purpose refuses an MMGC account marked unavailable, at prepare and at check (the DB
 * trigger payouts_source_available repeats it on insert and PAID). Cancelling is always allowed — that is the switch.
 */
export function assertSourceAvailable(acc: { unavailable: boolean }): void {
  if (acc.unavailable) throw new ValidationError(SOURCE_UNAVAILABLE_MESSAGE, { sourceAccountId: SOURCE_UNAVAILABLE_MESSAGE });
}

/** Plain words for the KYC hard block (decision 28 Nov: no lender is paid until the customer's KYC is verified). */
export const KYC_NOT_VERIFIED_FOR_PAYOUT_MESSAGE =
  'This customer’s KYC is not verified yet, so no money can be paid to another lender for them. Verify the KYC first (Aadhaar checked, imported record reviewed).';

/**
 * Stage 5 (contracts) — the KYC hard block, no override (decision 28 Nov): the customer's KYC is verified (none of the
 * identity flags FLAGGED_LOAN_RISK_FLAGS). Called at raise (A), at lender payout prepare and check (B); the DB repeats
 * it (customer_kyc_verified at submit, at payout insert and at PAID).
 */
export async function assertKycVerifiedForPayout(tx: DbOrTx, customerId: string): Promise<void> {
  const [c] = await tx.select({ riskFlags: customers.riskFlags }).from(customers).where(eq(customers.id, customerId));
  if (!c) throw new NotFoundError('This customer was not found.');
  if ((FLAGGED_LOAN_RISK_FLAGS as readonly string[]).some((f) => c.riskFlags.includes(f))) throw new ValidationError(KYC_NOT_VERIFIED_FOR_PAYOUT_MESSAGE);
}

/** One MMGC cash / bank account in the funding snapshot. */
export interface FundingSnapshotAccount {
  accountId: string;
  code: string;
  name: string;
  kind: 'CASH' | 'BANK';
  /** Bank accounts: the last 4 digits only. */
  last4: string | null;
  /** The account's branch (cash accounts); null for bank accounts. */
  branchId: string | null;
  /** Ledger balance (Σ DR − Σ CR), paise. */
  balancePaise: bigint;
  unavailable: boolean;
  unavailableReason: string | null;
  /** balance ≥ the amount asked about (and the account usable). */
  covers: boolean;
}
export interface FundingSnapshot {
  amountPaise: bigint;
  accounts: FundingSnapshotAccount[];
  /** Σ balances of usable accounts (active, not unavailable; cash of the asked branch only). */
  usablePaise: bigint;
}

/**
 * Stage 5 (contracts; show only — DV 5.068, spec §4.3): the balance of every active MMGC cash and bank account, the
 * unavailable ones marked, so the approver and Accounts see whether the money is there today. No block in Stage 5;
 * Stage 7 replaces it with fundingCheck (source, cost, reserves, the PDF's hard block). Read-only. Cash accounts of other
 * branches are left out (a branch's cash pays only its own payouts).
 */
export async function fundingSnapshot(db: DbOrTx, input: { branchId: string; amountPaise: bigint }): Promise<FundingSnapshot> {
  const rows = await db
    .select({
      id: ledgerAccounts.id, code: ledgerAccounts.code, name: ledgerAccounts.name, kind: ledgerAccounts.kind, last4: ledgerAccounts.bankAccountLast4,
      branchId: ledgerAccounts.branchId, unavailable: ledgerAccounts.unavailable, unavailableReason: ledgerAccounts.unavailableReason,
      balance: sql<string>`coalesce((SELECT sum(CASE WHEN e.side = 'DR' THEN e.amount_paise ELSE -e.amount_paise END) FROM ledger_entries e WHERE e.account_id = "ledger_accounts"."id"), 0)`,
    })
    .from(ledgerAccounts)
    .where(and(eq(ledgerAccounts.active, true), inArray(ledgerAccounts.kind, ['CASH', 'BANK'])))
    .orderBy(asc(ledgerAccounts.kind), asc(ledgerAccounts.code));
  const accounts = rows
    .filter((r) => r.kind === 'BANK' || r.branchId === input.branchId)
    .map((r): FundingSnapshotAccount => {
      const balancePaise = BigInt(r.balance);
      return {
        accountId: r.id, code: r.code, name: r.name, kind: r.kind as 'CASH' | 'BANK', last4: r.last4, branchId: r.branchId, balancePaise,
        unavailable: r.unavailable, unavailableReason: r.unavailableReason, covers: !r.unavailable && balancePaise >= input.amountPaise,
      };
    });
  return { amountPaise: input.amountPaise, accounts, usablePaise: accounts.filter((a) => !a.unavailable).reduce((s, a) => s + a.balancePaise, 0n) };
}
