// Stage 5 · D — funded takeover (PDF §7.3): a new lender repays MMGC and receives the gold. Every service refuses while
// takeoverFunding.enabled is off or unset (S5-Q3: the lawyer must confirm funding is allowed).
import { eq, inArray, lenders, moneyAtRisk, sql, takeoverFundingRepayments, takeoverFundings, takeovers, type DbOrTx, type Tx } from '@mmgc/db';
import {
  daysBetween, decideLateFundingInputSchema, fundingChargeSplit, startFundingInputSchema, takeoverSettingsSnapshotSchema, todayIST,
} from '@mmgc/domain';
import {
  ConflictError, NotFoundError, ValidationError, assertCan, can, completeActionItemsByDedupeKey, createActionItem, getSetting, parseInput, recordAudit, type Actor,
} from '@mmgc/platform';
import { z } from 'zod';
import { requireTakeoverSetting } from './settings';
import type { FundingRow } from './types';

export async function assertFundingEnabled(db: DbOrTx): Promise<void> {
  const on = await getSetting(db, 'takeoverFunding.enabled').catch(() => null);
  if (on !== true) throw new ValidationError('Takeover funding is switched off. An MD switches it on in Settings once the lawyer confirms it is allowed.');
}

export async function lockFunding(tx: Tx, fundingId: string) {
  const [f] = await tx.select().from(takeoverFundings).where(eq(takeoverFundings.id, fundingId));
  if (!f) throw new NotFoundError('This funding was not found.');
  const [t] = await tx.select().from(takeovers).where(eq(takeovers.id, f.takeoverId)).for('update');
  const [locked] = await tx.select().from(takeoverFundings).where(eq(takeoverFundings.id, fundingId)).for('update');
  return { f: locked!, t: t! };
}

/** takeoverFunding.manage — new lender (is_new_lender, ACTIVE), charge snapshot (fundingChargeSplit), expected amount / date. */
export async function startFunding(db: DbOrTx, actor: Actor, input: unknown): Promise<{ fundingId: string }> {
  const i = parseInput(startFundingInputSchema, input);
  await assertFundingEnabled(db);
  return db.transaction(async (tx) => {
    const [t] = await tx.select().from(takeovers).where(eq(takeovers.id, i.takeoverId)).for('update');
    if (!t) throw new NotFoundError('This takeover was not found.');
    assertCan(actor, 'takeoverFunding.manage', { branchId: t.branchId });
    if (!['PAYING', 'PAID', 'COLLECTED', 'REAPPRAISED'].includes(t.status)) throw new ConflictError('Funding is arranged after a lender is paid and before the gold is converted.');
    const [m] = await tx.select().from(moneyAtRisk).where(eq(moneyAtRisk.takeoverId, t.id));
    if (!m || m.status !== 'OPEN') throw new ValidationError('No money is at risk on this takeover.');
    const [nl] = await tx.select().from(lenders).where(eq(lenders.id, i.newLenderId));
    if (!nl || !nl.isNewLender || nl.status !== 'ACTIVE') throw new ValidationError('Choose a checked lender marked as a new lender (one that funds takeovers).');
    if (i.expectedOn < todayIST()) throw new ValidationError('The expected repayment date cannot be in the past.', { expectedOn: 'Today or later' });
    const snap = t.settingsSnapshot ? takeoverSettingsSnapshotSchema.parse(t.settingsSnapshot).funding : null;
    const charge = snap?.charge ?? await requireTakeoverSetting(tx, 'takeoverFunding.charge');
    const payer = snap?.chargePayer ?? await requireTakeoverSetting(tx, 'takeoverFunding.chargePayer');
    const days = Math.max(0, daysBetween(todayIST(m.openedAt), i.expectedOn));
    const split = fundingChargeSplit(m.amountPaise, days, charge, payer);
    // Review fix: billing the funding charge (who pays, fee income, GST) is not built — the GST treatment waits for the CA
    // (S8-Q5). A charge is refused rather than silently dropped.
    if (split.chargePaise > 0n || split.gstPaise > 0n) {
      throw new ValidationError('A funding charge is not built yet (its GST treatment waits for the CA). An MD can set the funding charge to none in Settings.');
    }
    const [f] = await tx.insert(takeoverFundings).values({
      takeoverId: t.id, newLenderId: nl.id, expectedPaise: BigInt(i.expectedPaise), expectedOn: i.expectedOn, createdBy: actor.staffId,
      chargeSnapshot: { chargePaise: split.chargePaise.toString(), gstPaise: split.gstPaise.toString(), customerPaise: split.customerPaise.toString(),
        newLenderPaise: split.newLenderPaise.toString(), charge, payer, days },
    }).returning({ id: takeoverFundings.id });
    await createActionItem(tx, {
      kind: 'takeover.fundingRepaymentDue', assigneeRole: 'ACCOUNTS', branchId: t.branchId, entityType: 'takeover', entityId: t.id, href: `/takeovers/${t.id}`,
      params: { ref: t.ref, lender: nl.name }, dedupeKey: `takeover.fundingRepaymentDue:${t.id}`,
    });
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'takeover.funding_started', entityType: 'takeover', entityId: t.id,
      after: { fundingId: f!.id, newLenderId: nl.id, expectedPaise: i.expectedPaise, expectedOn: i.expectedOn, ...split }, ip: actor.ip,
    });
    return { fundingId: f!.id };
  });
}

/** takeoverFunding.manage — per takeoverFunding.commitment (the new lender's signed commitment, a document of the customer). */
export async function recordCommitment(db: DbOrTx, actor: Actor, input: unknown): Promise<{ fundingId: string }> {
  const i = parseInput(z.object({ fundingId: z.uuid(), documentId: z.uuid() }), input);
  await assertFundingEnabled(db);
  return db.transaction(async (tx) => {
    const { f, t } = await lockFunding(tx, i.fundingId);
    assertCan(actor, 'takeoverFunding.manage', { branchId: t.branchId });
    if (f.commitmentDocumentId) throw new ConflictError('The commitment is already filed.');
    const ok = await tx.execute(sql`SELECT 1 FROM documents WHERE id = ${i.documentId} AND customer_id = ${t.customerId}`);
    if (ok.rows.length === 0) throw new ValidationError('That document is not filed for this customer.');
    await tx.update(takeoverFundings).set({ commitmentDocumentId: i.documentId, version: f.version + 1 }).where(eq(takeoverFundings.id, f.id));
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'takeover.funding_commitment', entityType: 'takeover', entityId: t.id, after: { fundingId: f.id, documentId: i.documentId }, ip: actor.ip });
    return { fundingId: f.id };
  });
}

/** Commitment needed before the repayment / hand-over (takeoverFunding.commitment.required). */
export async function commitmentNeeded(db: DbOrTx, expectedPaise: bigint): Promise<boolean> {
  const c = await requireTakeoverSetting(db, 'takeoverFunding.commitment');
  return c.required.kind === 'ALWAYS' || expectedPaise > BigInt(c.required.paise);
}

/** takeoverFunding.manage (an MD where takeoverFunding.lateHandling says MD_DECIDES). */
export async function decideLateFunding(db: DbOrTx, actor: Actor, input: unknown): Promise<{ fundingId: string; status: string }> {
  const i = parseInput(decideLateFundingInputSchema, input);
  await assertFundingEnabled(db);
  return db.transaction(async (tx) => {
    const { f, t } = await lockFunding(tx, i.fundingId);
    assertCan(actor, 'takeoverFunding.manage', { branchId: t.branchId });
    const rule = await requireTakeoverSetting(tx, 'takeoverFunding.lateHandling');
    if (rule.action.kind === 'MD_DECIDES' && !actor.roles.includes('MD')) throw new ValidationError('Settings say an MD decides a late funding.');
    if (f.status !== 'LATE') throw new ConflictError('Only a late funding is decided here.');
    const status = i.action === 'CONVERT_TO_GOLD_LOAN' ? 'CONVERTED_TO_LOAN' : i.action === 'RECOVERY' ? 'IN_RECOVERY' : 'LATE';
    if (status !== f.status) await tx.update(takeoverFundings).set({ status, version: f.version + 1 }).where(eq(takeoverFundings.id, f.id));
    if (i.action === 'CONVERT_TO_GOLD_LOAN') {
      await createActionItem(tx, {
        kind: 'takeover.conversionDue', assigneeRole: 'OH', branchId: t.branchId, entityType: 'takeover', entityId: t.id, href: `/takeovers/${t.id}`,
        params: { ref: t.ref }, dedupeKey: `takeover.conversionDue:${t.id}`,
      });
    }
    if (i.action === 'RECOVERY') {
      await createActionItem(tx, {
        kind: 'takeover.recoveryHandOff', assigneeRole: 'MD', entityType: 'takeover', entityId: t.id, href: `/takeovers/${t.id}`,
        params: { ref: t.ref }, dedupeKey: `takeover.recoveryHandOff:${t.id}`,
      });
    }
    if (i.action !== 'CUSTOMER_REPAYS') for (const k of [`takeover.fundingRepaymentDue:${t.id}`, `takeover.fundingRepaymentLate:${t.id}`]) await completeActionItemsByDedupeKey(tx, k, actor.staffId);
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'takeover.funding_late_decided', entityType: 'takeover', entityId: t.id, after: { fundingId: f.id, action: i.action, status }, reason: i.note, ip: actor.ip });
    return { fundingId: f.id, status };
  });
}

/** takeover.view — fundings with what was repaid, open ones first (branch-scoped). */
export async function listFundings(db: DbOrTx, actor: Actor, filter: { status?: string }): Promise<FundingRow[]> {
  assertCan(actor, 'takeover.view');
  const rows = await db.select({ f: takeoverFundings, ref: takeovers.ref, branchId: takeovers.branchId, lender: lenders.name }).from(takeoverFundings)
    .innerJoin(takeovers, eq(takeovers.id, takeoverFundings.takeoverId)).innerJoin(lenders, eq(lenders.id, takeoverFundings.newLenderId))
    .where(filter.status ? eq(takeoverFundings.status, filter.status as never) : undefined).orderBy(takeoverFundings.expectedOn).limit(500);
  const ids = rows.map((r) => r.f.id);
  const repaid = ids.length ? await db.select({ id: takeoverFundingRepayments.fundingId, s: sql<string>`sum(${takeoverFundingRepayments.amountPaise})` })
    .from(takeoverFundingRepayments).where(inArray(takeoverFundingRepayments.fundingId, ids)).groupBy(takeoverFundingRepayments.fundingId) : [];
  const sums = new Map(repaid.map((r) => [r.id, BigInt(r.s)]));
  return rows.filter((r) => can(actor, 'takeover.view', { branchId: r.branchId })).map((r) => ({
    id: r.f.id, takeoverId: r.f.takeoverId, takeoverRef: r.ref, newLenderName: r.lender, expectedPaise: r.f.expectedPaise, expectedOn: r.f.expectedOn,
    repaidPaise: sums.get(r.f.id) ?? 0n, status: r.f.status, lateLevel: r.f.lateLevel,
  }));
}

