// Stage 5 · A — the takeover case (spec §4.1): raise, lender lines, submit (settings snapshot + estimate copied, the
// TAKEOVER / TAKEOVER_FUNDING request raised in the same transaction), reopen and resubmit after a return, cancel, read.
// KYC is a hard block at raise and submit (service + DB). One open takeover per customer (DB unique, DV 5.015). A lender
// loan number open in another takeover is refused (DB unique, DV 5.029). Lock order: request → takeover → lines.
import {
  and, asc, concerns, count, counters, customers, desc, eq, inArray, lenders, loans, max, ne, not, requests, sql, staff, takeoverLenderLoans,
  takeoverReceiptJewels, takeoverReceipts, takeovers, type DbOrTx,
} from '@mmgc/db';
import type { TakeoverStatus } from '@mmgc/domain';
import {
  FLAGGED_LOAN_RISK_FLAGS, TAKEOVER_REF_COUNTER, addLenderLoanInputSchema, cancelTakeoverInputSchema, formatTakeoverRef, moneyAtRiskAmount, startTakeoverInputSchema,
  submitTakeoverInputSchema, takeoverSettingsSnapshotSchema, todayIST, type MoneyLimit,
} from '@mmgc/domain';
import { assertKycVerifiedForPayout } from '@mmgc/lending';
import {
  ConflictError, ForbiddenError, NotFoundError, StaleEditError, ValidationError, assertCan, can, completeActionItemsByDedupeKey,
  parseInput, recordAudit, type Actor,
} from '@mmgc/platform';
import { cancelRequest, raiseRequest, resubmitRequest } from '@mmgc/workflow';
import { z } from 'zod';
import { computeEstimate, estimateToJson, lineFigures } from './estimate';
import { buildSettingsSnapshot, requireTakeoverSetting } from './settings';
import type { TakeoverListRow, TakeoverView, TakeoverLineView } from './types';

const isUniqueViolation = (e: unknown, name?: string) => {
  const err = (e as { code?: string; constraint?: string; cause?: { code?: string; constraint?: string } } | null);
  const code = err?.code ?? err?.cause?.code;
  const c = err?.constraint ?? err?.cause?.constraint;
  return code === '23505' && (!name || c === name);
};

const notInArrayTakeover = (statuses: TakeoverStatus[]) => not(inArray(takeovers.status, statuses));

const rupees = (p: bigint) => `₹${(Number(p) / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

export async function nextTakeoverRef(db: DbOrTx): Promise<string> {
  const [r] = await db.update(counters).set({ nextValue: sql`${counters.nextValue} + 1` }).where(eq(counters.name, TAKEOVER_REF_COUNTER))
    .returning({ issued: sql<number>`${counters.nextValue} - 1` });
  if (!r) throw new Error('The takeover number counter is missing');
  return formatTakeoverRef(Number(r.issued));
}

/** The case, locked, for a change by its raiser or an OH / MD of its branch. */
async function lockForEdit(tx: DbOrTx, actor: Actor, takeoverId: string, permission: 'takeover.raise' | 'takeover.cancel' = 'takeover.raise') {
  const [t] = await tx.select().from(takeovers).where(eq(takeovers.id, takeoverId)).for('update');
  if (!t || !can(actor, 'takeover.view', { branchId: t.branchId })) throw new NotFoundError('This takeover was not found.');
  assertCan(actor, permission, { branchId: t.branchId });
  if (t.raisedBy !== actor.staffId && !actor.roles.includes('OH') && !actor.roles.includes('MD')) {
    throw new ForbiddenError('Only the person who raised this takeover, or an OH, can change it.');
  }
  return t;
}
const assertDraft = (t: { status: string }) => {
  if (t.status !== 'DRAFT') throw new ValidationError('This takeover was sent for approval; its lender loans can no longer be changed.');
};

/** takeover.raise — KYC hard block (assertKycVerifiedForPayout), takeover.eligibility, takeover.moneyLimits, one open per customer. */
export async function startTakeover(db: DbOrTx, actor: Actor, input: unknown): Promise<{ takeoverId: string; ref: string }> {
  assertCan(actor, 'takeover.raise');
  const inp = parseInput(startTakeoverInputSchema, input);
  const eligibility = await requireTakeoverSetting(db, 'takeover.eligibility');
  if (inp.expectedOutcome === 'FUNDING') {
    const on = await requireTakeoverSetting(db, 'takeoverFunding.enabled');
    if (!on) throw new ValidationError('Takeover funding is switched off in Settings.');
  }
  try {
    return await db.transaction(async (tx) => {
      const [c] = await tx.select({ id: customers.id, branchId: customers.branchId }).from(customers).where(eq(customers.id, inp.customerId));
      if (!c || !can(actor, 'takeover.raise', { branchId: c.branchId })) throw new NotFoundError('This customer was not found.');
      if (inp.branchId !== c.branchId) throw new ValidationError('A takeover is raised at the customer\'s own branch.');
      await assertKycVerifiedForPayout(tx, c.id);
      const [concern] = await tx.select({ id: concerns.id, active: concerns.active }).from(concerns).where(eq(concerns.id, inp.concernId));
      if (!concern?.active) throw new ValidationError('Choose an active concern.');
      if (eligibility.who.kind === 'EXISTING_ONLY') {
        const [{ n }] = await tx.select({ n: count() }).from(loans).where(eq(loans.customerId, c.id)) as [{ n: number }];
        if (Number(n) === 0) throw new ValidationError('Takeovers are only for existing customers (Settings); this customer has no loan with MMGC yet.');
      }
      const ref = await nextTakeoverRef(tx);
      const [t] = await tx.insert(takeovers).values({
        ref, customerId: c.id, branchId: c.branchId, concernId: concern.id, raisedBy: actor.staffId, expectedOutcome: inp.expectedOutcome,
        referralPartnerId: inp.referralPartnerId, switchReasonCode: inp.switchReasonCode, switchReasonNote: inp.switchReasonNote,
      }).returning({ id: takeovers.id });
      await recordAudit(tx, {
        actorStaffId: actor.staffId, action: 'takeover.started', entityType: 'takeover', entityId: t!.id,
        after: { ref, expectedOutcome: inp.expectedOutcome }, ip: actor.ip,
      });
      return { takeoverId: t!.id, ref };
    });
  } catch (e) {
    if (isUniqueViolation(e, 'takeovers_one_open_per_customer')) throw new ConflictError('This customer already has an open takeover. Finish or cancel it first.');
    throw e;
  }
}

const updateLenderLoanInputSchema = addLenderLoanInputSchema.omit({ takeoverId: true }).extend({ lenderLoanId: z.uuid() });
const removeLenderLoanInputSchema = z.object({ lenderLoanId: z.uuid() });
type LineInput = z.infer<typeof addLenderLoanInputSchema>;

function lineValues(inp: Omit<LineInput, 'takeoverId'>) {
  if (inp.netMg !== null && inp.grossMg !== null && inp.netMg > inp.grossMg) throw new ValidationError('The net weight cannot be more than the gross weight.');
  return {
    lenderId: inp.lenderId, lenderLoanNo: inp.lenderLoanNo, loanDate: inp.loanDate, rateBpsPerMonth: inp.rateBpsPerMonth, grossMg: inp.grossMg,
    netMg: inp.netMg, itemCount: inp.itemCount, closingPaise: inp.closingPaise === null ? null : BigInt(inp.closingPaise),
    lenderChargesPaise: BigInt(inp.lenderChargesPaise),
  };
}

async function assertUsableLender(tx: DbOrTx, lenderId: string) {
  const [l] = await tx.select({ status: lenders.status, isSource: lenders.isSource }).from(lenders).where(eq(lenders.id, lenderId));
  if (!l) throw new NotFoundError('This lender was not found.');
  if (l.status === 'INACTIVE') throw new ValidationError('This lender is inactive. Choose another lender, or ask an OH to make it active.');
  if (!l.isSource) throw new ValidationError('This lender is only a new lender (funding), not a lender customers come from.');
}

async function writeJewels(tx: DbOrTx, actor: Actor, lineId: string, jewels: LineInput['jewels']) {
  await tx.delete(takeoverReceiptJewels).where(eq(takeoverReceiptJewels.lenderLoanId, lineId));
  if (jewels.length) {
    await tx.insert(takeoverReceiptJewels).values(jewels.map((j, i) => ({
      lenderLoanId: lineId, lineNo: i + 1, description: j.description, itemCount: j.itemCount, grossMg: j.grossMg, createdBy: actor.staffId,
    })));
  }
}

const DUPLICATE_LOAN_NO = 'This lender loan number is already in another open takeover. Check the number on the receipt.';

/** takeover.raise — DRAFT only; duplicate open lender loan no. refused (DB unique). */
export async function addLenderLoan(db: DbOrTx, actor: Actor, input: unknown): Promise<{ lenderLoanId: string; lineNo: number }> {
  assertCan(actor, 'takeover.raise');
  const inp = parseInput(addLenderLoanInputSchema, input);
  const charges = await requireTakeoverSetting(db, 'takeover.lenderCharges');
  try {
    return await db.transaction(async (tx) => {
      const t = await lockForEdit(tx, actor, inp.takeoverId);
      assertDraft(t);
      await assertUsableLender(tx, inp.lenderId);
      const [{ last }] = await tx.select({ last: max(takeoverLenderLoans.lineNo) }).from(takeoverLenderLoans)
        .where(eq(takeoverLenderLoans.takeoverId, t.id)) as [{ last: number | null }];
      const lineNo = (last ?? 0) + 1;
      const [line] = await tx.insert(takeoverLenderLoans).values({
        takeoverId: t.id, lineNo, ...lineValues(inp), bufferPaise: BigInt(charges.bufferPaise),
      }).returning({ id: takeoverLenderLoans.id });
      await writeJewels(tx, actor, line!.id, inp.jewels);
      await recordAudit(tx, {
        actorStaffId: actor.staffId, action: 'takeover.lender_loan_added', entityType: 'takeover', entityId: t.id,
        after: { lineNo, lenderId: inp.lenderId, closingPaise: inp.closingPaise }, ip: actor.ip,
      });
      return { lenderLoanId: line!.id, lineNo };
    });
  } catch (e) {
    if (isUniqueViolation(e, 'takeover_lender_loans_open_loan_no')) throw new ConflictError(DUPLICATE_LOAN_NO);
    throw e;
  }
}

async function lockLine(tx: DbOrTx, actor: Actor, lenderLoanId: string) {
  const [x] = await tx.select({ takeoverId: takeoverLenderLoans.takeoverId }).from(takeoverLenderLoans).where(eq(takeoverLenderLoans.id, lenderLoanId));
  if (!x) throw new NotFoundError('This lender loan was not found.');
  const t = await lockForEdit(tx, actor, x.takeoverId);
  assertDraft(t);
  const [line] = await tx.select().from(takeoverLenderLoans).where(eq(takeoverLenderLoans.id, lenderLoanId)).for('update');
  return { t, line: line! };
}

/** takeover.raise — DRAFT only. */
export async function updateLenderLoan(db: DbOrTx, actor: Actor, input: unknown): Promise<{ lenderLoanId: string }> {
  assertCan(actor, 'takeover.raise');
  const inp = parseInput(updateLenderLoanInputSchema, input);
  try {
    return await db.transaction(async (tx) => {
      const { t, line } = await lockLine(tx, actor, inp.lenderLoanId);
      if (inp.lenderId !== line.lenderId) await assertUsableLender(tx, inp.lenderId);
      await tx.update(takeoverLenderLoans).set({ ...lineValues(inp), version: line.version + 1 }).where(eq(takeoverLenderLoans.id, line.id));
      await writeJewels(tx, actor, line.id, inp.jewels);
      await recordAudit(tx, {
        actorStaffId: actor.staffId, action: 'takeover.lender_loan_updated', entityType: 'takeover', entityId: t.id,
        before: { lineNo: line.lineNo, closingPaise: line.closingPaise, grossMg: line.grossMg }, after: { closingPaise: inp.closingPaise, grossMg: inp.grossMg }, ip: actor.ip,
      });
      return { lenderLoanId: line.id };
    });
  } catch (e) {
    if (isUniqueViolation(e, 'takeover_lender_loans_open_loan_no')) throw new ConflictError(DUPLICATE_LOAN_NO);
    throw e;
  }
}

/** takeover.raise — DRAFT only. A line with a receipt stays (receipts are never deleted); edit it instead. */
export async function removeLenderLoan(db: DbOrTx, actor: Actor, input: unknown): Promise<void> {
  assertCan(actor, 'takeover.raise');
  const inp = parseInput(removeLenderLoanInputSchema, input);
  await db.transaction(async (tx) => {
    const { t, line } = await lockLine(tx, actor, inp.lenderLoanId);
    const [r] = await tx.select({ id: takeoverReceipts.id }).from(takeoverReceipts).where(eq(takeoverReceipts.lenderLoanId, line.id)).limit(1);
    if (r) throw new ValidationError('This lender loan has a receipt photo, so it stays on the case. Correct its figures instead, or cancel the takeover.');
    await tx.delete(takeoverReceiptJewels).where(eq(takeoverReceiptJewels.lenderLoanId, line.id));
    await tx.delete(takeoverLenderLoans).where(eq(takeoverLenderLoans.id, line.id));
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'takeover.lender_loan_removed', entityType: 'takeover', entityId: t.id,
      before: { lineNo: line.lineNo, lenderId: line.lenderId }, ip: actor.ip,
    });
  });
}

const limitMax = (l: MoneyLimit) => (l.kind === 'MAX' ? BigInt(l.paise) : null);

/** The money limits a case's payment must fit (SL 5#4): per case min / max, per customer open, all open. */
async function assertMoneyLimits(tx: DbOrTx, t: { id: string; customerId: string; expectedOutcome: string }, paymentPaise: bigint) {
  const limits = await requireTakeoverSetting(tx, 'takeover.moneyLimits');
  const eligibility = await requireTakeoverSetting(tx, 'takeover.eligibility');
  const min = limitMax(limits.perCaseMin);
  if (min !== null && paymentPaise < min) throw new ValidationError(`A takeover must be at least ${rupees(min)} (Settings); this one is ${rupees(paymentPaise)}.`);
  const maxCase = limitMax(limits.perCaseMax);
  if (maxCase !== null && paymentPaise > maxCase) throw new ValidationError(`A takeover can be at most ${rupees(maxCase)} (Settings); this one is ${rupees(paymentPaise)}.`);
  if (eligibility.who.kind === 'NEW_UP_TO') {
    const [{ n }] = await tx.select({ n: count() }).from(loans).where(eq(loans.customerId, t.customerId)) as [{ n: number }];
    if (Number(n) === 0 && paymentPaise > BigInt(eligibility.who.maxPaise)) {
      throw new ValidationError(`For a new customer a takeover can be at most ${rupees(BigInt(eligibility.who.maxPaise))} (Settings).`);
    }
  }
  // Open cases: submitted and not over (their copied estimate's payment) — this one included.
  const open = await tx.select({ id: takeovers.id, customerId: takeovers.customerId, estimate: takeovers.estimate }).from(takeovers)
    .where(and(notInArrayTakeover(['DRAFT', 'CLOSED', 'CANCELLED']), ne(takeovers.id, t.id)));
  const amountOf = (e: unknown) => BigInt(((e as { paymentPaise?: string } | null)?.paymentPaise) ?? '0');
  const perCustomer = limitMax(limits.perCustomerOpen);
  const mine = open.filter((o) => o.customerId === t.customerId).reduce((a, o) => a + amountOf(o.estimate), 0n) + paymentPaise;
  if (perCustomer !== null && mine > perCustomer) throw new ValidationError(`This customer's open takeovers would come to ${rupees(mine)}, above the ${rupees(perCustomer)} allowed (Settings).`);
  const all = limitMax(limits.allOpen);
  const total = open.reduce((a, o) => a + amountOf(o.estimate), 0n) + paymentPaise;
  if (all !== null && total > all) throw new ValidationError(`All open takeovers would come to ${rupees(total)}, above the ${rupees(all)} allowed (Settings).`);
}

/** Submit or resubmit: checks, snapshot + estimate copied, the request raised (or resubmitted), the case SUBMITTED. */
async function submit(db: DbOrTx, actor: Actor, input: unknown, again: boolean): Promise<{ takeoverId: string; requestId: string }> {
  assertCan(actor, 'takeover.raise');
  const inp = parseInput(submitTakeoverInputSchema, input);
  return db.transaction(async (tx) => {
    const [peek] = await tx.select({ requestId: takeovers.requestId }).from(takeovers).where(eq(takeovers.id, inp.takeoverId));
    if (!peek) throw new NotFoundError('This takeover was not found.');
    if (again !== (peek.requestId !== null)) {
      throw new ValidationError(again ? 'This takeover has not been sent for approval yet; send it instead.' : 'This takeover was already sent for approval; resubmit it instead.');
    }
    // Lock order: the request first (resubmit), then the takeover.
    const [r] = peek.requestId ? await tx.select().from(requests).where(eq(requests.id, peek.requestId)).for('update') : [null];
    const t = await lockForEdit(tx, actor, inp.takeoverId);
    if (t.version !== inp.version) throw new StaleEditError();
    assertDraft(t);
    if (r && r.status !== 'RETURNED') throw new ValidationError('Only a takeover sent back by the approver can be resubmitted.');
    const lines = await tx.select().from(takeoverLenderLoans).where(eq(takeoverLenderLoans.takeoverId, t.id)).orderBy(asc(takeoverLenderLoans.lineNo));
    if (lines.length === 0) throw new ValidationError('Add at least one lender loan before sending the takeover for approval.');
    const incomplete = lines.find((l) => !l.lenderLoanNo || !l.loanDate || l.grossMg === null || l.itemCount === null || l.closingPaise === null);
    if (incomplete) throw new ValidationError(`Lender loan ${incomplete.lineNo} needs its loan number, date, gross weight, number of items and closing amount.`);
    const unconfirmed = await tx.select({ id: takeoverReceipts.id }).from(takeoverReceipts)
      .where(and(inArray(takeoverReceipts.lenderLoanId, lines.map((l) => l.id)), eq(takeoverReceipts.source, 'AI'), sql`${takeoverReceipts.confirmedBy} IS NULL`));
    if (unconfirmed.length) throw new ValidationError('Confirm the figures of every receipt read by the AI before sending the takeover for approval.');
    const inactive = await tx.select({ id: lenders.id }).from(lenders).where(and(inArray(lenders.id, lines.map((l) => l.lenderId)), eq(lenders.status, 'INACTIVE')));
    if (inactive.length) throw new ValidationError('A lender of this takeover is inactive. Remove its loan or ask an OH to make the lender active.');
    await assertKycVerifiedForPayout(tx, t.customerId);
    const funded = t.expectedOutcome === 'FUNDING';
    const snapshot = await buildSettingsSnapshot(tx, { funded });
    const figures = (await lineFigures(tx, t.id))!;
    const paymentPaise = moneyAtRiskAmount(figures);
    let estimate;
    try {
      estimate = await computeEstimate(tx, figures, snapshot.estimate, todayIST());
    } catch (e) {
      if (e instanceof RangeError || (e as Error).name === 'GoldRateMissingError') throw new ValidationError('Today\'s gold rate is not approved yet, so the takeover cannot be estimated. Ask an MD to approve today\'s rate.');
      throw e;
    }
    await assertMoneyLimits(tx, t, paymentPaise);
    const data = { takeoverId: t.id, amountPaise: paymentPaise.toString() };
    let requestId: string;
    if (r) {
      await resubmitRequest(tx, actor, { requestId: r.id, expectedVersion: r.version, data, amountPaise: data.amountPaise });
      requestId = r.id;
    } else {
      const raised = await raiseRequest(tx, actor, { type: funded ? 'TAKEOVER_FUNDING' : 'TAKEOVER', customerId: t.customerId, amountPaise: data.amountPaise, data });
      requestId = raised.requestId;
    }
    await tx.update(takeovers).set({
      status: 'SUBMITTED', requestId, settingsSnapshot: snapshot, estimate: estimateToJson(estimate), submittedAt: new Date(), version: t.version + 1,
    }).where(eq(takeovers.id, t.id));
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: again ? 'takeover.resubmitted' : 'takeover.submitted', entityType: 'takeover', entityId: t.id,
      after: { status: 'SUBMITTED', amountPaise: data.amountPaise, coverBps: estimate.coverBps, lines: lines.length }, ip: actor.ip,
    });
    return { takeoverId: t.id, requestId };
  });
}

/** takeover.raise — snapshot + estimate copied, TAKEOVER / TAKEOVER_FUNDING request raised (raiseRequest) in one transaction. */
export async function submitTakeover(db: DbOrTx, actor: Actor, input: unknown): Promise<{ takeoverId: string; requestId: string }> {
  return submit(db, actor, input, false);
}

/** takeover.raise — after RETURNED: the takeover is DRAFT again, edited, submitted (snapshot copied again). */
export async function resubmitTakeover(db: DbOrTx, actor: Actor, input: unknown): Promise<{ takeoverId: string; requestId: string }> {
  return submit(db, actor, input, true);
}

/** takeover.raise — the approver sent the request back: the case is a draft again so its lender loans can be corrected. */
export async function reopenReturnedTakeover(db: DbOrTx, actor: Actor, input: unknown): Promise<{ takeoverId: string; version: number }> {
  assertCan(actor, 'takeover.raise');
  const inp = parseInput(submitTakeoverInputSchema, input);
  return db.transaction(async (tx) => {
    const [peek] = await tx.select({ requestId: takeovers.requestId }).from(takeovers).where(eq(takeovers.id, inp.takeoverId));
    if (!peek?.requestId) throw new NotFoundError('This takeover was not found.');
    const [r] = await tx.select({ status: requests.status }).from(requests).where(eq(requests.id, peek.requestId)).for('update');
    const t = await lockForEdit(tx, actor, inp.takeoverId);
    if (t.version !== inp.version) throw new StaleEditError();
    if (t.status !== 'SUBMITTED' || r?.status !== 'RETURNED') throw new ValidationError('Only a takeover sent back by the approver is opened again for changes.');
    const [u] = await tx.update(takeovers).set({ status: 'DRAFT', version: t.version + 1 }).where(eq(takeovers.id, t.id)).returning({ version: takeovers.version });
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'takeover.reopened', entityType: 'takeover', entityId: t.id, before: { status: 'SUBMITTED' }, after: { status: 'DRAFT' }, ip: actor.ip });
    return { takeoverId: t.id, version: u!.version };
  });
}

/** takeover.cancel — the raiser or an OH, with a reason (DV 5.077); never once a lender payout is not cancelled (DB). */
export async function cancelTakeover(db: DbOrTx, actor: Actor, input: unknown): Promise<{ takeoverId: string }> {
  assertCan(actor, 'takeover.cancel');
  const inp = parseInput(cancelTakeoverInputSchema, input);
  return db.transaction(async (tx) => {
    const [peek] = await tx.select({ requestId: takeovers.requestId }).from(takeovers).where(eq(takeovers.id, inp.takeoverId));
    if (!peek) throw new NotFoundError('This takeover was not found.');
    const [r] = peek.requestId ? await tx.select().from(requests).where(eq(requests.id, peek.requestId)).for('update') : [null];
    const t = await lockForEdit(tx, actor, inp.takeoverId, 'takeover.cancel');
    if (t.version !== inp.version) throw new StaleEditError();
    if (!['DRAFT', 'SUBMITTED', 'APPROVED'].includes(t.status)) throw new ValidationError('A takeover with money paid to a lender is not cancelled; it is closed by conversion, back-out or loss.');
    if (r && (r.status === 'PENDING' || r.status === 'RETURNED')) {
      if (r.raisedBy !== actor.staffId) throw new ForbiddenError('Its approval request is still open: ask the approver to reject it, or the person who raised it to cancel.');
      await cancelRequest(tx, actor, { requestId: r.id, expectedVersion: r.version, reason: inp.reason });
    }
    await tx.update(takeovers).set({ status: 'CANCELLED', cancelledBy: actor.staffId, cancelledAt: new Date(), cancelReason: inp.reason, version: t.version + 1 })
      .where(eq(takeovers.id, t.id));
    await completeActionItemsByDedupeKey(tx, `takeover.receiptToConfirm:${t.id}`, actor.staffId);
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'takeover.cancelled', entityType: 'takeover', entityId: t.id,
      before: { status: t.status }, after: { status: 'CANCELLED' }, reason: inp.reason, ip: actor.ip,
    });
    return { takeoverId: t.id };
  });
}

/** takeover.view — the case with its lines and receipts (branch-scoped). */
export async function getTakeover(db: DbOrTx, actor: Actor, takeoverId: string): Promise<TakeoverView> {
  assertCan(actor, 'takeover.view');
  const [t] = await db.select({ t: takeovers, customerName: customers.fullName }).from(takeovers)
    .innerJoin(customers, eq(customers.id, takeovers.customerId)).where(eq(takeovers.id, takeoverId));
  if (!t || !can(actor, 'takeover.view', { branchId: t.t.branchId })) throw new NotFoundError('This takeover was not found.');
  const rows = await db.select({ x: takeoverLenderLoans, lenderName: lenders.name }).from(takeoverLenderLoans)
    .innerJoin(lenders, eq(lenders.id, takeoverLenderLoans.lenderId)).where(eq(takeoverLenderLoans.takeoverId, t.t.id)).orderBy(asc(takeoverLenderLoans.lineNo));
  const receipts = rows.length ? await db.select().from(takeoverReceipts).where(inArray(takeoverReceipts.lenderLoanId, rows.map((r) => r.x.id))).orderBy(asc(takeoverReceipts.createdAt)) : [];
  const lines: TakeoverLineView[] = rows.map(({ x, lenderName }) => ({
    id: x.id, lineNo: x.lineNo, lenderId: x.lenderId, lenderName, lenderLoanNo: x.lenderLoanNo, loanDate: x.loanDate, rateBpsPerMonth: x.rateBpsPerMonth,
    grossMg: x.grossMg, netMg: x.netMg, itemCount: x.itemCount, closingPaise: x.closingPaise, lenderChargesPaise: x.lenderChargesPaise, bufferPaise: x.bufferPaise,
    approved: x.approved, paidPaise: x.paidPaise, payoutId: x.payoutId, lenderConfirmed: x.lenderConfirmedAt !== null,
    receipts: receipts.filter((r) => r.lenderLoanId === x.id).map((r) => ({ id: r.id, source: r.source, confirmed: r.confirmedAt !== null, documentId: r.documentId })),
  }));
  return {
    id: t.t.id, ref: t.t.ref, customerId: t.t.customerId, customerName: t.customerName, branchId: t.t.branchId, concernId: t.t.concernId, status: t.t.status,
    expectedOutcome: t.t.expectedOutcome, raisedBy: t.t.raisedBy, requestId: t.t.requestId,
    settingsSnapshot: t.t.settingsSnapshot ? takeoverSettingsSnapshotSchema.parse(t.t.settingsSnapshot) : null,
    goldLotId: t.t.goldLotId, lines, moneyAtRisk: null, version: t.t.version,
  };
}

/** The jewels listed on a line's receipt (DV 5.039), for the line editor. */
export async function lineJewels(db: DbOrTx, lenderLoanId: string) {
  return db.select().from(takeoverReceiptJewels).where(eq(takeoverReceiptJewels.lenderLoanId, lenderLoanId)).orderBy(asc(takeoverReceiptJewels.lineNo));
}

const PAGE = 50;

/** takeover.view — my cases or all open ones of my branch (all branches for all-branch roles), newest first. */
export async function listTakeovers(db: DbOrTx, actor: Actor, filter: { status?: string; mine?: boolean; page?: number }): Promise<{ rows: TakeoverListRow[]; total: number }> {
  assertCan(actor, 'takeover.view');
  const scope = can(actor, 'takeover.view', { branchId: '00000000-0000-0000-0000-000000000000' }) ? null : actor.branchId;
  const page = Math.max(1, Math.floor(filter.page ?? 1));
  const status = filter.status === 'OPEN' || !filter.status ? null : filter.status;
  const where = and(
    scope ? eq(takeovers.branchId, scope) : undefined,
    filter.mine ? eq(takeovers.raisedBy, actor.staffId) : undefined,
    status ? eq(takeovers.status, status as TakeoverListRow['status']) : filter.status === 'OPEN' || !filter.status ? notInArrayTakeover(['CLOSED', 'CANCELLED']) : undefined,
  );
  const [{ total }] = await db.select({ total: count() }).from(takeovers).where(where) as [{ total: number }];
  const rows = await db.select({
    id: takeovers.id, ref: takeovers.ref, customerName: customers.fullName, status: takeovers.status, raisedAt: takeovers.createdAt,
    lenders: sql<number>`(SELECT count(*)::int FROM takeover_lender_loans x WHERE x.takeover_id = ${takeovers.id})`,
    amountPaise: sql<string>`(SELECT coalesce(sum(coalesce(x.closing_paise, 0) + x.lender_charges_paise + x.buffer_paise), 0)::text FROM takeover_lender_loans x WHERE x.takeover_id = ${takeovers.id})`,
  }).from(takeovers).innerJoin(customers, eq(customers.id, takeovers.customerId)).where(where)
    .orderBy(desc(takeovers.createdAt)).limit(PAGE).offset((page - 1) * PAGE);
  const now = Date.now();
  return {
    total: Number(total),
    rows: rows.map((r) => ({ ...r, lenders: Number(r.lenders), amountPaise: BigInt(r.amountPaise), ageHours: Math.floor((now - r.raisedAt.getTime()) / 3_600_000) })),
  };
}

/** Raiser names for a list (the list shows who raised each case). */
export async function staffNames(db: DbOrTx, ids: string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const r = await db.select({ id: staff.id, name: staff.name }).from(staff).where(inArray(staff.id, ids));
  return new Map(r.map((x) => [x.id, x.name]));
}

/** takeover.raise — a customer by CID for the new-takeover screen (branch-scoped; the CID is posted, never in a URL). */
export async function findTakeoverCustomer(db: DbOrTx, actor: Actor, cid: string): Promise<{ id: string; cid: string; name: string; branchId: string; kycVerified: boolean }> {
  assertCan(actor, 'takeover.raise');
  const [c] = await db.select({ id: customers.id, cid: customers.cid, name: customers.fullName, branchId: customers.branchId, riskFlags: customers.riskFlags })
    .from(customers).where(eq(customers.cid, cid.trim().toUpperCase()));
  if (!c || !can(actor, 'takeover.raise', { branchId: c.branchId })) throw new NotFoundError('No customer with this CID at your branch.');
  return { id: c.id, cid: c.cid, name: c.name, branchId: c.branchId, kycVerified: !c.riskFlags.some((f) => (FLAGGED_LOAN_RISK_FLAGS as readonly string[]).includes(f)) };
}
