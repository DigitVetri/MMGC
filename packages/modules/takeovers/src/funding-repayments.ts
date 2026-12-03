// Stage 5 · D — repayments from the new lender (DV 5.164, 5.165): into an MMGC bank account, BANK / UPI with a unique UTR
// and a proof, parts allowed. Each posts TAKEOVER_FUNDING_REPAYMENT (Dr the bank / Cr the takeover receivable); the one
// that clears the receivable is final (funding REPAID). Money at risk closes when the funding is repaid AND the gold is
// with the new lender — in whichever of the two transactions comes last (closeFundedTakeoverInTx).
import { createHash, randomUUID } from 'node:crypto';
import {
  documents, eq, ledgerAccounts, takeoverConversions, takeoverFundingRepayments, takeoverFundings, takeovers, sql, type DbOrTx, type Tx,
} from '@mmgc/db';
import { recordFundingRepaymentInputSchema } from '@mmgc/domain';
import { accountCode } from '@mmgc/domain';
import { ensureTakeoverReceivableAccount, post } from '@mmgc/ledger';
import { PAYMENT_PROOF_MAX_BYTES, PAYMENT_PROOF_MIME_TYPES, payoutProofPrefix, stripPhotoMetadata } from '@mmgc/lending';
import {
  ConflictError, NotFoundError, ValidationError, assertCan, can, completeActionItemsByDedupeKey, createActionItem, filesBucket, parseInput, putObject, recordAudit,
  sniffDocumentMime, type Actor,
} from '@mmgc/platform';
import { z } from 'zod';
import { assertFundingEnabled, lockFunding } from './funding';
import { closeMoneyAtRiskInTx } from './money-at-risk';

async function receivable(tx: DbOrTx, takeoverId: string): Promise<bigint> {
  return BigInt(((await tx.execute(sql`SELECT takeover_receivable_paise(${takeoverId}) AS b`)).rows[0] as { b: string }).b);
}

/**
 * Funded takeover settled: the FUNDING conversion and money at risk closed, in the transaction of the final repayment
 * (gold already handed over) or of the delivery receipt (already repaid). The takeover moves to CONVERTING first when it
 * is still COLLECTED (the status graph closes from CONVERTING / REAPPRAISED).
 */
export async function closeFundedTakeoverInTx(tx: Tx, actor: Actor, input: { fundingId: string; preparedBy: string; repaymentId: string | null }): Promise<boolean> {
  const [f] = await tx.select().from(takeoverFundings).where(eq(takeoverFundings.id, input.fundingId));
  const [t] = await tx.select().from(takeovers).where(eq(takeovers.id, f!.takeoverId));
  if (f!.status !== 'REPAID' || !f!.handoverId) return false;
  if (t!.status === 'COLLECTED') await tx.update(takeovers).set({ status: 'CONVERTING', version: t!.version + 1 }).where(eq(takeovers.id, t!.id));
  const [m] = await tx.execute(sql`SELECT amount_paise FROM money_at_risk WHERE takeover_id = ${t!.id}`).then((r) => r.rows as { amount_paise: string }[]);
  const [conv] = await tx.insert(takeoverConversions).values({
    takeoverId: t!.id, kind: 'FUNDING', fundingId: f!.id, receivableClearedPaise: BigInt(m?.amount_paise ?? '0'),
    preparedBy: input.preparedBy === actor.staffId ? f!.createdBy : input.preparedBy, confirmedBy: actor.staffId,
  }).returning({ id: takeoverConversions.id });
  await closeMoneyAtRiskInTx(tx, actor, input.repaymentId ? { takeoverId: t!.id, conversionId: null, repaymentId: input.repaymentId } : { takeoverId: t!.id, conversionId: conv!.id, repaymentId: null });
  return true;
}

/** takeoverFunding.repayment.record — TAKEOVER_FUNDING_REPAYMENT posting. */
export async function recordFundingRepayment(db: DbOrTx, actor: Actor, input: unknown): Promise<{ repaymentId: string; final: boolean; moneyAtRiskClosed: boolean }> {
  const i = parseInput(recordFundingRepaymentInputSchema.extend({ bankAccountId: z.uuid('Choose MMGC\'s bank account') }), input);
  await assertFundingEnabled(db);
  return db.transaction(async (tx) => {
    const { f, t } = await lockFunding(tx, i.fundingId);
    assertCan(actor, 'takeoverFunding.repayment.record', { branchId: t.branchId });
    if (['REPAID', 'CONVERTED_TO_LOAN', 'IN_RECOVERY'].includes(f.status)) throw new ConflictError('This funding is already settled.');
    const amount = BigInt(i.amountPaise);
    const left = await receivable(tx, t.id);
    if (amount > left) throw new ValidationError(`Only ${left / 100n} rupees are still owed on this takeover; an excess repayment is not built yet.`, { amountPaise: 'Too much' });
    const [bank] = await tx.select().from(ledgerAccounts).where(eq(ledgerAccounts.id, i.bankAccountId));
    if (!bank || bank.kind !== 'BANK' || !bank.active || bank.unavailable) throw new ValidationError('Choose an MMGC bank account in use.', { bankAccountId: 'Choose another' });
    const dup = await tx.execute(sql`SELECT 1 FROM takeover_funding_repayments WHERE upper(trim(utr)) = upper(trim(${i.utr}))`);
    if (dup.rows.length > 0) throw new ValidationError('This UTR is already recorded.', { utr: 'Already recorded' });
    const repaymentId = randomUUID();
    const [c] = await tx.execute(sql`SELECT code FROM concerns WHERE id = ${t.concernId}`).then((r) => r.rows as { code: string }[]);
    await ensureTakeoverReceivableAccount(tx, { concernId: t.concernId, concernCode: c!.code });
    const posted = await post(tx, actor, {
      kind: 'TAKEOVER_FUNDING_REPAYMENT', businessDate: i.businessDate, narration: `Takeover ${t.ref}: repayment from the new lender (UTR ${i.utr})`,
      branchId: t.branchId, concernId: t.concernId, takeoverId: t.id, source: { type: 'takeover_funding_repayment', id: repaymentId },
      entries: [
        { accountCode: bank.code, side: 'DR', amountPaise: amount, loanId: null, memo: null },
        { accountCode: accountCode.takeoverReceivable(c!.code), side: 'CR', amountPaise: amount, loanId: null, memo: null },
      ],
    });
    const final = amount === left;
    let rep;
    try {
      [rep] = await tx.insert(takeoverFundingRepayments).values({
        id: repaymentId, fundingId: f.id, amountPaise: amount, mode: i.mode, utr: i.utr, proofDocumentId: i.proofDocumentId, businessDate: i.businessDate, isFinal: final,
        recordedBy: actor.staffId, ledgerTransactionId: posted.transactionId,
      }).returning({ id: takeoverFundingRepayments.id });
    } catch (e) {
      if (String((e as { cause?: { code?: string } }).cause?.code ?? (e as { code?: string }).code) === '23505') throw new ValidationError('This UTR is already recorded.', { utr: 'Already recorded' });
      throw e;
    }
    await tx.update(takeoverFundings).set({ status: final ? 'REPAID' : 'PART_REPAID', version: f.version + 1 }).where(eq(takeoverFundings.id, f.id));
    let closed = false;
    if (final) {
      await completeActionItemsByDedupeKey(tx, `takeover.fundingRepaymentDue:${t.id}`, actor.staffId);
      await completeActionItemsByDedupeKey(tx, `takeover.fundingRepaymentLate:${t.id}`, actor.staffId);
      closed = await closeFundedTakeoverInTx(tx, actor, { fundingId: f.id, preparedBy: f.createdBy, repaymentId: rep!.id });
      if (!closed) {
        await createActionItem(tx, {
          kind: 'takeover.fundingHandOverReady', assigneeRole: 'OH', branchId: t.branchId, entityType: 'takeover', entityId: t.id, href: `/takeovers/${t.id}`,
          params: { ref: t.ref }, dedupeKey: `takeover.fundingHandOverReady:${t.id}`,
        });
      }
    }
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'takeover.funding_repaid', entityType: 'takeover', entityId: t.id,
      after: { fundingId: f.id, repaymentId: rep!.id, amountPaise: amount, utr: i.utr, final, moneyAtRiskClosed: closed, ledgerTransactionId: posted.transactionId }, ip: actor.ip,
    });
    return { repaymentId: rep!.id, final, moneyAtRiskClosed: closed };
  });
}

/** takeoverFunding.repayment.record — the new lender's transfer proof, filed as the customer's PAYMENT_PROOF. */
export async function storeFundingProof(db: DbOrTx, s3: Parameters<typeof putObject>[0], actor: Actor, input: { fundingId: string; file: { bytes: Uint8Array; name?: string | null } }): Promise<{ documentId: string }> {
  assertCan(actor, 'takeoverFunding.repayment.record');
  if (!z.uuid().safeParse(input.fundingId).success) throw new NotFoundError('This funding was not found.');
  const [row] = await db.select({ t: takeovers }).from(takeoverFundings).innerJoin(takeovers, eq(takeovers.id, takeoverFundings.takeoverId)).where(eq(takeoverFundings.id, input.fundingId));
  if (!row || !row.t.requestId || !can(actor, 'takeoverFunding.repayment.record', { branchId: row.t.branchId })) throw new NotFoundError('This funding was not found.');
  if (input.file.bytes.byteLength === 0 || input.file.bytes.byteLength > PAYMENT_PROOF_MAX_BYTES) throw new ValidationError('The proof must be a file of at most 10 MB.');
  const mime = sniffDocumentMime(input.file.bytes);
  if (!mime || !PAYMENT_PROOF_MIME_TYPES[mime]) throw new ValidationError('Upload a JPEG, PNG, WebP image or a PDF.');
  const documentId = randomUUID();
  const s3Key = `${payoutProofPrefix(row.t.customerId, row.t.requestId)}${documentId}.${PAYMENT_PROOF_MIME_TYPES[mime]}`;
  const bytes = mime === 'application/pdf' ? input.file.bytes : stripPhotoMetadata(input.file.bytes, mime);
  await putObject(s3, filesBucket(), s3Key, bytes, mime);
  await db.insert(documents).values({
    id: documentId, customerId: row.t.customerId, type: 'PAYMENT_PROOF', category: 'PAYMENT', s3Key, sha256: createHash('sha256').update(bytes).digest('hex'), mime,
    sizeBytes: bytes.byteLength, uploadedBy: actor.staffId,
  });
  await recordAudit(db, { actorStaffId: actor.staffId, action: 'takeover.funding_proof_uploaded', entityType: 'document', entityId: documentId, after: { fundingId: input.fundingId, mime }, ip: actor.ip });
  return { documentId };
}

/** takeoverFunding.repayment.record — a two-person payout to the customer (not built: excess repayments are refused). */
export async function refundFundingExcess(_db: DbOrTx, actor: Actor, _input: unknown): Promise<{ payoutId: string }> {
  assertCan(actor, 'takeoverFunding.repayment.record');
  throw new ValidationError('Refunding an excess repayment is not built yet (a repayment above what is owed is refused).');
}
