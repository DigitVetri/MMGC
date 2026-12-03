// Owner: Stage 4 track A (lot page). Place, holder, status, reference, frozen banner, the open hand-over and the
// timeline of every custody fact (events, hand-overs started / cancelled, freezes, unfreezes, lot changes) — ids and
// numbers only, no customer data. Branch-scoped through lotScope (NotFound outside it).
import {
  alias, and, asc, custodyEvents, custodyHandovers, desc, eq, goldLotChanges, goldLotFreezes, goldLotUnfreezeRequests, goldLots, isNull, loans, staff,
  type DbOrTx,
} from '@mmgc/db';
import { isUuid } from '@mmgc/domain';
import { NotFoundError, assertCan, type Actor } from '@mmgc/platform';
import { lotScope } from './a-common';
import { handoverRows, lotRows } from './handover';
import type { LotPage, LotTimelineEntry } from './types';

// Track A's read models for the screens (re-exported through this file, which the package index exports).
export * from './a-pages';

const designated = alias(staff, 'designated');
const decider = alias(staff, 'decider');

/** custody.view, branch-scoped — place, holder, status, reference, frozen banner, the timeline, photos. NotFound outside scope. */
export async function getLotPage(db: DbOrTx, actor: Actor, lotId: string): Promise<LotPage> {
  assertCan(actor, 'custody.view');
  if (!isUuid(lotId)) throw new NotFoundError('This gold lot was not found.');
  const [row] = await lotRows(db, and(eq(goldLots.id, lotId), lotScope(actor)), 1);
  if (!row) throw new NotFoundError('This gold lot was not found.');
  const [extra] = await db.select({
    ownerKind: goldLots.ownerKind, branchId: goldLots.branchId, referencePhotoKeys: goldLots.referencePhotoKeys, lastEventSeq: goldLots.lastEventSeq,
  }).from(goldLots).where(eq(goldLots.id, lotId));
  const [freeze] = await db.select({
    id: goldLotFreezes.id, cause: goldLotFreezes.cause, raisedAt: goldLotFreezes.raisedAt, differenceMg: goldLotFreezes.differenceMg, designatedOhName: designated.name,
  }).from(goldLotFreezes).leftJoin(designated, eq(designated.id, goldLotFreezes.verificationDesignatedBy))
    .where(and(eq(goldLotFreezes.lotId, lotId), isNull(goldLotFreezes.unfrozenAt)));
  const [openHandover] = await handoverRows(db, and(eq(custodyHandovers.lotId, lotId), eq(custodyHandovers.status, 'PENDING_RECEIPT')), new Date(), 1);
  const [loan] = await db.select({ id: loans.id, subHead: loans.subHead }).from(loans).where(eq(loans.goldLotId, lotId)).orderBy(desc(loans.createdAt)).limit(1);
  return {
    lot: { ...row, ownerKind: extra!.ownerKind, branchId: extra!.branchId, referencePhotoCount: extra!.referencePhotoKeys.length, lastEventSeq: extra!.lastEventSeq },
    openFreeze: freeze ?? null,
    openHandover: openHandover ?? null,
    timeline: await lotTimeline(db, lotId),
    loan: loan ?? null,
  };
}

/** Every custody fact of a lot, newest first. */
export async function lotTimeline(db: DbOrTx, lotId: string): Promise<LotTimelineEntry[]> {
  const out: LotTimelineEntry[] = [];
  const events = await db.select({
    id: custodyEvents.id, at: custodyEvents.createdAt, kind: custodyEvents.kind, differenceMg: custodyEvents.differenceMg, photoKeys: custodyEvents.photoKeys,
    byName: staff.name, seq: custodyEvents.seq,
  }).from(custodyEvents).innerJoin(staff, eq(staff.id, custodyEvents.recordedBy)).where(eq(custodyEvents.lotId, lotId)).orderBy(asc(custodyEvents.seq));
  for (const e of events) {
    out.push({ at: e.at, kind: 'EVENT', detail: e.kind, eventId: e.id, differenceMg: e.kind === 'INTAKE' || e.kind === 'OPENING' ? null : e.differenceMg, photoCount: e.photoKeys.length, byName: e.byName });
  }
  const hos = await db.select({
    id: custodyHandovers.id, purpose: custodyHandovers.purpose, startedAt: custodyHandovers.startedAt, cancelledAt: custodyHandovers.cancelledAt,
    giverPhotoKeys: custodyHandovers.giverPhotoKeys, byName: staff.name,
  }).from(custodyHandovers).innerJoin(staff, eq(staff.id, custodyHandovers.fromStaffId)).where(eq(custodyHandovers.lotId, lotId));
  for (const h of hos) {
    out.push({ at: h.startedAt, kind: 'HANDOVER_STARTED', detail: h.purpose, eventId: h.giverPhotoKeys.length ? h.id : null, differenceMg: null, photoCount: h.giverPhotoKeys.length, byName: h.byName });
    if (h.cancelledAt) out.push({ at: h.cancelledAt, kind: 'HANDOVER_CANCELLED', detail: h.purpose, eventId: null, differenceMg: null, photoCount: 0, byName: h.byName });
  }
  const freezes = await db.select({
    id: goldLotFreezes.id, cause: goldLotFreezes.cause, raisedAt: goldLotFreezes.raisedAt, differenceMg: goldLotFreezes.differenceMg, byName: staff.name,
    unfrozenAt: goldLotFreezes.unfrozenAt, deciderName: decider.name,
  }).from(goldLotFreezes)
    .leftJoin(staff, eq(staff.id, goldLotFreezes.raisedBy))
    .leftJoin(goldLotUnfreezeRequests, eq(goldLotUnfreezeRequests.id, goldLotFreezes.unfrozenByRequestId))
    .leftJoin(decider, eq(decider.id, goldLotUnfreezeRequests.decidedBy))
    .where(eq(goldLotFreezes.lotId, lotId));
  for (const f of freezes) {
    out.push({ at: f.raisedAt, kind: 'FREEZE', detail: f.cause, eventId: null, differenceMg: f.differenceMg, photoCount: 0, byName: f.byName });
    if (f.unfrozenAt) out.push({ at: f.unfrozenAt, kind: 'UNFREEZE', detail: f.cause, eventId: null, differenceMg: null, photoCount: 0, byName: f.deciderName });
  }
  const changes = await db.select({
    id: goldLotChanges.id, at: goldLotChanges.createdAt, kind: goldLotChanges.kind, photoKeys: goldLotChanges.referencePhotoKeysAfter, byName: staff.name,
    before: goldLotChanges.referenceGrossBeforeMg, after: goldLotChanges.referenceGrossAfterMg,
  }).from(goldLotChanges).innerJoin(staff, eq(staff.id, goldLotChanges.recordedBy)).where(eq(goldLotChanges.lotId, lotId));
  for (const c of changes) {
    const n = c.photoKeys?.length ?? 0;
    out.push({
      at: c.at, kind: 'CHANGE', detail: c.kind, eventId: n ? c.id : null, differenceMg: c.before !== null && c.after !== null ? c.after - c.before : null,
      photoCount: n, byName: c.byName,
    });
  }
  // Newest first; same instant → the order they happened in a transaction (event, then freeze).
  const rank: Record<LotTimelineEntry['kind'], number> = { HANDOVER_STARTED: 0, EVENT: 1, FREEZE: 2, CHANGE: 3, UNFREEZE: 4, HANDOVER_CANCELLED: 5 };
  return out.sort((a, b) => b.at.getTime() - a.at.getTime() || rank[b.kind] - rank[a.kind]);
}
