// Owner: 3b track C. Hand-back (Stage 4 custody model, s4-plan §10.3, AM-4): a thin wrapper over Stage 4's startHandover
// (purpose RETURN_TO_CUSTOMER, jewel_ids for a part release) — the giver photographs in front of the customer, a witness
// confirms on their own phone (Stage 4 receiveHandover: re-weighs in grams with 3 decimals, photographs; the DB requires a
// different person on a different device); the lot becomes RELEASED only then. 3b's release gate tells Stage 4 which
// lot / jewels may leave.
import { z } from 'zod';
import {
  and, asc, custodyHandovers, desc, eq, goldLotChanges, goldLots, inArray, isNotNull, jewels, loanEvents, loans, requests, sql, staff, staffRoles, type DbOrTx, type Tx,
} from '@mmgc/db';
import { custodyPhotoKeyInput, geoSchema, type HandoverPurpose } from '@mmgc/domain';
import type { ReleaseAuthorisation } from '@mmgc/custody/kernel';
import { ConflictError, NotFoundError, ValidationError, assertCan, can, parseInput, type Actor } from '@mmgc/platform';
import { raisePledgeReleaseNeeded } from './closing';
import { markPhotoCheckUsed, photoGate } from './photo-match';
import { scopedServicingLoan, type ServicingLoan } from './servicing-loan';

/** Roles that may witness (receive) a hand-back on their own phone: Stage 4's custody.handover.receive. */
const WITNESS_ROLES = ['OH', 'LOCKER', 'APPRAISER', 'FIELD_RUNNER', 'BANKER', 'OPERATIONS'] as const;

/**
 * Stage 4's startHandover. Lending may import only the custody kernel (no lending ↔ custody module cycle — eslint), and
 * startHandover is a custody track file, so the app registers it once (apps/web hand-back action; H for the worker if
 * ever needed). Tests register a fake.
 */
export type HandoverStarter = (db: DbOrTx, actor: Actor, input: unknown) => Promise<{ handoverId: string; ref: string }>;
let handoverStarter: HandoverStarter | null = null;
export function registerHandoverStarter(fn: HandoverStarter): void {
  handoverStarter = fn;
}

// ---------------------------------------------------------------- the release gate (H registers it as custodyReleaseGate)

/** Jewels released by a completed part release and not yet handed back, per request (oldest request first). */
async function jewelsWaitingForHandback(tx: DbOrTx, lotId: string): Promise<{ requestId: string; jewelIds: string[] }[]> {
  const released = await tx.select({ id: jewels.id, requestId: jewels.releasedByRequestId, releasedAt: jewels.releasedAt })
    .from(jewels)
    .innerJoin(requests, eq(requests.id, jewels.releasedByRequestId))
    .where(and(eq(jewels.goldLotId, lotId), isNotNull(jewels.releasedAt), eq(requests.type, 'LOAN_PART_RELEASE'), eq(requests.status, 'COMPLETED')))
    .orderBy(asc(jewels.releasedAt), asc(jewels.lineNo));
  if (released.length === 0) return [];
  const handed = await tx.select({ jewelIds: custodyHandovers.jewelIds }).from(custodyHandovers)
    .where(and(eq(custodyHandovers.lotId, lotId), eq(custodyHandovers.purpose, 'RETURN_TO_CUSTOMER'), inArray(custodyHandovers.status, ['RECEIVED', 'RECEIVED_FROZEN'])));
  const gone = new Set(handed.flatMap((h) => h.jewelIds ?? []));
  const out = new Map<string, string[]>();
  for (const j of released) {
    if (gone.has(j.id)) continue;
    out.set(j.requestId!, [...(out.get(j.requestId!) ?? []), j.id]);
  }
  return [...out].map(([requestId, jewelIds]) => ({ requestId, jewelIds }));
}

/** The loan the lot was last under, and whether a CLOSURE at the counter (reason CLOSURE) closed it. */
async function lastLoanOfLot(tx: DbOrTx, lotId: string): Promise<{ id: string; status: string; closedByClosure: boolean } | null> {
  const [open] = await tx.select({ id: loans.id, status: loans.status }).from(loans)
    .where(and(eq(loans.goldLotId, lotId), sql`${loans.status} <> 'CLOSED'`));
  if (open) return { ...open, closedByClosure: false };
  const [closed] = await tx.select({ id: loans.id, status: loans.status, reason: sql<string | null>`${loanEvents.payload}->>'reason'` })
    .from(loans)
    .innerJoin(loanEvents, and(eq(loanEvents.loanId, loans.id), eq(loanEvents.kind, 'CLOSURE')))
    .where(eq(loans.goldLotId, lotId))
    .orderBy(desc(loanEvents.createdAt)).limit(1);
  return closed ? { id: closed.id, status: closed.status, closedByClosure: closed.reason === 'CLOSURE' } : null;
}

/**
 * 3b's release gate for the Stage 4 kernel (custodyReleaseGate — H registers it): a CLOSED loan's whole lot, or the
 * jewels of a COMPLETED part release not yet handed back, may leave to the customer (RETURN_TO_CUSTOMER); null
 * otherwise (pledged out → closing.pledgeReleaseNeeded item for the Banker; frozen → Stage 4 refuses first).
 *
 * `jewelIds` null asks "what may leave?": the whole lot when its loan was closed at the counter (not renewed, not sold),
 * else the oldest completed part release's jewels still to hand back. Given jewels must all be waiting from one part
 * release. Read-only; the kernel calls it with the lot locked.
 */
export async function servicingReleaseGate(
  tx: Tx, input: { lotId: string; purpose: HandoverPurpose; jewelIds: readonly string[] | null },
): Promise<ReleaseAuthorisation | null> {
  if (input.purpose !== 'RETURN_TO_CUSTOMER') return null;
  const [lot] = await tx.select({ status: goldLots.status, ownerKind: goldLots.ownerKind }).from(goldLots).where(eq(goldLots.id, input.lotId));
  if (!lot || lot.ownerKind !== 'LOAN' || lot.status === 'RELEASED' || lot.status === 'PLEDGED_OUT' || lot.status === 'FOR_SALE') return null;
  const waiting = await jewelsWaitingForHandback(tx, input.lotId);
  if (input.jewelIds !== null) {
    const asked = [...new Set(input.jewelIds)];
    if (asked.length === 0) return null;
    const from = waiting.find((w) => asked.every((j) => w.jewelIds.includes(j)));
    return from ? { requestId: from.requestId, jewelIds: asked } : null;
  }
  // Final review C-3 / I-8: jewels a part release took out go first (the lot's reference is already the kept jewels'),
  // even when the loan has since been closed; then the whole lot of a loan closed at the counter.
  const first = waiting[0];
  if (first) return { requestId: first.requestId, jewelIds: first.jewelIds };
  const last = await lastLoanOfLot(tx, input.lotId);
  if (last && last.status === 'CLOSED' && last.closedByClosure) return { requestId: null, jewelIds: null };
  return null;
}

/**
 * Final review C-3 (registered with Stage 4 as its release recorder): the whole lot of a loan closed at the counter was
 * handed back within tolerance — CLOSURE_RELEASE lot change and the lot RELEASED, in the receipt's transaction (the lot
 * locked there). The gate has just authorised the whole lot, so the loan is the closed one of this lot.
 */
export async function recordServicingRelease(tx: Tx, actor: Actor, input: { lotId: string; handoverId: string; handoverRef: string }): Promise<void> {
  const last = await lastLoanOfLot(tx, input.lotId);
  if (!last || last.status !== 'CLOSED' || !last.closedByClosure) throw new ConflictError('This lot’s loan is not closed, so its gold cannot be released.');
  const [lot] = await tx.select({ status: goldLots.status }).from(goldLots).where(eq(goldLots.id, input.lotId));
  await tx.insert(goldLotChanges).values({
    lotId: input.lotId, kind: 'CLOSURE_RELEASE', statusBefore: lot!.status, statusAfter: 'RELEASED', loanFromId: last.id, recordedBy: actor.staffId,
    reason: `Handed back to the customer (hand-over ${input.handoverRef}); loan closed`,
  });
  await tx.update(goldLots).set({ status: 'RELEASED', version: sql`${goldLots.version} + 1` }).where(eq(goldLots.id, input.lotId));
}

// ---------------------------------------------------------------- the page

export type HandbackReadiness =
  | { kind: 'WHOLE_LOT' }
  | { kind: 'JEWELS'; requestId: string; requestRef: string; jewels: { id: string; lineNo: number; description: string; grossMg: number; netMg: number }[] }
  | { kind: 'WAITING'; reason: 'LOAN_OPEN' | 'FROZEN' | 'PLEDGED_OUT' | 'RELEASED' | 'HANDOVER_PENDING' | 'NOT_A_LOAN_LOT'; handoverRef?: string };

export interface HandbackView {
  loan: { id: string; subHead: string; customerName: string; customerCid: string; status: string };
  lot: { id: string; lotNo: string; status: string; frozen: boolean; location: string; referenceGrossMg: number; referenceNetMg: number } | null;
  readiness: HandbackReadiness;
  /** People who may witness (receive) it on their own phone: this branch, not the viewer. */
  witnesses: { id: string; name: string }[];
}

/** custody.handover.give: what /loans/[id]/hand-back shows. */
export async function handbackView(db: DbOrTx, actor: Actor, loanId: string): Promise<HandbackView> {
  assertCan(actor, 'custody.handover.give');
  const loan = await scopedServicingLoan(db, actor, loanId, 'custody.handover.give');
  const view = (lot: HandbackView['lot'], readiness: HandbackReadiness, witnesses: HandbackView['witnesses']): HandbackView => ({
    loan: { id: loan.id, subHead: loan.subHead, customerName: loan.customerName, customerCid: loan.customerCid, status: loan.status }, lot, readiness, witnesses,
  });
  if (!loan.goldLotId) return view(null, { kind: 'WAITING', reason: 'NOT_A_LOAN_LOT' }, []);
  const [lot] = await db.select({
    id: goldLots.id, lotNo: goldLots.lotNo, status: goldLots.status, frozen: goldLots.frozen, location: goldLots.location,
    referenceGrossMg: goldLots.referenceGrossMg, referenceNetMg: goldLots.referenceNetMg,
  }).from(goldLots).where(eq(goldLots.id, loan.goldLotId));
  if (!lot) return view(null, { kind: 'WAITING', reason: 'NOT_A_LOAN_LOT' }, []);
  const witnesses = await witnessesFor(db, actor, loan.branchId);
  return view(lot, await readinessOf(db, loan, lot), witnesses);
}

async function readinessOf(db: DbOrTx, loan: ServicingLoan, lot: { id: string; status: string; frozen: boolean }): Promise<HandbackReadiness> {
  if (lot.status === 'RELEASED') return { kind: 'WAITING', reason: 'RELEASED' };
  if (lot.frozen) return { kind: 'WAITING', reason: 'FROZEN' };
  if (lot.status === 'PLEDGED_OUT') return { kind: 'WAITING', reason: 'PLEDGED_OUT' };
  const [pending] = await db.select({ ref: custodyHandovers.ref }).from(custodyHandovers)
    .where(and(eq(custodyHandovers.lotId, lot.id), eq(custodyHandovers.status, 'PENDING_RECEIPT')));
  if (pending) return { kind: 'WAITING', reason: 'HANDOVER_PENDING', handoverRef: pending.ref };
  const auth = await db.transaction((tx) => servicingReleaseGate(tx, { lotId: lot.id, purpose: 'RETURN_TO_CUSTOMER', jewelIds: null }));
  if (!auth) return { kind: 'WAITING', reason: loan.status === 'CLOSED' ? 'NOT_A_LOAN_LOT' : 'LOAN_OPEN' };
  if (auth.jewelIds === null) return { kind: 'WHOLE_LOT' };
  const [r] = await db.select({ ref: requests.ref }).from(requests).where(eq(requests.id, auth.requestId!));
  const js = await db.select({ id: jewels.id, lineNo: jewels.lineNo, description: jewels.description, grossMg: jewels.grossMg, netMg: jewels.netMg })
    .from(jewels).where(inArray(jewels.id, auth.jewelIds)).orderBy(asc(jewels.lineNo));
  return { kind: 'JEWELS', requestId: auth.requestId!, requestRef: r?.ref ?? '', jewels: js };
}

async function witnessesFor(db: DbOrTx, actor: Actor, branchId: string): Promise<{ id: string; name: string }[]> {
  const rows = await db.selectDistinct({ id: staff.id, name: staff.name }).from(staff)
    .innerJoin(staffRoles, eq(staffRoles.staffId, staff.id))
    .where(and(eq(staff.branchId, branchId), eq(staff.active, true), inArray(staffRoles.role, [...WITNESS_ROLES]), sql`${staff.id} <> ${actor.staffId}`))
    .orderBy(asc(staff.name));
  return rows;
}

// ---------------------------------------------------------------- start

const startInput = z.object({
  loanId: z.uuid('Choose a loan'),
  /** The witness who receives it on their own phone (Stage 4 receiveHandover). */
  witnessStaffId: z.uuid('Choose who witnesses the hand-back'),
  /** Photos the giver takes in front of the customer (custody photos; the witness takes their own on receiving). */
  giverPhotoKeys: z.array(custodyPhotoKeyInput).max(8, 'At most 8 photos').default([]),
  geo: geoSchema.default({ status: 'NOT_REQUIRED' }),
  /** Stage 10 · D: why this is the customer's gold when the photo check was not sure (or AI was not available). */
  photoReason: z.string().trim().max(500).nullish(),
}).strict();

/**
 * custody.handover.give: starts the RETURN_TO_CUSTOMER hand-over of a closed loan's lot or a part release's jewels
 * `{ loanId, witnessStaffId, giverPhotoKeys, geo }`. Refuses first, in plain words: a frozen lot (hard block), a lot
 * pledged out (raises closing.pledgeReleaseNeeded for the Banker — the hand-back waits), an open loan with nothing
 * released, a hand-over already waiting. Then Stage 4's startHandover (I6-keyed there; it re-checks through the gate).
 */
export async function startHandback(db: DbOrTx, actor: Actor, input: unknown): Promise<{ handoverId: string; ref: string }> {
  assertCan(actor, 'custody.handover.give');
  const v = parseInput(startInput, input);
  if (v.witnessStaffId === actor.staffId) throw new ValidationError('The witness must be another person, on their own phone.', { witnessStaffId: 'Choose someone else' });
  const loan = await scopedServicingLoan(db, actor, v.loanId, 'custody.handover.give');
  if (!loan.goldLotId) throw new ValidationError(`Loan ${loan.subHead} has no gold to hand back.`);
  const [lot] = await db.select({ id: goldLots.id, lotNo: goldLots.lotNo, status: goldLots.status, frozen: goldLots.frozen })
    .from(goldLots).where(eq(goldLots.id, loan.goldLotId));
  if (!lot) throw new NotFoundError('This loan’s gold lot was not found.');
  const readiness = await readinessOf(db, loan, lot);
  if (readiness.kind === 'WAITING') {
    if (readiness.reason === 'PLEDGED_OUT') await db.transaction((tx) => raisePledgeReleaseNeeded(tx, loan, lot));
    throw waitingError(loan, lot.lotNo, readiness);
  }
  const witness = await witnessesFor(db, actor, loan.branchId);
  if (!witness.some((w) => w.id === v.witnessStaffId)) {
    throw new ValidationError('Choose a witness of this branch who can receive gold.', { witnessStaffId: 'Choose a witness of this branch' });
  }
  if (!handoverStarter) throw new Error('startHandback: Stage 4 startHandover is not registered (registerHandoverStarter)');
  const photo = await photoGate(db, lot.id, v.photoReason); // Stage 10 · D
  const r = await handoverStarter(db, actor, {
    lotId: lot.id, purpose: 'RETURN_TO_CUSTOMER', to: { kind: 'CUSTOMER', locationId: null, staffId: v.witnessStaffId, role: null },
    giverPhotoKeys: v.giverPhotoKeys, geo: v.geo, jewelIds: readiness.kind === 'JEWELS' ? readiness.jewels.map((j) => j.id) : null,
  });
  if (photo) await markPhotoCheckUsed(db, photo, r.handoverId);
  return { handoverId: r.handoverId, ref: r.ref };
}

function waitingError(loan: ServicingLoan, lotNo: string, w: Extract<HandbackReadiness, { kind: 'WAITING' }>): Error {
  switch (w.reason) {
    case 'FROZEN': return new ConflictError(`Lot ${lotNo} is frozen. Nothing can be handed back until an MD approves its unfreeze.`);
    case 'PLEDGED_OUT': return new ConflictError(`The gold of loan ${loan.subHead} is pledged out. The Banker has been asked to bring it back; hand it back after that.`);
    case 'RELEASED': return new ConflictError(`Lot ${lotNo} has already been handed back.`);
    case 'HANDOVER_PENDING': return new ConflictError(`Hand-over ${w.handoverRef ?? ''} of lot ${lotNo} is waiting to be received. Finish or cancel it first.`);
    case 'LOAN_OPEN': return new ValidationError(`Loan ${loan.subHead} is open and nothing has been released from it. Close the loan or complete a part release first.`);
    default: return new ValidationError(`Nothing of loan ${loan.subHead} is ready to hand back.`);
  }
}

/** For the loan page: may this person start a hand-back here (permission and branch)? */
export const canStartHandback = (actor: Actor, branchId: string): boolean => can(actor, 'custody.handover.give', { branchId });
