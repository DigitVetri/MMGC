// Stage 5 · C — what the takeover page needs for collection → re-appraisal → conversion (one read).
import { actionItems, and, appraisals, documents, ledgerAccounts, eq, goldLots, goldPurchases, inArray, isNull, loans, ne, moneyAtRisk, requests, schemes, sql, staff, staffRoles, takeoverConversions, takeovers, type DbOrTx } from '@mmgc/db';
import { NotFoundError, assertCan, type Actor } from '@mmgc/platform';
import { backOutDue, repaymentPosting } from './back-out';

export interface CollectionState {
  status: string; branchId: string;
  collection: { runnerStaffId: string; runnerName: string | null } | null;
  lot: { id: string; lotNo: string; frozen: boolean; referenceGrossMg: number } | null;
  reappraisal: {
    id: string; status: string; schemes: { schemeId: string; schemeVersion: number; name: string; eligible: boolean; eligiblePaise: bigint }[];
    /** The jewels not yet converted (all of them before any part conversion). */
    jewelIds: string[];
    jewels: { id: string; description: string; netMg: number; converted: boolean }[];
  } | null;
  /** What is left of the amount paid to the lenders (the takeover receivable). */
  leftPaise: bigint;
  /** Loans booked from this takeover (one, or one per part conversion). */
  loans: { id: string; subHead: string }[];
  pendingConversion: { id: string; preparedBy: string; amount: string } | null;
  loan: { id: string; subHead: string } | null;
  /** The gold sold to MMGC: its purchase (live or completed), if any. */
  sale: { id: string; ref: string; status: string } | null;
  runners: { id: string; name: string }[];
  backOut: { totalPaise: bigint; paidPaise: bigint; interestPaise: bigint; chargesPaise: bigint; days: number } | null;
  /** A backed-out customer's repayment is recorded (the gold, if collected, still to go back). */
  backOutRepaid: boolean;
  /** Who may receive the gold's hand-back (not the viewer). */
  witnesses: { id: string; name: string }[];
  /** For a backed-out customer's repayment by bank transfer: MMGC's bank accounts and the customer's payment proofs. */
  repayBanks: { id: string; name: string }[];
  repayProofs: { id: string; name: string }[];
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
  const jewelRows = a ? await db.query.jewels.findMany({ where: (j, { eq: e }) => e(j.appraisalId, a.id), columns: { id: true, description: true, netMg: true, goldLotId: true, lineNo: true }, orderBy: (j, { asc }) => asc(j.lineNo) }) : [];
  const elig = (a?.eligibility as { schemes?: { schemeId: string; schemeVersion: number; name: string; eligible: boolean; eligiblePaise: string }[] } | null)?.schemes ?? [];
  const booked = await db.select({ id: loans.id, subHead: loans.subHead }).from(takeoverConversions).innerJoin(loans, eq(loans.id, takeoverConversions.loanId))
    .where(eq(takeoverConversions.takeoverId, t.id));
  // The last conversion is done when no jewel is left to convert.
  const done = jewelRows.length > 0 && jewelRows.every((j) => j.goldLotId) ? booked.at(-1) : undefined;
  const ownSchemes = new Set((await db.select({ id: schemes.id }).from(schemes).where(eq(schemes.concernId, t.concernId))).map((x) => x.id));
  const reqRows = await db.select({ id: requests.id, ref: requests.ref, type: requests.type, status: requests.status, amount: requests.amountPaise, data: requests.data, withdrawnAt: requests.withdrawnAt })
    .from(requests).where(and(inArray(requests.type, ['TAKEOVER_EXCEPTION', 'TAKEOVER_LOSS']), sql`${requests.data}->>'takeoverId' = ${t.id}`));
  const [mr] = await db.select({ status: moneyAtRisk.status }).from(moneyAtRisk).where(eq(moneyAtRisk.takeoverId, t.id));
  const p = conv?.params as { preparedBy?: string; amount?: string } | undefined;
  return {
    status: t.status, branchId: t.branchId,
    collection: due?.assigneeStaffId ? { runnerStaffId: due.assigneeStaffId, runnerName: runnerName?.n ?? null } : null,
    lot: lot ? { id: lot.id, lotNo: lot.lotNo, frozen: lot.frozen, referenceGrossMg: lot.referenceGrossMg } : null,
    reappraisal: a ? { id: a.id, status: a.status, jewelIds: jewelRows.filter((j) => !j.goldLotId).map((j) => j.id), jewels: jewelRows.map((j) => ({ id: j.id, description: j.description, netMg: j.netMg, converted: j.goldLotId !== null })), schemes: elig.filter((x) => ownSchemes.has(x.schemeId)).map((s) => ({ ...s, eligiblePaise: BigInt(s.eligiblePaise) })) } : null,
    pendingConversion: conv && p?.preparedBy ? { id: conv.id, preparedBy: p.preparedBy, amount: p.amount ?? '' } : null,
    loan: done ?? null,
    loans: booked,
    leftPaise: BigInt(((await db.execute(sql`SELECT takeover_receivable_paise(${t.id}) AS b`)).rows[0] as { b: string }).b),
    sale: (await db.select({ id: goldPurchases.id, ref: goldPurchases.ref, status: goldPurchases.status }).from(goldPurchases)
      .where(and(eq(goldPurchases.takeoverId, t.id), ne(goldPurchases.status, 'CANCELLED'))).limit(1))[0] ?? null,
    backOut: t.status === 'BACKED_OUT' ? await backOutDue(db, t.id) : null,
    backOutRepaid: t.status === 'BACKED_OUT' && (await repaymentPosting(db, t.id)) !== null,
    witnesses: t.status === 'BACKED_OUT' && lot && lot.status !== 'RELEASED' ? (await staffWithRoles(db, ['OH', 'LOCKER', 'APPRAISER'])).filter((x) => x.id !== actor.staffId) : [],
    ...(await repayOptions(db, t.status === 'BACKED_OUT', t.customerId)),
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

async function repayOptions(db: DbOrTx, backedOut: boolean, customerId: string): Promise<{ repayBanks: { id: string; name: string }[]; repayProofs: { id: string; name: string }[] }> {
  if (!backedOut) return { repayBanks: [], repayProofs: [] };
  const repayBanks = await db.select({ id: ledgerAccounts.id, name: ledgerAccounts.name }).from(ledgerAccounts)
    .where(and(eq(ledgerAccounts.kind, 'BANK'), eq(ledgerAccounts.active, true), eq(ledgerAccounts.unavailable, false)));
  const docs = await db.select({ id: documents.id, at: documents.uploadedAt }).from(documents)
    .where(and(eq(documents.customerId, customerId), eq(documents.type, 'PAYMENT_PROOF'))).orderBy(documents.uploadedAt);
  return { repayBanks, repayProofs: docs.map((d) => ({ id: d.id, name: `PAYMENT_PROOF · ${d.at.toISOString().slice(0, 10)}` })) };
}
