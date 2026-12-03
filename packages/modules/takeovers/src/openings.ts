// Stage 5 · E — takeovers running at go-live (S5-Q4): Accounts record one (customer, lender lines paid, the payment date,
// where the gold is); an OH — not the recorder — confirms it. Confirming creates the takeover in its real state (PAID, lines
// approved and paid), opens money at risk from the real payment date and posts the opening receivable once
// (Dr takeover receivable / Cr opening equity — to be agreed with the CA with the Stage 8 opening balances).
// Gold already WITH_MMGC: the confirming OH also registers its takeover lot (where it is kept, photos; Stage 4's OPENING
// event) and the takeover starts COLLECTED, waiting for its re-appraisal.
import {
  concerns, custodyLocations, customers, eq, goldLots, lenders, staff, takeoverLenderLoans, takeoverOpenings, takeovers, type DbOrTx, type Tx,
} from '@mmgc/db';
import { plannedLotIdFromPhotos, recordOpeningInTx } from '@mmgc/custody';
import { nextGoldLotNo } from '@mmgc/lending';
import { accountCode, confirmOpeningTakeoverInputSchema, recordOpeningTakeoverInputSchema, todayIST } from '@mmgc/domain';
import { ensureAccount, ensureTakeoverReceivableAccount, post } from '@mmgc/ledger';
import {
  ConflictError, NotFoundError, ValidationError, assertCan, can, completeActionItemsByDedupeKey, createActionItem, parseInput, recordAudit, type Actor,
} from '@mmgc/platform';
import { z } from 'zod';
import { openMoneyAtRiskInTx } from './money-at-risk';
import { buildSettingsSnapshot } from './settings';
import { nextTakeoverRef } from './takeover';
import type { OpeningRow } from './types';

type Line = { lenderId: string; lenderLoanNo: string; paidPaise: string; grossMg: number | null };

/** takeover.opening.record. */
export async function recordOpeningTakeover(db: DbOrTx, actor: Actor, input: unknown): Promise<{ openingId: string }> {
  const i = parseInput(recordOpeningTakeoverInputSchema, input);
  assertCan(actor, 'takeover.opening.record', { branchId: i.branchId });
  return db.transaction(async (tx) => {
    const [c] = await tx.select({ id: customers.id }).from(customers).where(eq(customers.id, i.customerId));
    if (!c) throw new NotFoundError('This customer was not found.');
    const [k] = await tx.select({ active: concerns.active }).from(concerns).where(eq(concerns.id, i.concernId));
    if (!k?.active) throw new ValidationError('Choose a concern in use.', { concernId: 'Choose another' });
    if (i.paidOn > todayIST()) throw new ValidationError('The payment date cannot be in the future.', { paidOn: 'Today or earlier' });
    for (const l of i.lines) {
      const [x] = await tx.select({ status: lenders.status }).from(lenders).where(eq(lenders.id, l.lenderId));
      if (!x || x.status !== 'ACTIVE') throw new ValidationError('Every lender must be a checked lender.', { lines: 'Choose checked lenders' });
    }
    const total = i.lines.reduce((s, l) => s + BigInt(l.paidPaise), 0n);
    let row;
    try {
      [row] = await tx.insert(takeoverOpenings).values({
        customerId: i.customerId, branchId: i.branchId, concernId: i.concernId, paidOn: i.paidOn, goldPlace: i.goldPlace, lines: i.lines, totalPaidPaise: total,
        recordedBy: actor.staffId,
      }).returning({ id: takeoverOpenings.id });
    } catch (e) {
      if (String((e as { cause?: { code?: string } }).cause?.code) === '23505') throw new ConflictError('This customer already has an opening takeover waiting for the OH.');
      throw e;
    }
    await createActionItem(tx, {
      kind: 'takeover.openingToConfirm', assigneeRole: 'OH', branchId: i.branchId, entityType: 'takeover_opening', entityId: row!.id, href: '/takeovers/opening',
      params: { amount: total.toString() }, dedupeKey: `takeover.openingToConfirm:${row!.id}`,
    });
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'takeover.opening_recorded', entityType: 'takeover_opening', entityId: row!.id, after: { ...i, totalPaidPaise: total }, ip: actor.ip });
    return { openingId: row!.id };
  });
}

async function lockOpening(tx: DbOrTx, actor: Actor, openingId: string, version: number) {
  const [o] = await tx.select().from(takeoverOpenings).where(eq(takeoverOpenings.id, openingId)).for('update');
  if (!o || !can(actor, 'takeover.opening.confirm', { branchId: o.branchId })) throw new NotFoundError('This opening takeover was not found.');
  if (o.status !== 'PENDING_CONFIRMATION') throw new ConflictError('This opening takeover was already decided.');
  if (o.version !== version) throw new ConflictError('Someone changed this record. Reload and try again.');
  if (o.recordedBy === actor.staffId) throw new ValidationError('Another person confirms what you recorded.');
  return o;
}

/** takeover.opening.confirm. */
export async function confirmOpeningTakeover(db: DbOrTx, actor: Actor, input: unknown): Promise<{ takeoverId: string; moneyAtRiskId: string }> {
  const i = parseInput(confirmOpeningTakeoverInputSchema, input);
  assertCan(actor, 'takeover.opening.confirm');
  return db.transaction(async (tx) => {
    const o = await lockOpening(tx, actor, i.openingId, i.version);
    const withMmgc = o.goldPlace === 'WITH_MMGC';
    const grossMg = (o.lines as Line[]).reduce((a, l) => a + (l.grossMg ?? 0), 0);
    if (withMmgc) {
      if ((o.lines as Line[]).some((l) => !l.grossMg)) throw new ValidationError('Gold already with MMGC needs the gross weight of every lender loan. Reject the record and enter it again.');
      if (!i.locationId) throw new ValidationError('Choose where the gold is kept.', { locationId: 'Choose the counter or locker' });
      if (i.photoKeys.length === 0) throw new ValidationError('Take at least one photo of the gold.', { photoKeys: 'Take a photo' });
    }
    const ref = await nextTakeoverRef(tx);
    const [t] = await tx.insert(takeovers).values({
      ref, customerId: o.customerId, branchId: o.branchId, concernId: o.concernId, raisedBy: o.recordedBy, expectedOutcome: 'LOAN', status: 'PAID', isOpening: true,
      settingsSnapshot: await buildSettingsSnapshot(tx, { funded: false }), submittedAt: new Date(),
      referralPartnerId: null, switchReasonCode: null, switchReasonNote: null,
    }).returning({ id: takeovers.id });
    await tx.update(takeoverOpenings).set({ status: 'CONFIRMED', confirmedBy: actor.staffId, confirmedAt: new Date(), takeoverId: t!.id, version: o.version + 1 })
      .where(eq(takeoverOpenings.id, o.id));
    const lines = o.lines as Line[];
    const paidAt = new Date(`${o.paidOn}T12:00:00+05:30`);
    let lineNo = 0;
    for (const l of lines) {
      lineNo += 1;
      await tx.insert(takeoverLenderLoans).values({
        takeoverId: t!.id, lineNo, lenderId: l.lenderId, lenderLoanNo: l.lenderLoanNo, loanDate: null, rateBpsPerMonth: null, grossMg: l.grossMg, netMg: null, itemCount: null,
        closingPaise: BigInt(l.paidPaise), lenderChargesPaise: 0n, approved: true, decidedAt: paidAt, paidPaise: BigInt(l.paidPaise), paidAt,
      });
    }
    const m = await openMoneyAtRiskInTx(tx, actor, { takeoverId: t!.id, payoutId: null, amountPaise: o.totalPaidPaise, openedAt: paidAt, kind: 'TAKEOVER' });
    if (withMmgc) await registerOpeningTakeoverLot(tx as Tx, actor, { takeoverId: t!.id, ref, openingId: o.id, customerId: o.customerId, branchId: o.branchId, grossMg, locationId: i.locationId!, photoKeys: i.photoKeys });
    const [k] = await tx.select({ code: concerns.code }).from(concerns).where(eq(concerns.id, o.concernId));
    await ensureTakeoverReceivableAccount(tx, { concernId: o.concernId, concernCode: k!.code });
    await ensureAccount(tx, { code: accountCode.openingEquity(k!.code), name: `Opening balances (${k!.code})`, type: 'EQUITY', kind: 'OTHER' });
    await post(tx, actor, {
      kind: 'OPENING_BALANCE', businessDate: o.paidOn, narration: `Takeover ${ref} running at go-live: paid to the lenders before go-live`,
      branchId: o.branchId, concernId: o.concernId, takeoverId: t!.id, source: { type: 'takeover_opening', id: o.id },
      entries: [
        { accountCode: accountCode.takeoverReceivable(k!.code), side: 'DR', amountPaise: o.totalPaidPaise, loanId: null, memo: null },
        { accountCode: accountCode.openingEquity(k!.code), side: 'CR', amountPaise: o.totalPaidPaise, loanId: null, memo: null },
      ],
    });
    await completeActionItemsByDedupeKey(tx, `takeover.openingToConfirm:${o.id}`, actor.staffId);
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'takeover.opening_confirmed', entityType: 'takeover', entityId: t!.id, after: { ref, openingId: o.id, moneyAtRiskId: m.moneyAtRiskId, totalPaidPaise: o.totalPaidPaise }, ip: actor.ip });
    return { takeoverId: t!.id, moneyAtRiskId: m.moneyAtRiskId };
  });
}

/**
 * The takeover lot of gold already WITH_MMGC at go-live: inserted at the chosen counter / locker, its OPENING custody event
 * on the confirming OH's device, then the takeover COLLECTED (DB: the lot is set with its first event in this transaction).
 * The reference net weight is the gross until the re-appraisal measures it.
 */
async function registerOpeningTakeoverLot(tx: Tx, actor: Actor, i: { takeoverId: string; ref: string; openingId: string; customerId: string; branchId: string; grossMg: number; locationId: string; photoKeys: string[] }): Promise<void> {
  const lotId = plannedLotIdFromPhotos(i.openingId, i.photoKeys);
  const [loc] = await tx.select({ kind: custodyLocations.kind, branchId: custodyLocations.branchId }).from(custodyLocations).where(eq(custodyLocations.id, i.locationId));
  if (!loc || loc.branchId !== i.branchId || (loc.kind !== 'COUNTER' && loc.kind !== 'LOCKER')) throw new ValidationError('Choose a counter or locker of the takeover\'s branch.', { locationId: 'Choose another' });
  await tx.insert(goldLots).values({
    id: lotId, lotNo: await nextGoldLotNo(tx), ownerKind: 'TAKEOVER', customerId: i.customerId, branchId: i.branchId, referenceGrossMg: i.grossMg, referenceNetMg: i.grossMg,
    referencePhotoKeys: i.photoKeys, location: loc.kind, locationId: i.locationId, holderStaffId: actor.staffId, createdBy: actor.staffId,
  });
  await recordOpeningInTx(tx, actor, { lotId, locationId: i.locationId, holderStaffId: actor.staffId, photoKeys: i.photoKeys });
  const [t] = await tx.select({ version: takeovers.version }).from(takeovers).where(eq(takeovers.id, i.takeoverId));
  await tx.update(takeovers).set({ status: 'COLLECTED', goldLotId: lotId, version: t!.version + 1 }).where(eq(takeovers.id, i.takeoverId));
  await createActionItem(tx, {
    kind: 'takeover.reappraisalDue', assigneeRole: 'OH', branchId: i.branchId, entityType: 'takeover', entityId: i.takeoverId, href: `/takeovers/${i.takeoverId}`,
    params: { ref: i.ref }, dedupeKey: `takeover.reappraisalDue:${i.takeoverId}`,
  });
}

/** takeover.opening.confirm. */
export async function rejectOpeningTakeover(db: DbOrTx, actor: Actor, input: unknown): Promise<{ openingId: string }> {
  const i = parseInput(confirmOpeningTakeoverInputSchema.extend({ reason: z.string().trim().min(3, 'Say why (at least 3 characters)').max(500) }), input);
  assertCan(actor, 'takeover.opening.confirm');
  return db.transaction(async (tx) => {
    const o = await lockOpening(tx, actor, i.openingId, i.version);
    await tx.update(takeoverOpenings).set({ status: 'REJECTED', confirmedBy: actor.staffId, confirmedAt: new Date(), rejectReason: i.reason, version: o.version + 1 }).where(eq(takeoverOpenings.id, o.id));
    await completeActionItemsByDedupeKey(tx, `takeover.openingToConfirm:${o.id}`, actor.staffId);
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'takeover.opening_rejected', entityType: 'takeover_opening', entityId: o.id, reason: i.reason, ip: actor.ip });
    return { openingId: o.id };
  });
}

/** takeover.opening.record / confirm — waiting ones first. */
export async function listOpeningTakeovers(db: DbOrTx, actor: Actor): Promise<OpeningRow[]> {
  if (!can(actor, 'takeover.opening.record') && !can(actor, 'takeover.opening.confirm')) assertCan(actor, 'takeover.opening.confirm');
  const rows = await db.select({ o: takeoverOpenings, name: customers.fullName, by: staff.name }).from(takeoverOpenings)
    .innerJoin(customers, eq(customers.id, takeoverOpenings.customerId)).innerJoin(staff, eq(staff.id, takeoverOpenings.recordedBy))
    .orderBy(takeoverOpenings.createdAt).limit(500);
  return rows
    .filter((r) => can(actor, 'takeover.opening.record', { branchId: r.o.branchId }) || can(actor, 'takeover.opening.confirm', { branchId: r.o.branchId }))
    .sort((a, b) => Number(b.o.status === 'PENDING_CONFIRMATION') - Number(a.o.status === 'PENDING_CONFIRMATION'))
    .map((r) => ({
      id: r.o.id, customerId: r.o.customerId, customerName: r.name, paidOn: r.o.paidOn, totalPaidPaise: r.o.totalPaidPaise, status: r.o.status, recordedBy: r.by,
      recordedById: r.o.recordedBy, version: r.o.version, goldPlace: r.o.goldPlace, branchId: r.o.branchId, takeoverId: r.o.takeoverId, lineCount: (r.o.lines as Line[]).length,
    }));
}
