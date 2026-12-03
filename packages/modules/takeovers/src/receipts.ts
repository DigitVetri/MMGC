// Stage 5 · A — lender receipts (PDF §7.2 step 1, §15). The photo is stored (S3 first, then one transaction: its
// LENDER_RECEIPT document + the receipt row). When takeover.aiReadReceipts is on and the person asks, the AI reads the
// photo BEFORE the row is written (a receipt's fields never change after insert — DB); the suggestion is shown with its
// confidences and nothing is used until a person confirms every figure (confirmReceipt writes them onto the lender loan;
// the DB refuses a submit with an unconfirmed AI receipt). Only the Stage 2 provider sees the photo (its masking applies).
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { documents, eq, takeoverLenderLoans, takeoverReceipts, takeovers, type DbOrTx } from '@mmgc/db';
import { confirmReceiptInputSchema, lenderReceiptAiFieldsSchema, lenderReceiptConfidencesSchema } from '@mmgc/domain';
import { stripPhotoMetadata } from '@mmgc/lending';
import {
  ConflictError, NotFoundError, SettingNotSetError, ValidationError, assertCan, can, completeActionItemsByDedupeKey, createActionItem,
  deleteObjects, filesBucket, parseInput, putObject, recordAudit, sniffDocumentMime, type Actor,
} from '@mmgc/platform';
import { requireTakeoverSetting } from './settings';
import { LENDER_ACCOUNT_PROOF_KEY } from './lender-accounts';
import type { ReceiptSuggestion, SettingMissing } from './types';

type S3Client = Parameters<typeof putObject>[0];

/** A read below this confidence is highlighted for the person to check (engineering choice; the person confirms all). */
export const RECEIPT_LOW_CONFIDENCE = 0.85;
export const RECEIPT_MAX_BYTES = 10 * 1024 * 1024;
const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'application/pdf': 'pdf' } as const;
const NOT_ALLOWED = 'Upload a JPEG, PNG, WebP photo or a PDF of at most 10 MB.';

/** The minimal AI surface used here (the Stage 2 provider's extractDocument). */
export interface ReceiptReader {
  extractDocument(input: { purpose: 'LENDER_RECEIPT'; images: { mediaType: keyof typeof EXT; dataBase64: string }[]; schemaName: 'LENDER_RECEIPT' },
    ctx?: { staffId?: string | null; entityType?: string; entityId?: string }): Promise<{ fields: Record<string, { value: string | null; confidence: number }> }>;
}

export interface ReceiptFile { bytes: Uint8Array; mime: string }

/** Sniffs the type, refuses anything else, strips photo metadata. */
export function cleanUpload(file: ReceiptFile): { bytes: Uint8Array; mime: keyof typeof EXT } {
  if (file.bytes.byteLength === 0 || file.bytes.byteLength > RECEIPT_MAX_BYTES) throw new ValidationError(NOT_ALLOWED, { file: NOT_ALLOWED });
  const mime = sniffDocumentMime(file.bytes);
  if (!mime) throw new ValidationError(NOT_ALLOWED, { file: NOT_ALLOWED });
  return { mime, bytes: mime === 'application/pdf' ? file.bytes : stripPhotoMetadata(file.bytes, mime) };
}

const grams = (v: string | null) => {
  if (v === null) return null;
  const n = Number(v.replace(/[^0-9.]/g, ''));
  return Number.isFinite(n) && n > 0 ? Math.round(n * 1000) : null;
};
const rupeesToPaise = (v: string | null) => {
  if (v === null) return null;
  const m = /^(\d+)(?:\.(\d{1,2}))?$/.exec(v.replace(/[,\s₹]/g, ''));
  return m ? (BigInt(m[1]!) * 100n + BigInt((m[2] ?? '0').padEnd(2, '0'))).toString() : null;
};
const isoDate = (v: string | null) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);

/** The AI's read of a receipt photo, as stored (fields + confidences). Runs outside any transaction. */
export async function aiReadReceiptPhoto(ai: ReceiptReader, file: { bytes: Uint8Array; mime: keyof typeof EXT }, ctx: { staffId: string; takeoverId: string }) {
  const r = await ai.extractDocument(
    { purpose: 'LENDER_RECEIPT', schemaName: 'LENDER_RECEIPT', images: [{ mediaType: file.mime, dataBase64: Buffer.from(file.bytes).toString('base64') }] },
    { staffId: ctx.staffId, entityType: 'takeover', entityId: ctx.takeoverId },
  );
  const f = (k: string) => r.fields[k]?.value ?? null;
  const c = (k: string) => r.fields[k]?.confidence ?? 0;
  const items = f('itemCount') === null ? null : Number.parseInt(f('itemCount')!, 10);
  const fields = lenderReceiptAiFieldsSchema.parse({
    lenderName: f('lenderName'), lenderLoanNo: f('lenderLoanNo'), loanDate: isoDate(f('loanDate')), grossMg: grams(f('grossWeightGrams')),
    netMg: grams(f('netWeightGrams')), itemCount: Number.isSafeInteger(items) && items! > 0 ? items : null, closingPaise: rupeesToPaise(f('closingAmountRupees')),
    jewels: [],
  });
  const confidences = lenderReceiptConfidencesSchema.parse({
    lenderName: c('lenderName'), lenderLoanNo: c('lenderLoanNo'), loanDate: c('loanDate'), grossMg: c('grossWeightGrams'), netMg: c('netWeightGrams'),
    itemCount: c('itemCount'), closingPaise: c('closingAmountRupees'),
  });
  return { fields, confidences };
}

const uploadReceiptInputSchema = z.object({
  lenderLoanId: z.uuid(), documentId: z.uuid(), s3Key: z.string().min(1), mime: z.enum(['image/jpeg', 'image/png', 'image/webp', 'application/pdf']),
  sha256: z.string().regex(/^[0-9a-f]{64}$/), sizeBytes: z.number().int().positive(), isDuplicate: z.boolean(),
  ai: z.object({ fields: lenderReceiptAiFieldsSchema, confidences: lenderReceiptConfidencesSchema }).nullable(),
});

/** The DRAFT takeover of a line, for a change by someone who may raise it (branch-scoped). */
async function draftOfLine(db: DbOrTx, actor: Actor, lenderLoanId: string, lock = false) {
  const q = db.select({ t: takeovers, lineId: takeoverLenderLoans.id }).from(takeoverLenderLoans)
    .innerJoin(takeovers, eq(takeovers.id, takeoverLenderLoans.takeoverId)).where(eq(takeoverLenderLoans.id, lenderLoanId));
  const [row] = lock ? await q.for('update', { of: takeovers }) : await q;
  if (!row || !can(actor, 'takeover.view', { branchId: row.t.branchId })) throw new NotFoundError('This lender loan was not found.');
  assertCan(actor, 'takeover.raise', { branchId: row.t.branchId });
  if (row.t.status !== 'DRAFT') throw new ValidationError('This takeover was sent for approval; its receipts can no longer be changed.');
  return row.t;
}

/** Where a takeover's receipts are stored. */
export const receiptKey = (customerId: string, takeoverId: string, documentId: string, mime: keyof typeof EXT) =>
  `vault/customers/${customerId}/takeovers/${takeoverId}/${documentId}.${EXT[mime]}`;

/** takeover.raise — the stored photo becomes the line's receipt (document + row) in one transaction; AI reads wait for a person. */
export async function uploadReceipt(db: DbOrTx, actor: Actor, input: unknown): Promise<{ receiptId: string; documentId: string }> {
  assertCan(actor, 'takeover.raise');
  const inp = parseInput(uploadReceiptInputSchema, input);
  return db.transaction(async (tx) => {
    const t = await draftOfLine(tx, actor, inp.lenderLoanId, true);
    if (!inp.s3Key.startsWith(`vault/customers/${t.customerId}/takeovers/${t.id}/`)) throw new ValidationError('Upload the receipt again.');
    await tx.insert(documents).values({
      id: inp.documentId, customerId: t.customerId, type: 'LENDER_RECEIPT', category: 'TAKEOVER', s3Key: inp.s3Key, sha256: inp.sha256,
      mime: inp.mime, sizeBytes: inp.sizeBytes, originalName: null, uploadedBy: actor.staffId,
    });
    const [r] = await tx.insert(takeoverReceipts).values({
      lenderLoanId: inp.lenderLoanId, documentId: inp.documentId, source: inp.ai ? 'AI' : 'MANUAL', aiFields: inp.ai?.fields ?? null,
      aiConfidences: inp.ai?.confidences ?? null, isDuplicate: inp.isDuplicate, createdBy: actor.staffId,
    }).returning({ id: takeoverReceipts.id });
    if (inp.ai) {
      await createActionItem(tx, {
        kind: 'takeover.receiptToConfirm', assigneeStaffId: actor.staffId, entityType: 'takeover', entityId: t.id, href: `/takeovers/${t.id}`,
        params: { ref: t.ref }, dedupeKey: `takeover.receiptToConfirm:${t.id}`,
      });
    }
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'takeover.receipt_uploaded', entityType: 'takeover', entityId: t.id,
      after: { receiptId: r!.id, documentId: inp.documentId, source: inp.ai ? 'AI' : 'MANUAL', isDuplicate: inp.isDuplicate, mime: inp.mime }, ip: actor.ip,
    });
    return { receiptId: r!.id, documentId: inp.documentId };
  });
}

/**
 * The route's whole upload: clean the file, store it, read it with the AI when asked (and allowed), then uploadReceipt.
 * The stored object is removed again when the transaction fails.
 */
export async function storeReceipt(
  db: DbOrTx, s3: S3Client, actor: Actor,
  input: { lenderLoanId: string; file: ReceiptFile; isDuplicate: boolean; readWithAi: boolean; ai: ReceiptReader | null },
): Promise<{ receiptId: string; documentId: string; aiRead: boolean }> {
  const t = await draftOfLine(db, actor, input.lenderLoanId);
  const clean = cleanUpload(input.file);
  let ai: { fields: z.infer<typeof lenderReceiptAiFieldsSchema>; confidences: Record<string, number> } | null = null;
  if (input.readWithAi) {
    const on = await requireTakeoverSetting(db, 'takeover.aiReadReceipts');
    if (!on) throw new ValidationError('Reading receipts with AI is switched off in Settings. Type the figures from the receipt.');
    if (!input.ai) throw new ValidationError('The AI reader is not available right now. Type the figures from the receipt.');
    ai = await aiReadReceiptPhoto(input.ai, clean, { staffId: actor.staffId, takeoverId: t.id });
  }
  const documentId = randomUUID();
  const s3Key = receiptKey(t.customerId, t.id, documentId, clean.mime);
  await putObject(s3, filesBucket(), s3Key, clean.bytes, clean.mime);
  try {
    const r = await uploadReceipt(db, actor, {
      lenderLoanId: input.lenderLoanId, documentId, s3Key, mime: clean.mime, sha256: createHash('sha256').update(clean.bytes).digest('hex'),
      sizeBytes: clean.bytes.byteLength, isDuplicate: input.isDuplicate, ai,
    });
    return { ...r, aiRead: ai !== null };
  } catch (e) {
    await deleteObjects(s3, filesBucket(), [s3Key]).catch(() => console.error('[takeovers] orphan receipt object could not be removed', { documentId }));
    throw e;
  }
}

/** lenderAccounts.record — stores a lender account proof; the key goes into recordLenderAccount. */
export async function storeLenderAccountProof(s3: S3Client, actor: Actor, input: { lenderId: string; file: ReceiptFile }): Promise<{ proofFileKey: string }> {
  assertCan(actor, 'lenderAccounts.record');
  if (!z.uuid().safeParse(input.lenderId).success) throw new NotFoundError('This lender was not found.');
  const clean = cleanUpload(input.file);
  const proofFileKey = `lender-accounts/${input.lenderId}/${randomUUID()}.${EXT[clean.mime]}`;
  if (!LENDER_ACCOUNT_PROOF_KEY.test(proofFileKey)) throw new Error('bad proof key');
  await putObject(s3, filesBucket(), proofFileKey, clean.bytes, clean.mime);
  return { proofFileKey };
}

const readInputSchema = z.object({ receiptId: z.uuid() });

/** takeover.view — the AI's suggestion stored with a receipt (low-confidence fields listed), or the setting's message. */
export async function readReceiptWithAi(db: DbOrTx, actor: Actor, input: unknown): Promise<ReceiptSuggestion | { settingMissing: SettingMissing }> {
  assertCan(actor, 'takeover.view');
  const inp = parseInput(readInputSchema, input);
  try {
    await requireTakeoverSetting(db, 'takeover.aiReadReceipts');
  } catch (e) {
    if (e instanceof SettingNotSetError) return { settingMissing: { key: 'takeover.aiReadReceipts', message: e.message } };
    throw e;
  }
  const [row] = await db.select({ r: takeoverReceipts, branchId: takeovers.branchId }).from(takeoverReceipts)
    .innerJoin(takeoverLenderLoans, eq(takeoverLenderLoans.id, takeoverReceipts.lenderLoanId))
    .innerJoin(takeovers, eq(takeovers.id, takeoverLenderLoans.takeoverId)).where(eq(takeoverReceipts.id, inp.receiptId));
  if (!row || !can(actor, 'takeover.view', { branchId: row.branchId })) throw new NotFoundError('This receipt was not found.');
  if (row.r.source !== 'AI') throw new ValidationError('This receipt was not read by the AI.');
  const fields = lenderReceiptAiFieldsSchema.parse(row.r.aiFields);
  const confidences = lenderReceiptConfidencesSchema.parse(row.r.aiConfidences);
  const { jewels: _j, ...plain } = fields;
  return {
    receiptId: row.r.id, fields: plain, confidences,
    lowConfidence: Object.keys(plain).filter((k) => (confidences[k] ?? 0) < RECEIPT_LOW_CONFIDENCE),
  };
}

const isUniqueViolation = (e: unknown) => (e as { code?: string } | null)?.code === '23505' || (e as { cause?: { code?: string } } | null)?.cause?.code === '23505';

/** takeover.raise — a person confirms every figure of the receipt; they are written onto its lender loan. */
export async function confirmReceipt(db: DbOrTx, actor: Actor, input: unknown): Promise<{ receiptId: string; lenderLoanId: string }> {
  assertCan(actor, 'takeover.raise');
  const inp = parseInput(confirmReceiptInputSchema, input);
  if (inp.netMg !== null && inp.netMg > inp.grossMg) throw new ValidationError('The net weight cannot be more than the gross weight.');
  try {
    return await db.transaction(async (tx) => {
      const [r0] = await tx.select({ lenderLoanId: takeoverReceipts.lenderLoanId }).from(takeoverReceipts).where(eq(takeoverReceipts.id, inp.receiptId));
      if (!r0) throw new NotFoundError('This receipt was not found.');
      const t = await draftOfLine(tx, actor, r0.lenderLoanId, true);
      const [r] = await tx.select().from(takeoverReceipts).where(eq(takeoverReceipts.id, inp.receiptId)).for('update');
      if (r!.confirmedAt) throw new ConflictError('This receipt was already confirmed.');
      const [line] = await tx.select().from(takeoverLenderLoans).where(eq(takeoverLenderLoans.id, r0.lenderLoanId)).for('update');
      await tx.update(takeoverLenderLoans).set({
        lenderLoanNo: inp.lenderLoanNo, loanDate: inp.loanDate, grossMg: inp.grossMg, netMg: inp.netMg, itemCount: inp.itemCount,
        closingPaise: BigInt(inp.closingPaise), rateBpsPerMonth: inp.rateBpsPerMonth ?? line!.rateBpsPerMonth, version: line!.version + 1,
      }).where(eq(takeoverLenderLoans.id, line!.id));
      await tx.update(takeoverReceipts).set({ confirmedBy: actor.staffId, confirmedAt: new Date(), version: r!.version + 1 }).where(eq(takeoverReceipts.id, r!.id));
      const others = await tx.select({ id: takeoverReceipts.id, c: takeoverReceipts.confirmedAt, s: takeoverReceipts.source }).from(takeoverReceipts)
        .innerJoin(takeoverLenderLoans, eq(takeoverLenderLoans.id, takeoverReceipts.lenderLoanId)).where(eq(takeoverLenderLoans.takeoverId, t.id));
      if (!others.some((o) => o.id !== r!.id && o.s === 'AI' && o.c === null)) await completeActionItemsByDedupeKey(tx, `takeover.receiptToConfirm:${t.id}`, actor.staffId);
      await recordAudit(tx, {
        actorStaffId: actor.staffId, action: 'takeover.receipt_confirmed', entityType: 'takeover', entityId: t.id,
        before: { lineNo: line!.lineNo, closingPaise: line!.closingPaise, grossMg: line!.grossMg },
        after: { receiptId: r!.id, source: r!.source, closingPaise: inp.closingPaise, grossMg: inp.grossMg, itemCount: inp.itemCount }, ip: actor.ip,
      });
      return { receiptId: r!.id, lenderLoanId: line!.id };
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw new ConflictError('This lender loan number is already in another open takeover. Check the number on the receipt.');
    throw e;
  }
}
