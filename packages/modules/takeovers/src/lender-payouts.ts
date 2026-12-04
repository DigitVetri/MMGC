// Stage 5 · B — lender payouts (spec §4.4, §13.1; PDF §7.2 step 3). One payout per approved lender loan (purpose
// TAKEOVER_LENDER, beneficiary LENDER), into the lender's own verified, current account (BANK / UPI) or in branch cash
// when Settings allow it. One Accounts person prepares (picking MMGC's paying account), a different one checks; the
// check posts TAKEOVER_PAYOUT, marks the line paid and opens / adds money at risk in the same transaction. The DB repeats
// every rule (payouts_lender_guard, payouts_two_person, payouts_proof_by_preparer, payouts_source_available,
// takeover_lender_loans_guard, money_at_risk_guard).
import { createHash, randomUUID } from 'node:crypto';
import {
  and, asc, eq, concerns, documentJobs, documents, ledgerAccounts, lenderPaymentAccounts, lenders, payouts, requests, takeoverLenderLoans, takeoverPayoutFailures, takeovers,
  moneyAtRisk, sql, type DbOrTx, type Tx,
} from '@mmgc/db';
import { accountCode, overpayAllowed, prepareLenderPayoutInputSchema, checkLenderPayoutInputSchema, cancelLenderPayoutInputSchema,
  recordLenderConfirmationInputSchema, recordTransferFailureInputSchema, takeoverSettingsSnapshotSchema, todayIST, daysBetween } from '@mmgc/domain';
import { ensureBranchCashAccount, ensureTakeoverReceivableAccount, post, reverse } from '@mmgc/ledger';
import {
  PAYMENT_PROOF_MAX_BYTES, PAYMENT_PROOF_MIME_TYPES, assertCashAllowed, assertKycVerifiedForPayout, assertSourceAvailable, payoutProofPrefix, safeFileName,
  stripPhotoMetadata,
} from '@mmgc/lending';
import {
  ConflictError, ForbiddenError, NotFoundError, StaleEditError, ValidationError, assertCan, assertDifferentPeople, can, completeActionItemsByDedupeKey,
  createActionItem, deleteObjects, filesBucket, getSetting, parseInput, putObject, recordAudit, sniffDocumentMime, type Actor,
} from '@mmgc/platform';
import { z } from 'zod';
import { missingChecklistItemsFor } from '@mmgc/kyc';
import { addMoneyAtRiskInTx, openMoneyAtRiskInTx } from './money-at-risk';
import { requireTakeoverSetting } from './settings';

const isUniqueViolation = (e: unknown, name?: string) => {
  const err = e as { code?: string; constraint?: string; cause?: { code?: string; constraint?: string } } | null;
  return (err?.code ?? err?.cause?.code) === '23505' && (!name || (err?.constraint ?? err?.cause?.constraint) === name);
};

/** The time now in IST as HH:MM (for the payment cut-off, DV 5.083). */
export function istHourMinute(now: Date): string {
  return new Date(now.getTime() + 330 * 60_000).toISOString().slice(11, 16);
}

/** DV 5.083: no lender payment after the cut-off (takeover.operations). */
async function assertBeforeCutoff(db: DbOrTx, now: Date) {
  const { paymentCutoff } = await getSetting(db, 'takeover.operations');
  if (istHourMinute(now) > paymentCutoff) {
    throw new ValidationError(`No lender is paid after ${paymentCutoff} (Settings). Pay this lender tomorrow.`);
  }
}

/** The approved amount of a line: the lender's closing figure plus its charges (the buffer only widens money at risk). */
/** SL 5#6: the takeover's documents checklist is set up by an MD and every required item is with MMGC — else no payout. */
export async function assertTakeoverChecklist(db: DbOrTx, customerId: string, requestType: string): Promise<void> {
  const missing = await missingChecklistItemsFor(db, customerId, requestType === 'TAKEOVER_FUNDING' ? 'TAKEOVER_FUNDING' : 'TAKEOVER');
  if (missing === null) throw new ValidationError('The takeover documents checklist is not set up. An MD must save it in Settings → Document checklists before any lender is paid.');
  if (missing.length > 0) throw new ValidationError(`These documents are still missing for this customer: ${missing.join(', ')}. Collect them (or mark them as with us) on the customer's Documents tab.`);
}

/** The day's figure approved for a lender loan by a completed OVERPAY exception (0 when none). */
export async function approvedOverpayPaise(db: DbOrTx, lenderLoanId: string): Promise<bigint> {
  const rows = await db.select({ data: requests.data, withdrawnAt: requests.withdrawnAt }).from(requests)
    .where(and(eq(requests.type, 'TAKEOVER_EXCEPTION'), eq(requests.status, 'COMPLETED'), sql`${requests.data}->>'kind' = 'OVERPAY'`, sql`${requests.data}->>'lenderLoanId' = ${lenderLoanId}`));
  return rows.filter((r) => !r.withdrawnAt).reduce((m, r) => { const v = BigInt((r.data as { dayFigurePaise: string }).dayFigurePaise); return v > m ? v : m; }, 0n);
}

export const lineApprovedPaise = (l: { closingPaise: bigint | null; lenderChargesPaise: bigint }) => (l.closingPaise ?? 0n) + l.lenderChargesPaise;

async function loadLine(tx: DbOrTx, lenderLoanId: string, lock: boolean) {
  const q = tx.select().from(takeoverLenderLoans).where(eq(takeoverLenderLoans.id, lenderLoanId));
  const [x] = lock ? await q.for('update') : await q;
  if (!x) throw new NotFoundError('This lender loan was not found.');
  return x;
}

async function lockTakeoverAndRequest(tx: DbOrTx, takeoverId: string) {
  const [peek] = await tx.select({ requestId: takeovers.requestId }).from(takeovers).where(eq(takeovers.id, takeoverId));
  if (!peek?.requestId) throw new NotFoundError('This takeover was not found.');
  const [r] = await tx.select().from(requests).where(eq(requests.id, peek.requestId)).for('update');
  const [t] = await tx.select().from(takeovers).where(eq(takeovers.id, takeoverId)).for('update');
  return { r: r!, t: t! };
}

/** takeover.pay.prepare — assertKycVerifiedForPayout, assertSourceAvailable, takeover.paymentModes, cut-off (takeover.operations), overpayAllowed. */
export async function prepareLenderPayout(db: DbOrTx, actor: Actor, input: unknown): Promise<{ payoutId: string }> {
  assertCan(actor, 'takeover.pay.prepare');
  const v = parseInput(prepareLenderPayoutInputSchema, input);
  const amountPaise = BigInt(v.amountPaise);
  const modes = await requireTakeoverSetting(db, 'takeover.paymentModes');
  if (!modes.modes.includes(v.mode)) throw new ValidationError('This way of paying a lender is not allowed in Settings.', { mode: 'Choose an allowed way to pay' });
  return db.transaction(async (tx) => {
    const peekLine = await loadLine(tx, v.lenderLoanId, false);
    const { r, t } = await lockTakeoverAndRequest(tx, peekLine.takeoverId);
    if (!can(actor, 'takeover.pay.prepare', { branchId: t.branchId })) throw new NotFoundError('This lender loan was not found.');
    const x = await loadLine(tx, v.lenderLoanId, true);
    if (!['APPROVED', 'PAYING', 'PAID'].includes(t.status) || r.status !== 'COMPLETED') throw new ValidationError('This takeover is not approved for payment.');
    if (x.approved !== true) throw new ValidationError('This lender loan was not approved; it is not paid.');
    if (x.payoutId) throw new ConflictError('This lender loan is already paid.');
    assertDifferentPeople(t.raisedBy, actor.staffId, 'raise a takeover and prepare its lender payout');
    await assertKycVerifiedForPayout(tx, t.customerId);
    await assertTakeoverChecklist(tx, t.customerId, r.type);
    await assertBeforeCutoff(tx, new Date());
    const [lender] = await tx.select().from(lenders).where(eq(lenders.id, x.lenderId));
    if (lender?.status !== 'ACTIVE') throw new ValidationError('This lender is not approved yet; an OH or MD must check it first.');

    // DV 5.139: a payment dated back (the money left on an earlier day), at most backdateMaxDays; an OH approves it before the check.
    const paidOn = v.paidOn && v.paidOn < todayIST() ? v.paidOn : null;
    if (v.paidOn && v.paidOn > todayIST()) throw new ValidationError('The payment date cannot be in the future.', { paidOn: 'Not in the future' });
    if (paidOn) {
      const maxDays = (await getSetting(tx, 'takeover.operations')).backdateMaxDays;
      if (daysBetween(paidOn, todayIST()) > maxDays) throw new ValidationError(`A payment may be dated at most ${maxDays} day(s) back (Settings).`, { paidOn: 'Too far back' });
    }
    const snapshot = takeoverSettingsSnapshotSchema.parse(t.settingsSnapshot);
    const approved = lineApprovedPaise(x);
    const over = overpayAllowed(approved, amountPaise, snapshot.overpayTolerance);
    if (!over.allowed && amountPaise > (await approvedOverpayPaise(tx, x.id))) {
      const message = `The lender asks ₹${(Number(over.excessPaise) / 100).toLocaleString('en-IN')} more than approved — more than Settings allow (₹${(Number(over.allowancePaise) / 100).toLocaleString('en-IN')}). The raiser asks for approval of the day's figure on the takeover page.`;
      throw new ValidationError(message, { amountPaise: message });
    }

    // Where the money comes from, and where it goes.
    let sourceAccountId: string;
    let lenderAccountId: string | null = null;
    if (v.mode === 'CASH') {
      const branchCash = await getSetting(tx, 'takeover.branchCashAllowed').catch(() => null);
      if (branchCash !== 'ALLOWED') throw new ValidationError('Branch cash may not pay another lender (Settings).', { mode: 'Choose bank or UPI' });
      if (modes.cashMaxPaise !== null && amountPaise > BigInt(modes.cashMaxPaise)) {
        throw new ValidationError('This is more than a lender may be paid in cash (Settings). Pay by bank or UPI.', { amountPaise: 'Above the cash limit' });
      }
      await assertCashAllowed(tx, amountPaise, 'CASH');
      sourceAccountId = (await ensureBranchCashAccount(tx, t.branchId)).id;
      if (sourceAccountId !== v.sourceAccountId) throw new ValidationError('Choose the cash account of this branch.', { sourceAccountId: 'Choose this branch’s cash' });
    } else {
      if (!v.lenderAccountId) throw new ValidationError('Choose the lender’s account to pay into.', { lenderAccountId: 'Choose the lender’s account' });
      const [a] = await tx.select().from(lenderPaymentAccounts).where(eq(lenderPaymentAccounts.id, v.lenderAccountId));
      if (!a || a.lenderId !== x.lenderId || a.kind !== v.mode || !a.verifiedBy || a.retiredAt) {
        throw new ValidationError('Choose a verified, current account of this lender.', { lenderAccountId: 'Choose a verified account' });
      }
      lenderAccountId = a.id;
      if (!v.reference) throw new ValidationError('Type the UTR / UPI reference of the transfer.', { reference: 'Type the reference' });
      sourceAccountId = v.sourceAccountId;
    }
    const [acc] = await tx.select().from(ledgerAccounts).where(eq(ledgerAccounts.id, sourceAccountId));
    if (!acc?.active || (v.mode === 'CASH' ? acc.kind !== 'CASH' : acc.kind !== 'BANK')) {
      throw new ValidationError('Choose one of MMGC’s bank accounts.', { sourceAccountId: 'Choose an MMGC account' });
    }
    assertSourceAvailable(acc);

    let payoutId: string;
    try {
      const [p] = await tx.insert(payouts).values({
        requestId: r.id, purpose: 'TAKEOVER_LENDER', beneficiaryType: 'LENDER', customerId: t.customerId, beneficiaryName: lender.name, branchId: t.branchId,
        amountPaise, mode: v.mode, reference: v.mode === 'CASH' ? null : v.reference, sourceAccountId, beneficiaryLenderAccountId: lenderAccountId,
        takeoverLenderLoanId: x.id, preparedBy: actor.staffId, businessDate: paidOn,
      }).returning({ id: payouts.id });
      payoutId = p!.id;
    } catch (e) {
      if (isUniqueViolation(e, 'payouts_reference_once')) throw new ValidationError('This UTR / UPI reference is already used by another payout.', { reference: 'Already used' });
      if (isUniqueViolation(e)) throw new ConflictError('A payout for this lender loan is already prepared. Check it or cancel it first.');
      throw e;
    }
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'takeover.payout_prepared', entityType: 'payout', entityId: payoutId,
      after: { takeoverId: t.id, ref: t.ref, lineNo: x.lineNo, amountPaise, approvedPaise: approved, mode: v.mode, sourceCode: acc.code }, ip: actor.ip,
    });
    return { payoutId };
  });
}

/**
 * takeover.pay.prepare — the transfer slip of a lender payout (photo / PDF, ≤ 10 MB, camera metadata removed), stored as
 * the customer's PAYMENT_PROOF under the takeover request's proof prefix, so lending's attachPayoutProof attaches it
 * (only the preparer; the checker never supplies the evidence). Object first; deleted again if the row fails.
 */
export async function uploadLenderPayoutProof(
  db: DbOrTx, s3: Parameters<typeof putObject>[0], actor: Actor, input: { payoutId: string; file: { bytes: Uint8Array; mime: string; name?: string | null } },
): Promise<{ documentId: string }> {
  assertCan(actor, 'takeover.pay.prepare');
  if (!z.uuid().safeParse(input.payoutId).success) throw new NotFoundError('This payout was not found.');
  if (input.file.bytes.byteLength === 0 || input.file.bytes.byteLength > PAYMENT_PROOF_MAX_BYTES) throw new ValidationError('The proof must be a file of at most 10 MB.');
  const mime = sniffDocumentMime(input.file.bytes);
  if (!mime || !PAYMENT_PROOF_MIME_TYPES[mime]) throw new ValidationError('Upload a JPEG, PNG, WebP image or a PDF.');
  const [p] = await db.select().from(payouts).where(eq(payouts.id, input.payoutId));
  if (!p || p.purpose !== 'TAKEOVER_LENDER' || !p.customerId || !can(actor, 'takeover.pay.prepare', { branchId: p.branchId })) throw new NotFoundError('This payout was not found.');
  if (p.preparedBy !== actor.staffId) throw new ForbiddenError('Only the person who prepared this payout uploads its proof.');
  if (p.status !== 'PREPARED') throw new ConflictError('The proof can only be added before the payout is checked.');
  const documentId = randomUUID();
  const ext = PAYMENT_PROOF_MIME_TYPES[mime]!;
  const s3Key = `${payoutProofPrefix(p.customerId, p.requestId)}${documentId}.${ext}`;
  const bytes = mime === 'application/pdf' ? input.file.bytes : stripPhotoMetadata(input.file.bytes, mime);
  await putObject(s3, filesBucket(), s3Key, bytes, mime);
  try {
    await db.transaction(async (tx) => {
      await tx.insert(documents).values({
        id: documentId, customerId: p.customerId!, type: 'PAYMENT_PROOF', category: 'PAYMENT', s3Key, sha256: createHash('sha256').update(bytes).digest('hex'), mime,
        sizeBytes: bytes.byteLength, originalName: input.file.name ? safeFileName(input.file.name, `payment-proof.${ext}`) : null, uploadedBy: actor.staffId,
      });
      await recordAudit(tx, { actorStaffId: actor.staffId, action: 'takeover.payout_proof_uploaded', entityType: 'document', entityId: documentId, after: { payoutId: p.id, mime }, ip: actor.ip });
    });
  } catch (e) {
    await deleteObjects(s3, filesBucket(), [s3Key]).catch(() => undefined);
    throw e;
  }
  return { documentId };
}

async function lockPayout(tx: DbOrTx, payoutId: string) {
  const [p] = await tx.select().from(payouts).where(eq(payouts.id, payoutId)).for('update');
  if (!p || p.purpose !== 'TAKEOVER_LENDER' || !p.takeoverLenderLoanId) throw new NotFoundError('This payout was not found.');
  return p;
}

/** takeover.pay.check — payout PAID → TAKEOVER_PAYOUT posting → line paid → openMoneyAtRiskInTx / addMoneyAtRiskInTx → items → audit last. */
/** requests.approve.oh — DV 5.139: an OH (not the preparer) approves a lender payment's earlier date. */
export async function approveBackdatedPayout(db: DbOrTx, actor: Actor, input: unknown): Promise<void> {
  const v = parseInput(z.object({ payoutId: z.uuid(), version: z.number().int().min(1) }), input);
  await db.transaction(async (tx) => {
    const p = await lockPayout(tx, v.payoutId);
    assertCan(actor, 'requests.approve.oh', { branchId: p.branchId });
    if (p.purpose !== 'TAKEOVER_LENDER' || p.status !== 'PREPARED' || !p.businessDate) throw new ConflictError('Only a prepared, back-dated lender payment needs this approval.');
    if (p.version !== v.version) throw new StaleEditError();
    if (p.backdateApprovedBy) throw new ConflictError('The date is already approved.');
    assertDifferentPeople(p.preparedBy, actor.staffId, 'prepare a back-dated payment and approve its date');
    await tx.update(payouts).set({ backdateApprovedBy: actor.staffId, version: p.version + 1 }).where(eq(payouts.id, p.id));
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'takeover.payout_backdate_approved', entityType: 'payout', entityId: p.id, after: { businessDate: p.businessDate }, ip: actor.ip });
  });
}

export async function checkLenderPayout(db: DbOrTx, actor: Actor, input: unknown): Promise<{ payoutId: string; ledgerTransactionId: string; moneyAtRiskId: string }> {
  assertCan(actor, 'takeover.pay.check');
  const v = parseInput(checkLenderPayoutInputSchema, input);
  return db.transaction(async (tx) => {
    const p = await lockPayout(tx, v.payoutId);
    if (!can(actor, 'takeover.pay.check', { branchId: p.branchId })) throw new NotFoundError('This payout was not found.');
    if (p.status !== 'PREPARED') throw new ConflictError('This payout was already checked or cancelled.');
    if (p.version !== v.version) throw new StaleEditError();
    assertDifferentPeople(p.preparedBy, actor.staffId, 'prepare and check the same lender payout');
    const peek = await loadLine(tx, p.takeoverLenderLoanId!, false);
    const { t } = await lockTakeoverAndRequest(tx, peek.takeoverId);
    const x = await loadLine(tx, p.takeoverLenderLoanId!, true);
    assertDifferentPeople(t.raisedBy, actor.staffId, 'raise a takeover and check its lender payout');
    if (p.mode !== 'CASH' && !p.proofDocumentId) throw new ValidationError('The preparer must attach the transfer proof before this payout is checked.');
    if (p.proofDocumentId) {
      const [d] = await tx.select({ uploadedBy: documents.uploadedBy }).from(documents).where(eq(documents.id, p.proofDocumentId));
      assertDifferentPeople(d?.uploadedBy ?? null, actor.staffId, 'upload a payment proof and check it');
    }
    await assertKycVerifiedForPayout(tx, t.customerId);
    const now = new Date();
    // DV 5.139: a back-dated payment needs its OH approval; the day's cut-off is for today's payments only.
    if (p.businessDate && !p.backdateApprovedBy) throw new ValidationError(`This payment is dated ${p.businessDate}; an OH must approve the date before it is checked.`);
    if (!p.businessDate) await assertBeforeCutoff(tx, now);
    await assertCashAllowed(tx, p.amountPaise, p.mode);
    const [src] = await tx.select().from(ledgerAccounts).where(eq(ledgerAccounts.id, p.sourceAccountId));
    if (!src) throw new NotFoundError('The paying account was not found.');
    assertSourceAvailable(src);

    const [c] = await tx.select({ id: concerns.id, code: concerns.code }).from(concerns).where(eq(concerns.id, t.concernId));
    const receivable = await ensureTakeoverReceivableAccount(tx, { concernId: c!.id, concernCode: c!.code });
    const posted = await post(tx, actor, {
      kind: 'TAKEOVER_PAYOUT', businessDate: p.businessDate ?? todayIST(now), narration: `Takeover ${t.ref}: lender loan ${x.lineNo} paid`, branchId: t.branchId, concernId: c!.id,
      loanId: null, takeoverId: t.id, source: { type: 'payout', id: p.id },
      entries: [
        { accountCode: receivable.code, side: 'DR', amountPaise: p.amountPaise, loanId: null, memo: null },
        { accountCode: src.code, side: 'CR', amountPaise: p.amountPaise, loanId: null, memo: null },
      ],
    });
    await tx.update(payouts).set({ status: 'PAID', checkedBy: actor.staffId, checkedAt: now, ledgerTransactionId: posted.transactionId, version: p.version + 1 }).where(eq(payouts.id, p.id));
    // A back-dated payment (DV 5.139) left MMGC on its own day: the line, and money at risk if it opens here, count from then
    // (midday IST, as for a go-live takeover) — back-out interest and the overdue alerts run from the real payment day.
    const paidAt = p.businessDate ? new Date(`${p.businessDate}T12:00:00+05:30`) : now;
    await tx.update(takeoverLenderLoans).set({ payoutId: p.id, paidPaise: p.amountPaise, paidAt, version: x.version + 1 }).where(eq(takeoverLenderLoans.id, x.id));

    // Money at risk: opened with the first lender paid; each further lender adds its amount. A line paid again after a
    // recorded transfer failure was already counted — only an increase over the failed amount is added.
    const [existing] = await tx.select({ id: moneyAtRisk.id }).from(moneyAtRisk).where(eq(moneyAtRisk.takeoverId, t.id));
    let moneyAtRiskId: string;
    if (!existing) {
      ({ moneyAtRiskId } = await openMoneyAtRiskInTx(tx as Tx, actor, {
        takeoverId: t.id, payoutId: p.id, amountPaise: p.amountPaise, openedAt: paidAt, kind: t.expectedOutcome === 'FUNDING' ? 'FUNDED_TAKEOVER' : 'TAKEOVER',
      }));
    } else {
      const failed = await tx.select({ amountPaise: payouts.amountPaise }).from(takeoverPayoutFailures).innerJoin(payouts, eq(payouts.id, takeoverPayoutFailures.payoutId))
        .where(eq(takeoverPayoutFailures.lenderLoanId, x.id));
      const counted = failed.reduce((m, f) => (f.amountPaise > m ? f.amountPaise : m), 0n);
      const add = p.amountPaise - counted;
      moneyAtRiskId = existing.id;
      if (add > 0n) await addMoneyAtRiskInTx(tx as Tx, actor, { takeoverId: t.id, payoutId: p.id, amountPaise: add });
    }

    const lines = await tx.select({ id: takeoverLenderLoans.id, approved: takeoverLenderLoans.approved, payoutId: takeoverLenderLoans.payoutId })
      .from(takeoverLenderLoans).where(eq(takeoverLenderLoans.takeoverId, t.id));
    const allPaid = lines.filter((l) => l.approved).every((l) => l.payoutId !== null);
    const next = allPaid ? 'PAID' : 'PAYING';
    if (t.status !== next && !(t.status === 'PAID')) await tx.update(takeovers).set({ status: next, version: t.version + 1 }).where(eq(takeovers.id, t.id));
    // DV 5.090: every approved lender paid → the customer's acknowledgement of payment (document_jobs; waits for a FINAL template).
    if (allPaid && t.status !== 'PAID') await tx.insert(documentJobs).values({ kind: 'TAKEOVER_ACK', sourceType: 'takeover', sourceId: t.id, loanId: null, customerId: t.customerId });

    const [lender] = await tx.select({ name: lenders.name }).from(lenders).where(eq(lenders.id, x.lenderId));
    await createActionItem(tx, {
      kind: 'takeover.confirmWithLender', assigneeRole: 'ACCOUNTS', branchId: t.branchId, entityType: 'takeover', entityId: t.id, href: `/takeovers/${t.id}`,
      params: { lender: lender?.name ?? '', ref: t.ref }, dedupeKey: `takeover.confirmWithLender:${x.id}`,
    });
    await completeActionItemsByDedupeKey(tx, `takeover.transferFailed:${x.id}`, actor.staffId);
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'takeover.payout_checked', entityType: 'payout', entityId: p.id,
      after: { takeoverId: t.id, ref: t.ref, lineNo: x.lineNo, amountPaise: p.amountPaise, ledgerTransactionId: posted.transactionId, takeoverStatus: next }, ip: actor.ip,
    });
    return { payoutId: p.id, ledgerTransactionId: posted.transactionId, moneyAtRiskId };
  });
}

/** takeover.pay.prepare — with a reason (the switch from an unavailable account). */
export async function cancelLenderPayout(db: DbOrTx, actor: Actor, input: unknown): Promise<{ payoutId: string }> {
  if (!can(actor, 'takeover.pay.prepare') && !can(actor, 'takeover.pay.check')) throw new ForbiddenError();
  const v = parseInput(cancelLenderPayoutInputSchema, input);
  return db.transaction(async (tx) => {
    const p = await lockPayout(tx, v.payoutId);
    if (!can(actor, 'takeover.pay.prepare', { branchId: p.branchId }) && !can(actor, 'takeover.pay.check', { branchId: p.branchId })) throw new NotFoundError('This payout was not found.');
    if (p.status !== 'PREPARED') throw new ConflictError('Only a payout that has not been checked can be cancelled.');
    if (p.version !== v.version) throw new StaleEditError();
    await tx.update(payouts).set({ status: 'CANCELLED', cancelledBy: actor.staffId, cancelledAt: new Date(), cancelReason: v.reason, version: p.version + 1 }).where(eq(payouts.id, p.id));
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'takeover.payout_cancelled', entityType: 'payout', entityId: p.id,
      after: { lenderLoanId: p.takeoverLenderLoanId, amountPaise: p.amountPaise, mode: p.mode }, reason: v.reason, ip: actor.ip,
    });
    return { payoutId: p.id };
  });
}

/** takeover.pay.prepare — the lender confirmed the money arrived (DV 5.084). */
export async function recordLenderConfirmation(db: DbOrTx, actor: Actor, input: unknown): Promise<{ lenderLoanId: string }> {
  assertCan(actor, 'takeover.pay.prepare');
  const v = parseInput(recordLenderConfirmationInputSchema, input);
  return db.transaction(async (tx) => {
    const peek = await loadLine(tx, v.lenderLoanId, false);
    // Review T-05: a takeover running at go-live has no request and its lenders were paid before go-live (no payout):
    // lock the takeover itself and accept a line recorded as paid.
    const [o] = await tx.select({ isOpening: takeovers.isOpening }).from(takeovers).where(eq(takeovers.id, peek.takeoverId));
    const t = o?.isOpening
      ? (await tx.select().from(takeovers).where(eq(takeovers.id, peek.takeoverId)).for('update'))[0]!
      : (await lockTakeoverAndRequest(tx, peek.takeoverId)).t;
    if (!can(actor, 'takeover.pay.prepare', { branchId: t.branchId })) throw new NotFoundError('This lender loan was not found.');
    const x = await loadLine(tx, v.lenderLoanId, true);
    if (!x.payoutId && !(t.isOpening && x.paidPaise !== null)) throw new ValidationError('This lender has not been paid yet.');
    if (x.lenderConfirmedAt) throw new ConflictError('The lender’s confirmation is already recorded.');
    await tx.update(takeoverLenderLoans).set({ lenderConfirmedBy: actor.staffId, lenderConfirmedAt: new Date(), version: x.version + 1 }).where(eq(takeoverLenderLoans.id, x.id));
    await completeActionItemsByDedupeKey(tx, `takeover.confirmWithLender:${x.id}`, actor.staffId);
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'takeover.lender_confirmed', entityType: 'takeover', entityId: t.id, after: { lineNo: x.lineNo }, reason: v.note, ip: actor.ip,
    });
    return { lenderLoanId: x.id };
  });
}

/** takeover.pay.check — reversal posting + takeover_payout_failures; money at risk stays open; OH told (DV 5.087). */
export async function recordTransferFailure(db: DbOrTx, actor: Actor, input: unknown): Promise<{ failureId: string; reversalTransactionId: string }> {
  assertCan(actor, 'takeover.pay.check');
  const v = parseInput(recordTransferFailureInputSchema, input);
  return db.transaction(async (tx) => {
    const p = await lockPayout(tx, v.payoutId);
    if (!can(actor, 'takeover.pay.check', { branchId: p.branchId })) throw new NotFoundError('This payout was not found.');
    if (p.status !== 'PAID' || !p.ledgerTransactionId) throw new ValidationError('Only a paid lender payout can be recorded as a failed transfer.');
    const peek = await loadLine(tx, p.takeoverLenderLoanId!, false);
    const { t } = await lockTakeoverAndRequest(tx, peek.takeoverId);
    const x = await loadLine(tx, p.takeoverLenderLoanId!, true);
    if (x.payoutId !== p.id) throw new ConflictError('This transfer failure is already recorded.');
    if (x.lenderConfirmedAt) throw new ValidationError('The lender confirmed this money arrived; a payment correction is needed instead.');
    const reversal = await reverse(tx, actor, { transactionId: p.ledgerTransactionId, reason: `Transfer failed: ${v.reason}`, businessDate: todayIST() });
    const [f] = await tx.insert(takeoverPayoutFailures).values({
      payoutId: p.id, lenderLoanId: x.id, reason: v.reason, reversalTransactionId: reversal.transactionId, recordedBy: actor.staffId,
    }).returning({ id: takeoverPayoutFailures.id });
    await tx.update(takeoverLenderLoans).set({ payoutId: null, paidPaise: null, paidAt: null, version: x.version + 1 }).where(eq(takeoverLenderLoans.id, x.id));
    await completeActionItemsByDedupeKey(tx, `takeover.confirmWithLender:${x.id}`, actor.staffId);
    await createActionItem(tx, {
      kind: 'takeover.transferFailed', assigneeRole: 'OH', branchId: t.branchId, entityType: 'takeover', entityId: t.id, href: `/takeovers/${t.id}`,
      params: { ref: t.ref }, dedupeKey: `takeover.transferFailed:${x.id}`,
    });
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'takeover.transfer_failed', entityType: 'payout', entityId: p.id,
      after: { takeoverId: t.id, lineNo: x.lineNo, reversalTransactionId: reversal.transactionId }, reason: v.reason, ip: actor.ip,
    });
    return { failureId: f!.id, reversalTransactionId: reversal.transactionId };
  });
}

/** The lender payouts of a takeover (newest first) for its page. */
export async function listLenderPayouts(db: DbOrTx, actor: Actor, takeoverId: string) {
  if (!can(actor, 'takeover.view')) return [];
  return db.select({
    id: payouts.id, lenderLoanId: payouts.takeoverLenderLoanId, status: payouts.status, mode: payouts.mode, amountPaise: payouts.amountPaise, reference: payouts.reference,
    proofDocumentId: payouts.proofDocumentId, preparedBy: payouts.preparedBy, checkedBy: payouts.checkedBy, preparedAt: payouts.preparedAt, cancelReason: payouts.cancelReason,
    sourceName: ledgerAccounts.name, sourceLast4: ledgerAccounts.bankAccountLast4, version: payouts.version, businessDate: payouts.businessDate, backdateApprovedBy: payouts.backdateApprovedBy,
  }).from(payouts).innerJoin(takeoverLenderLoans, eq(takeoverLenderLoans.id, payouts.takeoverLenderLoanId))
    .innerJoin(ledgerAccounts, eq(ledgerAccounts.id, payouts.sourceAccountId))
    .where(and(eq(takeoverLenderLoans.takeoverId, takeoverId), eq(payouts.purpose, 'TAKEOVER_LENDER'))).orderBy(asc(payouts.preparedAt));
}

export { accountCode };
