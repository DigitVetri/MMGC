// Stage 5 · C — back-out after payment (takeover.backOut, S5-Q1): the customer walks away after MMGC paid the lender. The
// takeover is marked BACKED_OUT with what the customer owes (amount paid + interest from the payment day at the setting's
// rate + charges) and the OH is told. The repayment (recordBackOutRepayment) takes the money in; when MMGC collected the
// gold it goes back by the RETURN_TO_CUSTOMER hand-over, whose receipt closes the takeover (recordTakeoverReturn); gold
// never collected closes with the repayment itself (migration 0033).
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { and, concerns, documents, eq, isNotNull, sql as sqlTag, goldLots, takeoverLenderLoans, ledgerAccounts, ledgerTransactions, moneyAtRisk, payouts, takeoverConversions, takeovers, type DbOrTx, type Tx } from '@mmgc/db';
import { accountCode, daysBetween, divHalfUp, recordBackOutInputSchema, takeoverSettingsSnapshotSchema, todayIST } from '@mmgc/domain';
import { ensureAccount, ensureBranchCashAccount, ensureTakeoverReceivableAccount, post } from '@mmgc/ledger';
import { startHandover, type ReleaseAuthorisation } from '@mmgc/custody';
import {
  ConflictError, NotFoundError, ValidationError, assertCan, completeActionItemsByDedupeKey, createActionItem, getSettingStrict, parseInput, recordAudit, type Actor,
} from '@mmgc/platform';
import { closeMoneyAtRiskInTx } from './money-at-risk';
import type { ConversionResult } from './types';

/** Σ paid × days since that payment × bps / (10 000 × 30), rounded half up once (each lender from its own payment day). */
export function backOutInterestPaise(paid: { paidPaise: bigint; paidOn: string }[], today: string, bpsPerMonth: number): bigint {
  const paidDays = paid.reduce((a, p) => a + p.paidPaise * BigInt(Math.max(0, daysBetween(p.paidOn, today))), 0n);
  return divHalfUp(paidDays * BigInt(bpsPerMonth), 10_000n * 30n);
}

/** What a backed-out customer owes today (snapshot rules; arithmetic: paid × bps × days / (10 000 × 30), half up). */
export async function backOutDue(db: DbOrTx, takeoverId: string, today = todayIST()): Promise<{ paidPaise: bigint; interestPaise: bigint; chargesPaise: bigint; totalPaise: bigint; days: number } | null> {
  const [t] = await db.select().from(takeovers).where(eq(takeovers.id, takeoverId));
  const [m] = await db.select().from(moneyAtRisk).where(eq(moneyAtRisk.takeoverId, takeoverId));
  if (!t || !m || !t.settingsSnapshot) return null;
  const rule = takeoverSettingsSnapshotSchema.parse(t.settingsSnapshot).backOut;
  // SL 5#20: interest from the payment day — each lender's amount from the day that lender was paid (lenders are often
  // paid on different days); `days` is counted from the first payment.
  const lines = await db.select({ paidPaise: takeoverLenderLoans.paidPaise, paidAt: takeoverLenderLoans.paidAt }).from(takeoverLenderLoans)
    .where(and(eq(takeoverLenderLoans.takeoverId, takeoverId), isNotNull(takeoverLenderLoans.paidAt)));
  const days = Math.max(0, daysBetween(todayIST(m.openedAt), today));
  const interestPaise = lines.length > 0
    ? backOutInterestPaise(lines.map((l) => ({ paidPaise: l.paidPaise ?? 0n, paidOn: todayIST(l.paidAt!) })), today, rule.interestBpsPerMonth)
    : backOutInterestPaise([{ paidPaise: m.amountPaise, paidOn: todayIST(m.openedAt) }], today, rule.interestBpsPerMonth);
  const chargesPaise = rule.charges.kind === 'FIXED' ? BigInt(rule.charges.paise) : 0n;
  return { paidPaise: m.amountPaise, interestPaise, chargesPaise, totalPaise: m.amountPaise + interestPaise + chargesPaise, days };
}

/**
 * Review T-01: money may already have left the bank for a PREPARED lender payout (UTR + proof attached, not yet checked).
 * A back-out or a loss would freeze the case before that payout is booked, so both wait until it is checked or cancelled.
 */
export async function assertNoPreparedLenderPayout(tx: DbOrTx, takeoverId: string, what: string): Promise<void> {
  const [p] = await tx.select({ id: payouts.id }).from(payouts)
    .innerJoin(takeoverLenderLoans, eq(takeoverLenderLoans.id, payouts.takeoverLenderLoanId))
    .where(and(eq(takeoverLenderLoans.takeoverId, takeoverId), eq(payouts.status, 'PREPARED'))).limit(1);
  if (p) throw new ConflictError(`A lender payment of this takeover is prepared but not checked yet. Accounts must check it (if the money was sent) or cancel it before ${what}.`);
}

/** takeover.backOut. */
export async function recordBackOut(db: DbOrTx, actor: Actor, input: unknown): Promise<{ takeoverId: string }> {
  const i = parseInput(recordBackOutInputSchema, input);
  return db.transaction(async (tx) => {
    const [t] = await tx.select().from(takeovers).where(eq(takeovers.id, i.takeoverId)).for('update');
    if (!t) throw new NotFoundError('This takeover was not found.');
    assertCan(actor, 'takeover.backOut', { branchId: t.branchId });
    if (!['PAYING', 'PAID', 'COLLECTED', 'REAPPRAISED'].includes(t.status)) throw new ConflictError('A back-out is recorded only after a lender has been paid and before the conversion.');
    await assertNoPreparedLenderPayout(tx, t.id, 'the back-out is recorded');
    const due = await backOutDue(tx, t.id);
    if (!due) throw new ValidationError('No lender of this takeover has been paid.');
    const now = new Date();
    await tx.update(takeovers).set({ status: 'BACKED_OUT', backedOutBy: actor.staffId, backedOutAt: now, backOutReason: i.reason, version: t.version + 1 }).where(eq(takeovers.id, t.id));
    await createActionItem(tx, {
      kind: 'takeover.backOutDue', assigneeRole: 'OH', branchId: t.branchId, entityType: 'takeover', entityId: t.id, href: `/takeovers/${t.id}`,
      params: { ref: t.ref }, dedupeKey: `takeover.backOutDue:${t.id}`,
    });
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'takeover.backed_out', entityType: 'takeover', entityId: t.id, before: { status: t.status }, after: { status: 'BACKED_OUT', ...due }, reason: i.reason, ip: actor.ip });
    return { takeoverId: t.id };
  });
}

const REPAYMENT_SOURCE = 'takeover_back_out_repayment';

const repaymentSchema = z.object({
  takeoverId: z.uuid(),
  /** The total the person saw (paid + interest + charges today): refused when it moved. */
  expectedTotalPaise: z.string().regex(/^\d+$/, 'An amount in paise'),
  mode: z.enum(['CASH', 'BANK'], 'Choose cash or a bank transfer'),
  bankAccountId: z.uuid().nullable().default(null),
  reference: z.string().trim().max(64).nullable().default(null),
  proofDocumentId: z.uuid().nullable().default(null),
});

/** The repayment's posting of a backed-out takeover, if the money came in. */
export async function repaymentPosting(db: DbOrTx, takeoverId: string): Promise<{ id: string; postedBy: string | null } | null> {
  const [r] = await db.select({ id: ledgerTransactions.id, postedBy: ledgerTransactions.postedBy }).from(ledgerTransactions)
    .where(and(eq(ledgerTransactions.takeoverId, takeoverId), eq(ledgerTransactions.sourceType, REPAYMENT_SOURCE)));
  return r ?? null;
}

/**
 * takeover.backOut — the backed-out customer repays what backOutDue says today (SL 5#20), in cash at the branch or by a
 * bank transfer (UTR + proof). One posting (TAKEOVER_CONVERSION, naming the takeover): Dr cash / bank; Cr the takeover
 * receivable (what MMGC paid the lenders); Cr the concern's gold interest income (interest from the payment day). Back-out
 * charges are refused until their GST treatment is known (the CA). Gold MMGC collected goes back by a RETURN_TO_CUSTOMER
 * hand-over (its receipt closes the takeover); gold never collected closes the takeover now (CUSTOMER_REPAID). Another
 * person than the one who recorded the back-out takes the money (the conversion is two-person).
 */
export async function recordBackOutRepayment(db: DbOrTx, actor: Actor, input: unknown): Promise<ConversionResult> {
  const i = parseInput(repaymentSchema, input);
  return db.transaction(async (tx) => {
    const [t] = await tx.select().from(takeovers).where(eq(takeovers.id, i.takeoverId)).for('update');
    if (!t) throw new NotFoundError('This takeover was not found.');
    assertCan(actor, 'takeover.backOut', { branchId: t.branchId });
    if (t.status !== 'BACKED_OUT') throw new ConflictError('Only a backed-out takeover takes the customer\'s repayment.');
    if (await repaymentPosting(tx, t.id)) throw new ConflictError('The customer\'s repayment is already recorded.');
    if (t.backedOutBy === actor.staffId) throw new ValidationError('Another person than the one who recorded the back-out takes the repayment.');
    const due = await backOutDue(tx, t.id);
    if (!due) throw new ValidationError('No lender of this takeover has been paid.');
    if (due.totalPaise.toString() !== i.expectedTotalPaise) throw new ConflictError('The amount owed changed since it was shown (a day passed). Check the amount again.');
    if (due.chargesPaise > 0n) throw new ValidationError('Back-out charges are not built yet (their GST treatment waits for the CA). An MD can set the back-out charges to none in Settings.');
    const [c] = await tx.select({ code: concerns.code }).from(concerns).where(eq(concerns.id, t.concernId));
    const receivable = BigInt(((await tx.execute(sqlReceivable(t.id))).rows[0] as { b: string }).b);
    if (receivable !== due.paidPaise) throw new ValidationError('What MMGC paid no longer matches the takeover\'s books. Ask Accounts.');
    let source: { code: string };
    if (i.mode === 'CASH') {
      // Review T-02: the same legal cash block as every other cash receipt (Sec 269ST; cash.limits).
      const limits = await getSettingStrict(tx, 'cash.limits');
      if (due.totalPaise >= BigInt(limits.receiptBlockAtPaise)) throw new ValidationError('Cash at or above the legal limit is not taken (Settings: cash limits). Record a bank transfer.', { mode: 'Too much in cash' });
      source = await ensureBranchCashAccount(tx, t.branchId);
    } else {
      if (!i.bankAccountId || !i.reference || i.reference.length < 6 || !i.proofDocumentId) {
        throw new ValidationError('A bank transfer needs MMGC\'s bank account, the UTR and the payment proof.', { reference: 'The UTR' });
      }
      const [bank] = await tx.select().from(ledgerAccounts).where(eq(ledgerAccounts.id, i.bankAccountId));
      if (!bank || bank.kind !== 'BANK' || !bank.active || bank.unavailable) throw new ValidationError('Choose an MMGC bank account in use.', { bankAccountId: 'Choose another' });
      const [doc] = await tx.select({ customerId: documents.customerId, type: documents.type }).from(documents).where(eq(documents.id, i.proofDocumentId));
      if (doc?.customerId !== t.customerId || doc.type !== 'PAYMENT_PROOF') throw new ValidationError('Upload the customer\'s payment proof.', { proofDocumentId: 'Upload it' });
      source = bank;
    }
    await ensureTakeoverReceivableAccount(tx, { concernId: t.concernId, concernCode: c!.code });
    if (due.interestPaise > 0n) {
      await ensureAccount(tx, { code: accountCode.interestIncome(c!.code, 'GOLD'), name: `${c!.code} gold — interest income`, type: 'INCOME', kind: 'INTEREST_INCOME', concernId: t.concernId, loanType: 'GOLD' });
    }
    const entries = [
      { accountCode: source.code, side: 'DR' as const, amountPaise: due.totalPaise, loanId: null, memo: i.reference },
      { accountCode: accountCode.takeoverReceivable(c!.code), side: 'CR' as const, amountPaise: due.paidPaise, loanId: null, memo: null },
      ...(due.interestPaise > 0n ? [{ accountCode: accountCode.interestIncome(c!.code, 'GOLD'), side: 'CR' as const, amountPaise: due.interestPaise, loanId: null, memo: `${due.days} day(s) from the payment day` }] : []),
    ];
    const posted = await post(tx, actor, {
      kind: 'TAKEOVER_CONVERSION', businessDate: todayIST(), narration: `Takeover ${t.ref}: the customer repaid after backing out`, branchId: t.branchId,
      concernId: t.concernId, takeoverId: t.id, source: { type: REPAYMENT_SOURCE, id: randomUUID() }, entries,
    });
    await completeActionItemsByDedupeKey(tx, `takeover.backOutDue:${t.id}`, actor.staffId);
    let conversionId: string | null = null;
    if (!t.goldLotId) {
      // Gold never collected by MMGC: the money is back, the takeover closes now.
      const [conv] = await tx.insert(takeoverConversions).values({
        takeoverId: t.id, kind: 'CUSTOMER_REPAID', receivableClearedPaise: due.paidPaise, preparedBy: t.backedOutBy!, confirmedBy: actor.staffId,
        ledgerTransactionId: posted.transactionId,
      }).returning({ id: takeoverConversions.id });
      conversionId = conv!.id;
      await closeMoneyAtRiskInTx(tx as Tx, actor, { takeoverId: t.id, conversionId, repaymentId: null });
    } else {
      await createActionItem(tx, {
        kind: 'takeover.backOutGoldReturn', assigneeRole: 'OH', branchId: t.branchId, entityType: 'takeover', entityId: t.id, href: `/custody/lots/${t.goldLotId}`,
        params: { ref: t.ref }, dedupeKey: `takeover.backOutGoldReturn:${t.id}`,
      });
    }
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'takeover.back_out_repaid', entityType: 'takeover', entityId: t.id,
      after: { ...due, mode: i.mode, ledgerTransactionId: posted.transactionId, conversionId }, ip: actor.ip,
    });
    return { conversionId: conversionId ?? posted.transactionId, loanId: null, purchaseId: null, moneyAtRiskClosed: conversionId !== null };
  });
}

const sqlReceivable = (takeoverId: string) => sqlTag`SELECT takeover_receivable_paise(${takeoverId}) AS b`;

/** RETURN_TO_CUSTOMER of a takeover lot: only after the backed-out customer repaid (the whole lot). */
export async function backOutReturnAuthorisation(tx: Tx, input: { lotId: string }): Promise<ReleaseAuthorisation | null> {
  const [t] = await tx.select({ id: takeovers.id, status: takeovers.status, requestId: takeovers.requestId }).from(takeovers).where(eq(takeovers.goldLotId, input.lotId));
  if (!t || t.status !== 'BACKED_OUT' || !(await repaymentPosting(tx, t.id))) return null;
  return { requestId: t.requestId, jewelIds: null };
}

/** The hand-back's receipt (custody): the lot RELEASED, the CUSTOMER_REPAID conversion, money at risk and the takeover closed. */
export async function recordTakeoverReturn(tx: Tx, actor: Actor, input: { lotId: string; handoverId: string; handoverRef: string }): Promise<void> {
  const [t] = await tx.select().from(takeovers).where(eq(takeovers.goldLotId, input.lotId)).for('update');
  const rep = t ? await repaymentPosting(tx, t.id) : null;
  if (!t || t.status !== 'BACKED_OUT' || !rep) throw new ConflictError('This takeover\'s gold goes back only after the customer\'s repayment.');
  await tx.update(goldLots).set({ status: 'RELEASED' }).where(eq(goldLots.id, input.lotId));
  const [m] = await tx.select({ amount: moneyAtRisk.amountPaise }).from(moneyAtRisk).where(eq(moneyAtRisk.takeoverId, t.id));
  const preparedBy = rep.postedBy && rep.postedBy !== actor.staffId ? rep.postedBy : t.backedOutBy!;
  if (preparedBy === actor.staffId) throw new ValidationError('Another person than the one who took the repayment receives the hand-back.');
  const [conv] = await tx.insert(takeoverConversions).values({
    takeoverId: t.id, kind: 'CUSTOMER_REPAID', receivableClearedPaise: m?.amount ?? 0n, preparedBy, confirmedBy: actor.staffId, ledgerTransactionId: rep.id,
  }).returning({ id: takeoverConversions.id });
  await completeActionItemsByDedupeKey(tx, `takeover.backOutGoldReturn:${t.id}`, actor.staffId);
  await closeMoneyAtRiskInTx(tx, actor, { takeoverId: t.id, conversionId: conv!.id, repaymentId: null });
  await recordAudit(tx, {
    actorStaffId: actor.staffId, action: 'takeover.gold_returned', entityType: 'takeover', entityId: t.id,
    after: { handoverId: input.handoverId, handoverRef: input.handoverRef, conversionId: conv!.id }, ip: actor.ip,
  });
}

/** custody.handover.give — the repaid customer's gold goes back: a RETURN_TO_CUSTOMER hand-over of the whole takeover lot,
 * received (weighed, photographed) by another person on their own phone; its receipt closes the takeover. */
export async function handBackTakeoverGold(db: DbOrTx, actor: Actor, input: { takeoverId: string; witnessStaffId: string }): Promise<{ handoverId: string }> {
  const i = parseInput(z.object({ takeoverId: z.uuid(), witnessStaffId: z.uuid('Choose who receives it') }), input);
  const [t] = await db.select().from(takeovers).where(eq(takeovers.id, i.takeoverId));
  if (!t) throw new NotFoundError('This takeover was not found.');
  assertCan(actor, 'custody.handover.give', { branchId: t.branchId });
  if (!t.goldLotId || t.status !== 'BACKED_OUT' || !(await repaymentPosting(db, t.id))) throw new ConflictError('This takeover\'s gold goes back only after the customer\'s repayment.');
  const h = await startHandover(db, actor, {
    lotId: t.goldLotId, purpose: 'RETURN_TO_CUSTOMER', to: { kind: 'CUSTOMER', locationId: null, staffId: i.witnessStaffId, role: null },
    giverPhotoKeys: [], geo: { status: 'NOT_REQUIRED' }, jewelIds: null,
  });
  return { handoverId: h.handoverId };
}
