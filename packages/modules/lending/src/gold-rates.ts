import { z } from 'zod';
import { alias, and, desc, eq, gte, isNull, lte, ne, or, goldRates, revaluationOutbox, staff, type DbOrTx } from '@mmgc/db';
import { addDays, divHalfUp, formatINR, isIsoDate, positivePaiseString, todayIST } from '@mmgc/domain';
import { dayLabel } from './appraisal';
import {
  ConflictError, NotFoundError, ValidationError, assertCan, assertDifferentPeople, can, createActionItem, getSetting, parseInput,
  recordAudit, type Actor,
} from '@mmgc/platform';

export interface GoldRateRow {
  id: string;
  rateDate: string;
  purity: number;
  ratePaisePerGram: bigint;
  status: 'PROPOSED' | 'APPROVED' | 'REJECTED';
  proposedBy: string | null;
  proposedByName: string | null;
  proposedAt: Date;
  decidedBy: string | null;
  decidedByName: string | null;
  decidedAt: Date | null;
  note: string | null;
}

/** A rate waiting for approval, with the approved rate it would replace (for the approver to compare). */
export interface PendingGoldRate extends GoldRateRow {
  previousRatePaise: bigint | null;
  /** Change from previousRatePaise in basis points, rounded half up; null when there is no current rate. */
  changeBps: number | null;
}

export interface CurrentGoldRate {
  id: string;
  purity: number;
  rateDate: string;
  ratePaisePerGram: bigint;
  decidedAt: Date;
}

const proposeSchema = z.object({
  rateDate: z.string().refine(isIsoDate, 'Pick a date'),
  purity: z.coerce.number().int(),
  ratePaisePerGram: positivePaiseString.transform((v) => BigInt(v)),
  note: z.string().trim().max(300).optional(),
});
const decideSchema = z.object({ decision: z.enum(['APPROVE', 'REJECT']), note: z.string().trim().max(300).optional() });

export async function currentGoldRates(db: DbOrTx, onDate: string): Promise<CurrentGoldRate[]> {
  const rows = await db
    .selectDistinctOn([goldRates.purity], {
      id: goldRates.id, purity: goldRates.purity, rateDate: goldRates.rateDate,
      ratePaisePerGram: goldRates.ratePaisePerGram, decidedAt: goldRates.decidedAt,
    })
    .from(goldRates)
    .where(and(eq(goldRates.status, 'APPROVED'), lte(goldRates.rateDate, onDate)))
    .orderBy(goldRates.purity, desc(goldRates.rateDate), desc(goldRates.decidedAt), desc(goldRates.proposedAt), desc(goldRates.id));
  return rows.map((r) => ({ ...r, decidedAt: r.decidedAt! }));
}

const proposer = alias(staff, 'proposer');
const decider = alias(staff, 'decider');

function selectRows(db: DbOrTx) {
  return db
    .select({
      id: goldRates.id, rateDate: goldRates.rateDate, purity: goldRates.purity, ratePaisePerGram: goldRates.ratePaisePerGram,
      status: goldRates.status, proposedBy: goldRates.proposedBy, proposedByName: proposer.name, proposedAt: goldRates.proposedAt,
      decidedBy: goldRates.decidedBy, decidedByName: decider.name, decidedAt: goldRates.decidedAt, note: goldRates.note,
    })
    .from(goldRates)
    .leftJoin(proposer, eq(proposer.id, goldRates.proposedBy))
    .leftJoin(decider, eq(decider.id, goldRates.decidedBy));
}

export async function listGoldRates(db: DbOrTx, f: { from: string; to: string }): Promise<GoldRateRow[]> {
  if (!isIsoDate(f.from) || !isIsoDate(f.to)) {
    throw new ValidationError('Pick valid dates.', { from: 'Pick a date', to: 'Pick a date' });
  }
  return selectRows(db)
    .where(and(gte(goldRates.rateDate, f.from), lte(goldRates.rateDate, f.to)))
    .orderBy(desc(goldRates.rateDate), goldRates.purity, desc(goldRates.proposedAt));
}

/** Change from `previous` to `next` in basis points, rounded half up; null when there is no previous rate. */
export function rateChangeBps(next: bigint, previous: bigint | null): number | null {
  return previous ? Number(divHalfUp((next - previous) * 10_000n, previous)) : null;
}

export async function pendingGoldRatesFor(db: DbOrTx, actor: Actor): Promise<PendingGoldRate[]> {
  if (!can(actor.roles, 'goldRate.approve')) return [];
  const rows = await selectRows(db)
    // System-proposed rates (proposedBy NULL) are approvable by any MD.
    .where(and(eq(goldRates.status, 'PROPOSED'), or(isNull(goldRates.proposedBy), ne(goldRates.proposedBy, actor.staffId))))
    .orderBy(goldRates.proposedAt);
  const byDate = new Map<string, CurrentGoldRate[]>();
  for (const d of new Set(rows.map((r) => r.rateDate))) byDate.set(d, await currentGoldRates(db, d));
  return rows.map((r) => {
    const previousRatePaise = byDate.get(r.rateDate)?.find((c) => c.purity === r.purity)?.ratePaisePerGram ?? null;
    return { ...r, previousRatePaise, changeBps: rateChangeBps(r.ratePaisePerGram, previousRatePaise) };
  });
}

/**
 * goldRate.propose: a new rate for a date and purity. Accounts / an OH propose and an MD (not the proposer) decides.
 * H (product owner 3 Dec): an MD changes money settings alone and it goes live at once — an MD's rate is APPROVED at
 * once (decided by that MD, audited as goldRate.approved with setByMdAlone) and every MD is told in My actions
 * (settings.goldRateSet). The DB allows a self-decision only for an MD (0029 gold_rates_two_person).
 */
export async function proposeGoldRate(
  db: DbOrTx,
  actor: Actor,
  input: unknown,
  now = new Date(),
): Promise<{ id: string; previousRatePaise: bigint | null; changeBps: number | null; status: 'PROPOSED' | 'APPROVED' }> {
  assertCan(actor, 'goldRate.propose');
  const data = parseInput(proposeSchema, input);
  const today = todayIST(now);
  if (data.rateDate > addDays(today, 1) || data.rateDate < addDays(today, -7)) {
    throw new ValidationError('The rate date must be within the last 7 days, today or tomorrow.', { rateDate: 'Pick a date near today' });
  }
  const purities = await getSetting(db, 'gold.purities');
  if (!purities.some((p) => p.ppt === data.purity)) {
    throw new ValidationError('Pick a purity from the list.', { purity: 'Pick a purity from the list' });
  }
  const prev = (await currentGoldRates(db, data.rateDate)).find((r) => r.purity === data.purity) ?? null;
  return db.transaction(async (tx) => {
    const byMd = can(actor, 'goldRate.approve');
    const [row] = await tx
      .insert(goldRates)
      .values({
        rateDate: data.rateDate, purity: data.purity, ratePaisePerGram: data.ratePaisePerGram, proposedBy: actor.staffId, proposedAt: now, note: data.note ?? null,
        ...(byMd ? { status: 'APPROVED' as const, decidedBy: actor.staffId, decidedAt: now } : {}),
      })
      .returning({ id: goldRates.id });
    const previousRatePaise = prev?.ratePaisePerGram ?? null;
    const changeBps = rateChangeBps(data.ratePaisePerGram, previousRatePaise);
    if (byMd) {
      // Stage 6: an MD's rate is approved at once — every live gold loan is revalued (the revaluation job reads this).
      await tx.insert(revaluationOutbox).values({ goldRateId: row!.id });
      await recordAudit(tx, {
        actorStaffId: actor.staffId, action: 'goldRate.approved', entityType: 'goldRate', entityId: row!.id,
        after: { ...data, status: 'APPROVED', setByMdAlone: true, previousRatePaise, changeBps }, reason: data.note ?? null, ip: actor.ip,
      });
      const label = purities.find((p) => p.ppt === data.purity)?.label ?? String(data.purity);
      await createActionItem(tx, {
        kind: 'settings.goldRateSet', assigneeRole: 'MD', branchId: null, entityType: 'goldRate', entityId: row!.id, href: '/admin/gold-rates',
        params: { purity: label, date: dayLabel(data.rateDate), rate: formatINR(BigInt(data.ratePaisePerGram)) }, dedupeKey: `settings.goldRateSet:${row!.id}`,
      });
    } else {
      await recordAudit(tx, { actorStaffId: actor.staffId, action: 'goldRate.proposed', entityType: 'goldRate', entityId: row!.id, after: data, ip: actor.ip });
    }
    return { id: row!.id, previousRatePaise, changeBps, status: byMd ? 'APPROVED' : 'PROPOSED' };
  });
}

export async function decideGoldRate(db: DbOrTx, actor: Actor, id: string, input: unknown, now = new Date()): Promise<void> {
  assertCan(actor, 'goldRate.approve');
  const data = parseInput(decideSchema, input);
  await db.transaction(async (tx) => {
    const [row] = await tx.select().from(goldRates).where(eq(goldRates.id, id)).for('update');
    if (!row) throw new NotFoundError('This gold rate was not found.');
    if (row.status !== 'PROPOSED') throw new ConflictError('This rate has already been decided.');
    assertDifferentPeople(row.proposedBy, actor.staffId, 'propose and approve the same gold rate');
    const status = data.decision === 'APPROVE' ? 'APPROVED' : 'REJECTED';
    await tx.update(goldRates).set({ status, decidedBy: actor.staffId, decidedAt: now }).where(eq(goldRates.id, id));
    // Stage 6 (PDF §9.1): every live gold loan is revalued the moment a rate is approved (the revaluation job reads this).
    if (status === 'APPROVED') await tx.insert(revaluationOutbox).values({ goldRateId: id });
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: status === 'APPROVED' ? 'goldRate.approved' : 'goldRate.rejected',
      entityType: 'goldRate', entityId: id, before: { status: row.status },
      after: { status, rateDate: row.rateDate, purity: row.purity, ratePaisePerGram: row.ratePaisePerGram.toString() }, reason: data.note ?? null, ip: actor.ip,
    });
  });
}
