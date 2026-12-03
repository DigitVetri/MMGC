// Stage 7 · B2c — changes to a running pledge and complaints about gold that came back.
//   · Amount change at a renewal (DV 7.130): the Banker asks for it (PLEDGE_AMOUNT_CHANGE, the pledge approval chain on the
//     new amount); once approved, the renewal is recorded carrying it, and Accounts confirms the renewal with the day and
//     bank account the money moved (confirmPrincipalChangeInTx posts it; interest runs on the new amount from that day).
//   · Part release (DV 7.153): some customers' gold comes back while the pledge runs on, where the institution's card
//     allows part release. PLEDGE_PART_RELEASE (the release chain on the money repaid) → the Banker applies it → Accounts
//     records the payment and slip → another Accounts person confirms (posted) → the freed lots are collected by the usual
//     PLEDGE_COLLECTION hand-overs (PLEDGE_RETURN to their status before); the pledge stays ACTIVE on the smaller amount.
//   · Complaint (DV 7.145): a jewel missing or damaged when gold came back — the lot is frozen (the customer's closing waits),
//     the OH and the MDs are told; the Banker's complaint letter is approved by an MD (MMGC-360 has no Legal role), recorded
//     sent, and an MD records how it was resolved. Unfreezing is the custody unfreeze (OH proposes, an MD confirms).
import { randomUUID } from 'node:crypto';
import { and, eq, goldLots, inArray, isNull, pledgeChanges, pledgeComplaints, pledgeLots, requests, type DbOrTx, type Tx } from '@mmgc/db';
import { PLEDGE_COMPLAINT_KINDS } from '@mmgc/domain';
import { freezeLotInTx } from '@mmgc/custody';
import {
  ConflictError, NotFoundError, ValidationError, assertCan, assertDifferentPeople, can, completeActionItemsByDedupeKey, createActionItem, parseInput, recordAudit,
  type Actor,
} from '@mmgc/platform';
import { closeToCompleteItem, raiseRequest } from '@mmgc/workflow';
import { z } from 'zod';
import { rateCardInForce } from './institutions';
import {
  PLEDGE_FILE_KEY, confirmPrincipalChangeInTx, currentTerms, istToday, lockPledge, memberHeadroom, pledgeBankAccount, pledgeEvent, pledgeItem,
} from './pledges';

const uuid = z.uuid();
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Pick a date');
const paise = z.string().trim().regex(/^\d{1,15}$/, 'Whole paise').refine((v) => BigInt(v) > 0n, 'More than ₹0');
const reason = z.string().trim().min(3, 'Write a few words').max(500);
const fileOf = (pledgeId: string, key: string, field: string, what: string) => {
  const m = PLEDGE_FILE_KEY.exec(key);
  if (!m || m[1] !== pledgeId) throw new ValidationError(`Upload the ${what} again.`, { [field]: `Upload the ${what}` });
  return key;
};

async function assertNoOpenChange(tx: DbOrTx, pledgeId: string) {
  const [open] = await tx.select({ id: pledgeChanges.id }).from(pledgeChanges)
    .where(and(eq(pledgeChanges.pledgeId, pledgeId), isNull(pledgeChanges.confirmedAt), isNull(pledgeChanges.cancelledAt)));
  if (open) throw new ConflictError('Another amount change or part release of this pledge is open. Finish or cancel it first.');
}

/** pledges.manage — DV 7.130: ask to borrow more or repay part at the next renewal (full pledge approval on the new amount). */
export async function requestPledgeAmountChange(db: DbOrTx, actor: Actor, input: unknown): Promise<{ changeId: string; requestId: string; ref: string }> {
  assertCan(actor, 'pledges.manage');
  const inp = parseInput(z.object({ pledgeId: uuid, newPrincipalPaise: paise, reason }).strict(), input);
  return db.transaction(async (tx) => {
    const p = await lockPledge(tx, actor, inp.pledgeId, 'pledges.manage');
    if (p.status !== 'ACTIVE' || p.releaseRequestId) throw new ConflictError('Only an active pledge with no release raised changes its amount.');
    await assertNoOpenChange(tx, p.id);
    const { principalPaise } = await currentTerms(tx, p);
    const next = BigInt(inp.newPrincipalPaise);
    if (next === principalPaise) throw new ValidationError('That is the amount borrowed now.', { newPrincipalPaise: 'A different amount' });
    if (next > principalPaise) {
      const room = await memberHeadroom(tx, p.memberId, null);
      if (next - principalPaise > room.totalPaise) throw new ValidationError('More than the member\'s limit allows.', { newPrincipalPaise: 'Within the member\'s limit' });
    }
    const changeId = randomUUID();
    const r = await raiseRequest(tx, actor, {
      type: 'PLEDGE_AMOUNT_CHANGE', subject: { type: 'PLEDGE', id: p.id }, amountPaise: String(next),
      data: { pledgeId: p.id, ref: p.ref, changeId, oldPrincipalPaise: String(principalPaise), newPrincipalPaise: String(next), reason: inp.reason },
    });
    await tx.insert(pledgeChanges).values({
      id: changeId, pledgeId: p.id, kind: 'AMOUNT_CHANGE', oldPrincipalPaise: principalPaise, newPrincipalPaise: next, reason: inp.reason, requestId: r.requestId, raisedBy: actor.staffId,
    });
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'pledge.amount_change_requested', entityType: 'pledge', entityId: p.id, after: { changeId, request: r.ref, newPrincipalPaise: String(next) }, reason: inp.reason, ip: actor.ip });
    return { changeId, requestId: r.requestId, ref: r.ref };
  });
}

/** pledges.manage — DV 7.153: release some lots of a running pledge, part repaid (the institution's card must allow it). */
export async function requestPledgePartRelease(db: DbOrTx, actor: Actor, input: unknown): Promise<{ changeId: string; requestId: string; ref: string }> {
  assertCan(actor, 'pledges.manage');
  const inp = parseInput(z.object({ pledgeId: uuid, lotIds: z.array(uuid).min(1).max(200), repayPaise: paise, reason }).strict(), input);
  return db.transaction(async (tx) => {
    const p = await lockPledge(tx, actor, inp.pledgeId, 'pledges.manage');
    if (p.status !== 'ACTIVE' || p.releaseRequestId) throw new ConflictError('Only an active pledge with no release raised releases part of its gold.');
    await assertNoOpenChange(tx, p.id);
    const card = p.rateCardId ? await rateCardInForce(tx, p.institutionBranchId, istToday()) : null;
    if (!card?.terms.partRelease) throw new ValidationError('The institution\'s rate card does not allow a part release: release the whole pledge and pledge the rest again (DV 7.153).');
    const lots = await tx.select({ lotId: pledgeLots.lotId, lotNo: goldLots.lotNo, open: pledgeLots.open, deliveredAt: pledgeLots.deliveredAt })
      .from(pledgeLots).innerJoin(goldLots, eq(goldLots.id, pledgeLots.lotId)).where(eq(pledgeLots.pledgeId, p.id));
    const open = lots.filter((l) => l.open && l.deliveredAt);
    const chosen = open.filter((l) => inp.lotIds.includes(l.lotId));
    if (chosen.length !== new Set(inp.lotIds).size) throw new ValidationError('Choose lots that are at the institution on this pledge.', { lotIds: 'Choose again' });
    if (chosen.length === open.length) throw new ValidationError('That is all the gold: release the whole pledge instead.', { lotIds: 'Leave some gold in the pledge' });
    const { principalPaise } = await currentTerms(tx, p);
    const repay = BigInt(inp.repayPaise);
    if (repay >= principalPaise) throw new ValidationError('Less than the amount borrowed (otherwise release the whole pledge).', { repayPaise: 'Less than borrowed' });
    const changeId = randomUUID();
    const r = await raiseRequest(tx, actor, {
      type: 'PLEDGE_PART_RELEASE', subject: { type: 'PLEDGE', id: p.id }, amountPaise: String(repay),
      data: { pledgeId: p.id, ref: p.ref, changeId, principalPaise: String(repay), newPrincipalPaise: String(principalPaise - repay), lotNos: chosen.map((l) => l.lotNo), reason: inp.reason },
    });
    await tx.insert(pledgeChanges).values({
      id: changeId, pledgeId: p.id, kind: 'PART_RELEASE', oldPrincipalPaise: principalPaise, newPrincipalPaise: principalPaise - repay, lotIds: chosen.map((l) => l.lotId),
      reason: inp.reason, requestId: r.requestId, raisedBy: actor.staffId,
    });
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'pledge.part_release_requested', entityType: 'pledge', entityId: p.id, after: { changeId, request: r.ref, repayPaise: String(repay), lots: chosen.length }, reason: inp.reason, ip: actor.ip });
    return { changeId, requestId: r.requestId, ref: r.ref };
  });
}

async function lockChange(tx: DbOrTx, actor: Actor, changeId: string, permission: Parameters<typeof can>[1]) {
  const [peek] = await tx.select({ pledgeId: pledgeChanges.pledgeId }).from(pledgeChanges).where(eq(pledgeChanges.id, changeId));
  if (!peek) throw new NotFoundError('This change was not found.');
  const p = await lockPledge(tx, actor, peek.pledgeId, permission);
  const [c] = await tx.select().from(pledgeChanges).where(eq(pledgeChanges.id, changeId)).for('update');
  const [r] = await tx.select({ id: requests.id, status: requests.status, withdrawnAt: requests.withdrawnAt }).from(requests).where(eq(requests.id, c!.requestId));
  return { p, c: c!, approved: r?.status === 'COMPLETED' && !r.withdrawnAt, requestStatus: r?.status ?? null };
}

/** pledges.manage — cancels an open change not yet paid (its request turned down, or no longer wanted). */
export async function cancelPledgeChange(db: DbOrTx, actor: Actor, input: unknown): Promise<void> {
  assertCan(actor, 'pledges.manage');
  const inp = parseInput(z.object({ changeId: uuid, reason }).strict(), input);
  await db.transaction(async (tx) => {
    const { p, c, requestStatus } = await lockChange(tx, actor, inp.changeId, 'pledges.manage');
    if (c.confirmedAt || c.cancelledAt) throw new ConflictError('This change was already decided.');
    if (c.paidBy) throw new ConflictError('The money was already paid: Accounts confirms it.');
    if (requestStatus === 'PENDING') throw new ConflictError('Its request is still waiting for approval: withdraw it in Approvals first.');
    await tx.update(pledgeChanges).set({ cancelledBy: actor.staffId, cancelledAt: new Date() }).where(eq(pledgeChanges.id, c.id));
    await completeActionItemsByDedupeKey(tx, `funding.pledgePartReleaseToPay:${c.id}`, actor.staffId);
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'pledge.change_cancelled', entityType: 'pledge', entityId: p.id, after: { changeId: c.id }, reason: inp.reason, ip: actor.ip });
  });
}

/** pledges.manage — an approved part release: Accounts is asked to pay it. */
export async function applyPledgePartRelease(db: DbOrTx, actor: Actor, input: unknown): Promise<void> {
  assertCan(actor, 'pledges.manage');
  const inp = parseInput(z.object({ changeId: uuid }).strict(), input);
  await db.transaction(async (tx) => {
    const { p, c, approved } = await lockChange(tx, actor, inp.changeId, 'pledges.manage');
    if (c.kind !== 'PART_RELEASE' || c.confirmedAt || c.cancelledAt) throw new ConflictError('This part release is not open.');
    if (!approved) throw new ValidationError('The part release is not approved yet.');
    await createActionItem(tx, { ...pledgeItem(p, 'funding.pledgePartReleaseToPay', 'ACCOUNTS'), dedupeKey: `funding.pledgePartReleaseToPay:${c.id}` });
    await closeToCompleteItem(tx, c.requestId, actor.staffId);
  });
}

const partPaySchema = z.object({
  changeId: uuid, paidOn: isoDate, accountId: uuid, paymentRef: z.string().trim().min(3, 'The bank reference').max(60), slipFileKey: z.string(),
}).strict();

/** pledges.money — Accounts records the part repayment and the institution's slip. */
export async function recordPartReleasePayment(db: DbOrTx, actor: Actor, input: unknown): Promise<void> {
  assertCan(actor, 'pledges.money');
  const inp = parseInput(partPaySchema, input);
  if (inp.paidOn > istToday()) throw new ValidationError('Not a future date.', { paidOn: 'Not in the future' });
  await db.transaction(async (tx) => {
    const { p, c, approved } = await lockChange(tx, actor, inp.changeId, 'pledges.money');
    if (c.kind !== 'PART_RELEASE' || c.confirmedAt || c.cancelledAt || c.paidBy) throw new ConflictError('This part release is not waiting for its payment.');
    if (!approved) throw new ValidationError('The part release is not approved yet.');
    await pledgeBankAccount(tx, inp.accountId);
    await tx.update(pledgeChanges).set({
      paidBy: actor.staffId, effectiveDate: inp.paidOn, accountId: inp.accountId, paymentRef: inp.paymentRef, slipFileKey: fileOf(p.id, inp.slipFileKey, 'slipFileKey', 'release slip'),
    }).where(eq(pledgeChanges.id, c.id));
    await completeActionItemsByDedupeKey(tx, `funding.pledgePartReleaseToPay:${c.id}`, actor.staffId);
    await createActionItem(tx, { ...pledgeItem(p, 'funding.pledgePartReleasePaymentToConfirm', 'ACCOUNTS'), dedupeKey: `funding.pledgePartReleasePaymentToConfirm:${c.id}` });
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'pledge.part_release_paid', entityType: 'pledge', entityId: p.id, after: { changeId: c.id, paidOn: inp.paidOn }, ip: actor.ip });
  });
}

/** pledges.money — another person confirms the part repayment (posted); the freed lots may then be collected. */
export async function confirmPartReleasePayment(db: DbOrTx, actor: Actor, input: unknown): Promise<{ transactionId: string }> {
  assertCan(actor, 'pledges.money');
  const inp = parseInput(z.object({ changeId: uuid }).strict(), input);
  return db.transaction(async (tx) => {
    const { p, c } = await lockChange(tx, actor, inp.changeId, 'pledges.money');
    if (c.kind !== 'PART_RELEASE' || c.confirmedAt || c.cancelledAt || !c.paidBy) throw new ConflictError('This part release payment is not waiting to be confirmed.');
    assertDifferentPeople(c.paidBy, actor.staffId, 'record and confirm the same part repayment');
    const r = await confirmPrincipalChangeInTx(tx, actor, p, c, { effectiveDate: c.effectiveDate!, accountId: c.accountId!, paymentRef: c.paymentRef });
    await tx.update(pledgeLots).set({ releaseChangeId: c.id }).where(and(eq(pledgeLots.pledgeId, p.id), inArray(pledgeLots.lotId, c.lotIds), eq(pledgeLots.open, true)));
    await completeActionItemsByDedupeKey(tx, `funding.pledgePartReleasePaymentToConfirm:${c.id}`, actor.staffId);
    await createActionItem(tx, pledgeItem(p, 'funding.pledgeGoldToCollect', 'BANKER'));
    return r;
  });
}

// ---------------------------------------------------------------------------------------------------------- complaints

const complaintSchema = z.object({
  pledgeId: uuid, lotId: uuid, kind: z.enum(PLEDGE_COMPLAINT_KINDS), description: z.string().trim().min(3, 'Say what is missing or damaged').max(2000),
  photoFileKey: z.string().nullable().default(null), letterText: z.string().trim().min(10, 'Write the complaint letter').max(5000),
}).strict();

const complaintKey = (kind: string, id: string) => `${kind}:${id}`;

/** pledges.manage — DV 7.145: a jewel missing or damaged when gold came back. The lot is frozen; the OH and MDs are told. */
export async function raisePledgeComplaint(db: DbOrTx, actor: Actor, input: unknown): Promise<{ complaintId: string }> {
  assertCan(actor, 'pledges.manage');
  const inp = parseInput(complaintSchema, input);
  return db.transaction(async (tx) => {
    const p = await lockPledge(tx, actor, inp.pledgeId, 'pledges.manage');
    const [pl] = await tx.select({ returnedAt: pledgeLots.returnedAt, lotNo: goldLots.lotNo, status: goldLots.status }).from(pledgeLots)
      .innerJoin(goldLots, eq(goldLots.id, pledgeLots.lotId)).where(and(eq(pledgeLots.pledgeId, p.id), eq(pledgeLots.lotId, inp.lotId)));
    if (!pl?.returnedAt) throw new ValidationError('Raise it for a lot that came back from this pledge.', { lotId: 'Choose a lot that came back' });
    if (pl.status === 'RELEASED') throw new ConflictError(`Lot ${pl.lotNo} has already gone back to the customer.`);
    const f = await freezeLotInTx(tx as Tx, actor, { lotId: inp.lotId, cause: 'STAFF_FLAG', note: `Pledge ${p.ref}: jewel ${inp.kind === 'MISSING' ? 'missing' : 'damaged'} on return — ${inp.description}` });
    const id = randomUUID();
    await tx.insert(pledgeComplaints).values({
      id, pledgeId: p.id, lotId: inp.lotId, kind: inp.kind, description: inp.description, letterText: inp.letterText, freezeId: f.freezeId, raisedBy: actor.staffId,
      photoFileKey: inp.photoFileKey ? fileOf(p.id, inp.photoFileKey, 'photoFileKey', 'photo') : null,
    });
    const base = { entityType: 'pledge', entityId: p.id, href: `/funding/pledges/${p.id}`, params: { ref: p.ref, lotNo: pl.lotNo } };
    await createActionItem(tx, { ...base, kind: 'funding.pledgeComplaint', assigneeRole: 'OH', branchId: p.branchId, dedupeKey: complaintKey('funding.pledgeComplaint', id) });
    await createActionItem(tx, { ...base, kind: 'funding.pledgeComplaintLetter', assigneeRole: 'MD', dedupeKey: complaintKey('funding.pledgeComplaintLetter', id) });
    await pledgeEvent(tx, actor, p.id, 'COMPLAINT', istToday(), { note: `${pl.lotNo}: ${inp.kind}` });
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'pledge.complaint_raised', entityType: 'pledge', entityId: p.id, after: { complaintId: id, lotId: inp.lotId, kind: inp.kind, freezeId: f.freezeId }, ip: actor.ip });
    return { complaintId: id };
  });
}

async function lockComplaint(tx: DbOrTx, actor: Actor, complaintId: string, permission: Parameters<typeof can>[1]) {
  const [peek] = await tx.select({ pledgeId: pledgeComplaints.pledgeId }).from(pledgeComplaints).where(eq(pledgeComplaints.id, complaintId));
  if (!peek) throw new NotFoundError('This complaint was not found.');
  const p = await lockPledge(tx, actor, peek.pledgeId, permission);
  const [c] = await tx.select().from(pledgeComplaints).where(eq(pledgeComplaints.id, complaintId)).for('update');
  return { p, c: c! };
}

/** pledges.notice.decide (an MD, not who wrote it) — approves the complaint letter; the Banker is asked to send it. */
export async function approvePledgeComplaintLetter(db: DbOrTx, actor: Actor, input: unknown): Promise<void> {
  assertCan(actor, 'pledges.notice.decide');
  const inp = parseInput(z.object({ complaintId: uuid }).strict(), input);
  await db.transaction(async (tx) => {
    const { p, c } = await lockComplaint(tx, actor, inp.complaintId, 'pledges.notice.decide');
    if (c.status !== 'LETTER_TO_APPROVE') throw new ConflictError('This letter was already approved.');
    assertDifferentPeople(c.raisedBy, actor.staffId, 'write and approve the same complaint letter');
    await tx.update(pledgeComplaints).set({ status: 'LETTER_APPROVED', letterApprovedBy: actor.staffId, letterApprovedAt: new Date() }).where(eq(pledgeComplaints.id, c.id));
    await completeActionItemsByDedupeKey(tx, complaintKey('funding.pledgeComplaintLetter', c.id), actor.staffId);
    await createActionItem(tx, { ...pledgeItem(p, 'funding.pledgeComplaintToSend', 'BANKER'), dedupeKey: complaintKey('funding.pledgeComplaintToSend', c.id) });
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'pledge.complaint_letter_approved', entityType: 'pledge', entityId: p.id, after: { complaintId: c.id }, ip: actor.ip });
  });
}

/** pledges.manage — the approved letter was given to the institution. */
export async function sendPledgeComplaint(db: DbOrTx, actor: Actor, input: unknown): Promise<void> {
  assertCan(actor, 'pledges.manage');
  const inp = parseInput(z.object({ complaintId: uuid, sentOn: isoDate }).strict(), input);
  if (inp.sentOn > istToday()) throw new ValidationError('Not a future date.', { sentOn: 'Not in the future' });
  await db.transaction(async (tx) => {
    const { p, c } = await lockComplaint(tx, actor, inp.complaintId, 'pledges.manage');
    if (c.status !== 'LETTER_APPROVED') throw new ConflictError('The letter is sent once an MD has approved it.');
    await tx.update(pledgeComplaints).set({ status: 'SENT', sentBy: actor.staffId, sentOn: inp.sentOn }).where(eq(pledgeComplaints.id, c.id));
    await completeActionItemsByDedupeKey(tx, complaintKey('funding.pledgeComplaintToSend', c.id), actor.staffId);
    await createActionItem(tx, { ...pledgeItem(p, 'funding.pledgeComplaintToResolve', 'MD'), dedupeKey: complaintKey('funding.pledgeComplaintToResolve', c.id) });
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'pledge.complaint_sent', entityType: 'pledge', entityId: p.id, after: { complaintId: c.id, sentOn: inp.sentOn }, ip: actor.ip });
  });
}

/** pledges.notice.decide — an MD records how the complaint ended (the lot is unfrozen through the custody unfreeze). */
export async function resolvePledgeComplaint(db: DbOrTx, actor: Actor, input: unknown): Promise<void> {
  assertCan(actor, 'pledges.notice.decide');
  const inp = parseInput(z.object({ complaintId: uuid, resolution: z.string().trim().min(3, 'Say how it ended').max(1000) }).strict(), input);
  await db.transaction(async (tx) => {
    const { p, c } = await lockComplaint(tx, actor, inp.complaintId, 'pledges.notice.decide');
    if (c.status !== 'SENT') throw new ConflictError('The complaint is resolved once its letter was sent.');
    await tx.update(pledgeComplaints).set({ status: 'RESOLVED', resolvedBy: actor.staffId, resolvedAt: new Date(), resolution: inp.resolution }).where(eq(pledgeComplaints.id, c.id));
    for (const k of ['funding.pledgeComplaintToResolve', 'funding.pledgeComplaint']) await completeActionItemsByDedupeKey(tx, complaintKey(k, c.id), actor.staffId);
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'pledge.complaint_resolved', entityType: 'pledge', entityId: p.id, after: { complaintId: c.id }, reason: inp.resolution, ip: actor.ip });
  });
}
