// Stage 5 · C — what the takeover page needs for collection → re-appraisal → conversion (one read).
import { actionItems, and, appraisals, eq, goldLots, goldPurchases, inArray, isNull, loans, ne, moneyAtRisk, requests, schemes, sql, staff, staffRoles, takeoverConversions, takeovers, type DbOrTx } from '@mmgc/db';
import { NotFoundError, assertCan, type Actor } from '@mmgc/platform';
import { backOutDue } from './back-out';

export interface CollectionState {
  status: string; branchId: string;
  collection: { runnerStaffId: string; runnerName: string | null } | null;
  lot: { id: string; lotNo: string; frozen: boolean; referenceGrossMg: number } | null;
  reappraisal: { id: string; status: string; schemes: { schemeId: string; schemeVersion: number; name: string; eligible: boolean; eligiblePaise: bigint }[]; jewelIds: string[] } | null;
  pendingConversion: { id: string; preparedBy: string; amount: string } | null;
  loan: { id: string; subHead: string } | null;
  /** The gold sold to MMGC: its purchase (live or completed), if any. */
  sale: { id: string; ref: string; status: string } | null;
  runners: { id: string; name: string }[];
  backOut: { totalPaise: bigint; paidPaise: bigint; interestPaise: bigint; chargesPaise: bigint; days: number } | null;
  moneyAtRiskOpen: boolean;
  requests: { id: string; ref: string; type: string; kind: string | null; status: string; amountPaise: bigint; applied: boolean }[];
  appraisers: { id: string; name: string }[];
}

export async function staffWithRoles(db: DbOrTx, roles: string[]) {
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
  const reqRows = await db.select({ id: requests.id, ref: requests.ref, type: requests.type, status: requests.status, amount: requests.amountPaise, data: requests.data, withdrawnAt: requests.withdrawnAt })
    .from(requests).where(and(inArray(requests.type, ['TAKEOVER_EXCEPTION', 'TAKEOVER_LOSS']), sql`${requests.data}->>'takeoverId' = ${t.id}`));
  const [mr] = await db.select({ status: moneyAtRisk.status }).from(moneyAtRisk).where(eq(moneyAtRisk.takeoverId, t.id));
  const p = conv?.params as { preparedBy?: string; amount?: string } | undefined;
  return {
    status: t.status, branchId: t.branchId,
    collection: due?.assigneeStaffId ? { runnerStaffId: due.assigneeStaffId, runnerName: runnerName?.n ?? null } : null,
    lot: lot ? { id: lot.id, lotNo: lot.lotNo, frozen: lot.frozen, referenceGrossMg: lot.referenceGrossMg } : null,
    reappraisal: a ? { id: a.id, status: a.status, jewelIds: jewelRows.map((j) => j.id), schemes: elig.filter((x) => ownSchemes.has(x.schemeId)).map((s) => ({ ...s, eligiblePaise: BigInt(s.eligiblePaise) })) } : null,
    pendingConversion: conv && p?.preparedBy ? { id: conv.id, preparedBy: p.preparedBy, amount: p.amount ?? '' } : null,
    loan: done ?? null,
    sale: (await db.select({ id: goldPurchases.id, ref: goldPurchases.ref, status: goldPurchases.status }).from(goldPurchases)
      .where(and(eq(goldPurchases.takeoverId, t.id), ne(goldPurchases.status, 'CANCELLED'))).limit(1))[0] ?? null,
    backOut: t.status === 'BACKED_OUT' ? await backOutDue(db, t.id) : null,
    moneyAtRiskOpen: mr?.status === 'OPEN',
    requests: reqRows.filter((r) => !r.withdrawnAt).map((r) => {
      const kind = (r.data as { kind?: string }).kind ?? null;
      const applied = r.type === 'TAKEOVER_LOSS' ? mr?.status === 'IN_RECOVERY' : kind === 'COLLECTION_DIFFERENCE' ? t.collectionDifferenceRequestId === r.id : true;
      return { id: r.id, ref: r.ref, type: r.type, kind, status: r.status, amountPaise: r.amount ?? 0n, applied };
    }),
    runners: t.status === 'PAID' && !due ? await staffWithRoles(db, ['FIELD_RUNNER']) : [],
    appraisers: t.status === 'COLLECTED' && !a ? await staffWithRoles(db, ['APPRAISER']) : [],
  };
}
