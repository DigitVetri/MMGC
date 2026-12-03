// Stage 5 · A — lenders (spec §4.1; DV 5.031–5.035). A lender not in the list is added NEW_UNCHECKED by the person raising
// the takeover; an OH or MD other than the adder approves it (service + DB lenders_guard). A PRIVATE_MONEYLENDER needs an
// MD when takeover.lenderTypes says so. "Do not take over from" is a warning only. Lenders are shared by every branch.
import { and, asc, eq, ilike, or, sql, lenders, staff, type DbOrTx } from '@mmgc/db';
import {
  addLenderInputSchema, approveLenderInputSchema, setLenderWarningInputSchema, updateLenderInputSchema, type LenderKind,
} from '@mmgc/domain';
import {
  ConflictError, ForbiddenError, NotFoundError, StaleEditError, ValidationError, assertCan, assertDifferentPeople, can,
  completeActionItemsByDedupeKey, createActionItem, parseInput, recordAudit, type Actor,
} from '@mmgc/platform';
import { requireTakeoverSetting } from './settings';
import type { LenderRow } from './types';

export const LENDER_KIND_LABELS: Record<LenderKind, string> = {
  BANK: 'Bank', NBFC: 'NBFC', PAWN_BROKER: 'Pawn broker', PRIVATE_MONEYLENDER: 'Private moneylender', OTHER: 'Other',
};

const isUniqueViolation = (e: unknown) => (e as { code?: string } | null)?.code === '23505' || (e as { cause?: { code?: string } } | null)?.cause?.code === '23505';

const ROW = {
  id: lenders.id, kind: lenders.kind, name: lenders.name, branchName: lenders.branchName, town: lenders.town, status: lenders.status,
  isSource: lenders.isSource, isNewLender: lenders.isNewLender, doNotTakeOver: lenders.doNotTakeOver, doNotTakeOverReason: lenders.doNotTakeOverReason,
  usualReleaseHours: lenders.usualReleaseHours, addedBy: lenders.addedBy, approvedBy: lenders.approvedBy, version: lenders.version,
};

const label = (l: { name: string; branchName: string | null; town: string | null }) => [l.name, l.branchName, l.town].filter(Boolean).join(', ');

/** lenders.add — a lender not in the list is added NEW_UNCHECKED; kind must be allowed by takeover.lenderTypes. */
export async function addLender(db: DbOrTx, actor: Actor, input: unknown): Promise<{ lenderId: string }> {
  assertCan(actor, 'lenders.add');
  const inp = parseInput(addLenderInputSchema, input);
  const types = await requireTakeoverSetting(db, 'takeover.lenderTypes');
  if (!types.allowed.includes(inp.kind)) {
    throw new ValidationError(`Takeovers from a ${LENDER_KIND_LABELS[inp.kind].toLowerCase()} are not allowed in Settings.`);
  }
  try {
    return await db.transaction(async (tx) => {
      const [l] = await tx.insert(lenders).values({
        kind: inp.kind, name: inp.name, branchName: inp.branchName || null, town: inp.town || null, contactPhone: inp.contactPhone || null,
        isSource: inp.isSource, isNewLender: inp.isNewLender, usualReleaseHours: inp.usualReleaseHours, addedBy: actor.staffId,
      }).returning({ id: lenders.id });
      const needsMd = inp.kind === 'PRIVATE_MONEYLENDER' && types.privateMoneylenderNeedsMd;
      await createActionItem(tx, {
        kind: 'takeover.lenderToApprove', assigneeRole: needsMd ? 'MD' : 'OH', entityType: 'lender', entityId: l!.id,
        href: `/lenders/${l!.id}`, params: { lender: label(inp) }, dedupeKey: `takeover.lenderToApprove:${l!.id}`,
      });
      await recordAudit(tx, {
        actorStaffId: actor.staffId, action: 'lender.added', entityType: 'lender', entityId: l!.id,
        after: { kind: inp.kind, name: inp.name, branchName: inp.branchName, town: inp.town, isSource: inp.isSource, isNewLender: inp.isNewLender }, ip: actor.ip,
      });
      return { lenderId: l!.id };
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw new ConflictError('This lender (same kind, name, branch and town) is already in the list. Pick it instead.');
    throw e;
  }
}

async function lockLender(tx: DbOrTx, lenderId: string, version: number) {
  const [l] = await tx.select().from(lenders).where(eq(lenders.id, lenderId)).for('update');
  if (!l) throw new NotFoundError('This lender was not found.');
  if (l.version !== version) throw new StaleEditError();
  return l;
}

/** lenders.approve — an OH / MD other than the adder; item takeover.lenderToApprove closed. */
export async function approveLender(db: DbOrTx, actor: Actor, input: unknown): Promise<{ lenderId: string; version: number }> {
  assertCan(actor, 'lenders.approve');
  const inp = parseInput(approveLenderInputSchema, input);
  const types = await requireTakeoverSetting(db, 'takeover.lenderTypes');
  return db.transaction(async (tx) => {
    const l = await lockLender(tx, inp.lenderId, inp.version);
    if (l.status !== 'NEW_UNCHECKED') throw new ValidationError('This lender has already been checked.');
    assertDifferentPeople(l.addedBy, actor.staffId, 'add and approve the same lender');
    if (l.kind === 'PRIVATE_MONEYLENDER' && types.privateMoneylenderNeedsMd && !actor.roles.includes('MD')) {
      throw new ForbiddenError('A private moneylender is approved by an MD (Settings).');
    }
    const [u] = await tx.update(lenders).set({ status: 'ACTIVE', approvedBy: actor.staffId, approvedAt: new Date(), version: l.version + 1 })
      .where(eq(lenders.id, l.id)).returning({ version: lenders.version });
    await completeActionItemsByDedupeKey(tx, `takeover.lenderToApprove:${l.id}`, actor.staffId);
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'lender.approved', entityType: 'lender', entityId: l.id,
      before: { status: l.status }, after: { status: 'ACTIVE' }, ip: actor.ip,
    });
    return { lenderId: l.id, version: u!.version };
  });
}

/** lenders.manage — contact, usual release hours, roles, active / inactive (kind and name never change once approved). */
export async function updateLender(db: DbOrTx, actor: Actor, input: unknown): Promise<{ lenderId: string; version: number }> {
  assertCan(actor, 'lenders.manage');
  const inp = parseInput(updateLenderInputSchema, input);
  return db.transaction(async (tx) => {
    const l = await lockLender(tx, inp.lenderId, inp.version);
    const next = {
      contactPhone: inp.contactPhone === undefined ? l.contactPhone : inp.contactPhone || null,
      usualReleaseHours: inp.usualReleaseHours === undefined ? l.usualReleaseHours : inp.usualReleaseHours,
      isSource: inp.isSource ?? l.isSource,
      isNewLender: inp.isNewLender ?? l.isNewLender,
      status: inp.status ?? l.status,
    };
    if (!next.isSource && !next.isNewLender) throw new ValidationError('A lender is a lender customers come from, a new lender, or both.');
    if (next.status !== l.status && l.status === 'NEW_UNCHECKED' && next.status === 'ACTIVE') {
      throw new ValidationError('A new lender becomes active only when an OH or MD approves it.');
    }
    const [u] = await tx.update(lenders).set({ ...next, version: l.version + 1 }).where(eq(lenders.id, l.id)).returning({ version: lenders.version });
    if (next.status === 'INACTIVE' && l.status === 'NEW_UNCHECKED') await completeActionItemsByDedupeKey(tx, `takeover.lenderToApprove:${l.id}`, actor.staffId);
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'lender.updated', entityType: 'lender', entityId: l.id,
      before: { usualReleaseHours: l.usualReleaseHours, isSource: l.isSource, isNewLender: l.isNewLender, status: l.status, contactPhone: l.contactPhone },
      after: next, ip: actor.ip,
    });
    return { lenderId: l.id, version: u!.version };
  });
}

/** lenders.manage — "do not take over from" is a warning only (DV 5.035). */
export async function setLenderWarning(db: DbOrTx, actor: Actor, input: unknown): Promise<{ lenderId: string; version: number }> {
  assertCan(actor, 'lenders.manage');
  const inp = parseInput(setLenderWarningInputSchema, input);
  return db.transaction(async (tx) => {
    const l = await lockLender(tx, inp.lenderId, inp.version);
    const reason = inp.doNotTakeOver ? inp.reason : null;
    const [u] = await tx.update(lenders).set({ doNotTakeOver: inp.doNotTakeOver, doNotTakeOverReason: reason, version: l.version + 1 })
      .where(eq(lenders.id, l.id)).returning({ version: lenders.version });
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'lender.warning_set', entityType: 'lender', entityId: l.id,
      before: { doNotTakeOver: l.doNotTakeOver }, after: { doNotTakeOver: inp.doNotTakeOver }, reason, ip: actor.ip,
    });
    return { lenderId: l.id, version: u!.version };
  });
}

const LENDER_READERS = ['takeover.view', 'lenders.add', 'lenders.manage', 'lenderAccounts.record', 'lenderAccounts.verify'] as const;

/** takeover.view (or any lender permission) — POST search (no names in URLs). */
export async function listLenders(db: DbOrTx, actor: Actor, filter: { q?: string; status?: string; newLendersOnly?: boolean }): Promise<LenderRow[]> {
  if (!LENDER_READERS.some((p) => can(actor, p))) assertCan(actor, 'takeover.view');
  const q = (filter.q ?? '').trim().slice(0, 80);
  const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const status = ['NEW_UNCHECKED', 'ACTIVE', 'INACTIVE'].includes(filter.status ?? '') ? (filter.status as LenderRow['status']) : null;
  return db.select(ROW).from(lenders)
    .where(and(
      q ? or(ilike(lenders.name, like), ilike(lenders.branchName, like), ilike(lenders.town, like)) : undefined,
      status ? eq(lenders.status, status) : undefined,
      filter.newLendersOnly ? eq(lenders.isNewLender, true) : undefined,
    ))
    .orderBy(sql`CASE ${lenders.status} WHEN 'NEW_UNCHECKED' THEN 0 WHEN 'ACTIVE' THEN 1 ELSE 2 END`, asc(lenders.name), asc(lenders.town))
    .limit(200);
}

/** One lender with who added / approved it (names), for the lender page. */
export async function getLender(db: DbOrTx, actor: Actor, lenderId: string): Promise<LenderRow & { contactPhone: string | null; addedByName: string; approvedByName: string | null }> {
  if (!LENDER_READERS.some((p) => can(actor, p))) assertCan(actor, 'takeover.view');
  const [l] = await db.select({ ...ROW, contactPhone: lenders.contactPhone }).from(lenders).where(eq(lenders.id, lenderId));
  if (!l) throw new NotFoundError('This lender was not found.');
  const names = await db.select({ id: staff.id, name: staff.name }).from(staff)
    .where(or(eq(staff.id, l.addedBy), l.approvedBy ? eq(staff.id, l.approvedBy) : sql`false`));
  const nameOf = (id: string | null) => (id ? names.find((n) => n.id === id)?.name ?? null : null);
  return { ...l, addedByName: nameOf(l.addedBy) ?? '', approvedByName: nameOf(l.approvedBy) };
}
