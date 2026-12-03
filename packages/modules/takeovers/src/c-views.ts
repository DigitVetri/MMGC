// Stage 5 · C — what the takeover page needs for collection → re-appraisal → conversion (one read).
import { actionItems, and, appraisals, eq, goldLots, inArray, isNull, loans, schemes, staff, staffRoles, takeoverConversions, takeovers, type DbOrTx } from '@mmgc/db';
import { NotFoundError, assertCan, type Actor } from '@mmgc/platform';

export interface CollectionState {
  status: string; branchId: string;
  collection: { runnerStaffId: string; runnerName: string | null } | null;
  lot: { id: string; lotNo: string; frozen: boolean; referenceGrossMg: number } | null;
  reappraisal: { id: string; status: string; schemes: { schemeId: string; schemeVersion: number; name: string; eligible: boolean; eligiblePaise: bigint }[]; jewelIds: string[] } | null;
  pendingConversion: { id: string; preparedBy: string; amount: string } | null;
  loan: { id: string; subHead: string } | null;
  runners: { id: string; name: string }[];
  appraisers: { id: string; name: string }[];
}

async function staffWithRoles(db: DbOrTx, roles: string[]) {
  const rows = await db.selectDistinct({ id: staff.id, name: staff.name }).from(staff).innerJoin(staffRoles, eq(staffRoles.staffId, staff.id))
    .where(and(eq(staff.active, true), inArray(staffRoles.role, roles as never[])));
  return rows.sort((a, b) => a.name.localeCompare(b.name));
}

export async function collectionState(db: DbOrTx, actor: Actor, takeoverId: string): Promise<CollectionState> {
  const [t] = await db.select().from(takeovers).where(eq(takeovers.id, takeoverId));
  if (!t) throw new NotFoundError('This takeover was not found.');
  assertCan(actor, 'takeover.view', { branchId: t.branchId });
  const items = await db.select().from(actionItems).where(and(eq(actionItems.entityType, 'takeover'), eq(actionItems.entityId, t.id), isNull(actionItems.doneAt),
    inArray(actionItems.kind, ['takeover.collectionDue', 'takeover.conversionToConfirm'])));
  const due = items.find((i) => i.kind === 'takeover.collectionDue');
  const conv = items.find((i) => i.kind === 'takeover.conversionToConfirm');
  const [runnerName] = due?.assigneeStaffId ? await db.select({ n: staff.name }).from(staff).where(eq(staff.id, due.assigneeStaffId)) : [];
  const [lot] = t.goldLotId ? await db.select().from(goldLots).where(eq(goldLots.id, t.goldLotId)) : [];
  const [a] = t.reappraisalId ? await db.select().from(appraisals).where(eq(appraisals.id, t.reappraisalId)) : [];
  const jewelRows = a ? await db.query.jewels.findMany({ where: (j, { eq: e }) => e(j.appraisalId, a.id), columns: { id: true } }) : [];
  const elig = (a?.eligibility as { schemes?: { schemeId: string; schemeVersion: number; name: string; eligible: boolean; eligiblePaise: string }[] } | null)?.schemes ?? [];
  const [done] = await db.select({ id: loans.id, subHead: loans.subHead }).from(takeoverConversions).innerJoin(loans, eq(loans.id, takeoverConversions.loanId))
    .where(eq(takeoverConversions.takeoverId, t.id));
  const ownSchemes = new Set((await db.select({ id: schemes.id }).from(schemes).where(eq(schemes.concernId, t.concernId))).map((x) => x.id));
  const p = conv?.params as { preparedBy?: string; amount?: string } | undefined;
  return {
    status: t.status, branchId: t.branchId,
    collection: due?.assigneeStaffId ? { runnerStaffId: due.assigneeStaffId, runnerName: runnerName?.n ?? null } : null,
    lot: lot ? { id: lot.id, lotNo: lot.lotNo, frozen: lot.frozen, referenceGrossMg: lot.referenceGrossMg } : null,
    reappraisal: a ? { id: a.id, status: a.status, jewelIds: jewelRows.map((j) => j.id), schemes: elig.filter((x) => ownSchemes.has(x.schemeId)).map((s) => ({ ...s, eligiblePaise: BigInt(s.eligiblePaise) })) } : null,
    pendingConversion: conv && p?.preparedBy ? { id: conv.id, preparedBy: p.preparedBy, amount: p.amount ?? '' } : null,
    loan: done ?? null,
    runners: t.status === 'PAID' && !due ? await staffWithRoles(db, ['FIELD_RUNNER']) : [],
    appraisers: t.status === 'COLLECTED' && !a ? await staffWithRoles(db, ['APPRAISER']) : [],
  };
}
