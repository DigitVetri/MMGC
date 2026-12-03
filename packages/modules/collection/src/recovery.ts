// Stage 6 · E2 — recovery cases (PDF §10.1 step 8). Opened by the role recovery.opening names, for the loans its scope
// takes in (6.153 / 6.154), only once every recovery rule is set; the process is copied onto the case. Steps are recorded
// in that order, no sooner than its days allow (6.156 — the DB checks both); notices carry their delivery (6.157) and
// reference; the gold is valued by the valuers recovery.valuation needs (6.165) before the VALUATION step is recorded.
// The customer redeeming (the loan closing) closes the case. The sale and its money are E2b: a case waits at MD_APPROVAL.
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  and, asc, counters, custodyHandovers, customerEvents, customers, desc, eq, goldLotChanges, goldLots, inArray, ledgerAccounts, loans, marginCalls, recoverySales, recoveryCases, recoverySaleApprovals, recoverySteps, recoveryValuations, sql, staff, staffRoles,
  type DbOrTx,
} from '@mmgc/db';
import {
  NOTICE_DELIVERY_MODES, RECOVERY_LATER_STEPS, RECOVERY_LIVE, RECOVERY_NOTICE_KINDS, VALUER_KINDS, addDays, nextStepOf, recoveryNoticeDeliverySchema,
  RECOVERY_SALE_METHODS, formatINR, recoveryProcessSchema, recoveryValuationSchema, reservePricePaise, saleApprovalsNeeded, todayIST, valuersNeeded, type NoticeDeliveryMode, type RecoveryProcess,
  type RecoveryStatus, type RecoveryValuation,
} from '@mmgc/domain';
import { overdueItems, settleRecoverySaleInTx } from '@mmgc/lending';
import {
  ConflictError, ForbiddenError, NotFoundError, ValidationError, assertCan, branchScope, can, completeActionItemsByDedupeKey, createActionItem, getSetting,
  parseInput, recordAudit, toAuditJson, type Actor,
} from '@mmgc/platform';

const RULE_KEYS = ['recovery.process', 'recovery.opening', 'recovery.noticeDelivery', 'recovery.valuation'] as const;

/** The recovery rules, and the names of those still unset. */
export async function recoveryRules(db: DbOrTx) {
  const [process, opening, delivery, valuation] = [
    await getSetting(db, 'recovery.process'), await getSetting(db, 'recovery.opening'), await getSetting(db, 'recovery.noticeDelivery'), await getSetting(db, 'recovery.valuation'),
  ];
  const missing = RULE_KEYS.filter((_, i) => [process, opening, delivery, valuation][i] === null);
  return { process, opening, delivery, valuation, missing };
}

/** What a case keeps from the rules when it opens. */
const snapshotSchema = z.object({ process: recoveryProcessSchema, valuation: recoveryValuationSchema, delivery: recoveryNoticeDeliverySchema });
type Snapshot = z.infer<typeof snapshotSchema>;

async function nextRef(tx: DbOrTx): Promise<string> {
  await tx.insert(counters).values({ name: 'recovery.ref', nextValue: 1 }).onConflictDoNothing();
  const [r] = await tx.update(counters).set({ nextValue: sql`${counters.nextValue} + 1` }).where(eq(counters.name, 'recovery.ref'))
    .returning({ issued: sql<number>`${counters.nextValue} - 1` });
  return `REC${String(r!.issued).padStart(6, '0')}`;
}

async function raiseStepItem(tx: DbOrTx, c: { id: string; ref: string; branchId: string; loanNo: string }, process: RecoveryProcess, done: { doneOn: string }[]): Promise<void> {
  const next = nextStepOf(process, done, addDays);
  if (!next) return;
  await createActionItem(tx, {
    kind: 'collection.recoveryStep', assigneeRole: next.kind === 'MD_APPROVAL' ? 'MD' : 'OH', branchId: c.branchId, entityType: 'recovery_case', entityId: c.id, href: `/collection/recovery/${c.id}`,
    params: { ref: c.ref, loanNo: c.loanNo, step: next.kind, date: next.earliest ?? todayIST() }, dedupeKey: `collection.recoveryStep:${c.id}:${next.index}`,
  });
}

const closeStepItems = (tx: DbOrTx, caseId: string) =>
  tx.execute(sql`UPDATE action_items SET done_at = now() WHERE kind = 'collection.recoveryStep' AND entity_id = ${caseId} AND done_at IS NULL`);

const openSchema = z.object({
  loanId: z.uuid(),
  reason: z.string().trim().min(5, 'Give the reason (at least 5 characters)').max(1000),
  marginCallId: z.uuid().nullable().optional(),
}).strict();

/**
 * recovery.open: open a case (one per loan, per recovery.opening's scope). Refused until every rule is set; only the role
 * the rules name; gold loans only (6.189 — other loan types later). From a lapsed margin call, the case names it.
 */
export async function openRecoveryCase(db: DbOrTx, actor: Actor, input: unknown): Promise<{ cases: { id: string; ref: string; loanId: string }[] }> {
  assertCan(actor, 'recovery.open');
  const v = parseInput(openSchema, input);
  const rules = await recoveryRules(db);
  if (rules.missing.length > 0) throw new ValidationError(`An MD must set the recovery rules in Settings first: ${rules.missing.join(', ')}.`);
  if (!actor.roles.includes(rules.opening!.by)) throw new ForbiddenError(rules.opening!.by === 'MD' ? 'Only an MD opens a recovery case.' : 'Only the OH opens a recovery case.');
  const snapshot: Snapshot = { process: rules.process!, valuation: rules.valuation!, delivery: rules.delivery! };
  return db.transaction(async (tx) => {
    const [l] = await tx.select({ id: loans.id, type: loans.type, status: loans.status, customerId: loans.customerId, subHead: loans.subHead, branchId: customers.branchId })
      .from(loans).innerJoin(customers, eq(customers.id, loans.customerId)).where(eq(loans.id, v.loanId)).for('update');
    if (!l || !can(actor, 'recovery.open', { branchId: l.branchId })) throw new NotFoundError('This loan was not found.');
    if (l.type !== 'GOLD') throw new ValidationError('Recovery is set up for gold loans (the other loan types come later).');
    if (l.status === 'CLOSED') throw new ConflictError('This loan is closed.');
    if (v.marginCallId) {
      const [mc] = await tx.select({ loanId: marginCalls.loanId, status: marginCalls.status }).from(marginCalls).where(eq(marginCalls.id, v.marginCallId));
      if (!mc || mc.loanId !== l.id || mc.status !== 'LAPSED') throw new ValidationError('Only a margin call of this loan that missed its deadline opens a case.');
    }
    // 6.154: which of the customer's loans go in with it.
    let loanIds = [l.id];
    if (rules.opening!.scope !== 'THIS_LOAN') {
      const others = await tx.select({ id: loans.id }).from(loans)
        .where(and(eq(loans.customerId, l.customerId), eq(loans.type, 'GOLD'), sql`${loans.status} <> 'CLOSED'`, sql`${loans.id} <> ${l.id}`)).orderBy(asc(loans.subHead));
      for (const o of others) {
        if (rules.opening!.scope === 'ALL_LOANS' || ((await overdueItems(tx, o.id, todayIST()).catch(() => null))?.items.length ?? 0) > 0) loanIds.push(o.id);
      }
    }
    const live = await tx.select({ loanId: recoveryCases.loanId }).from(recoveryCases).where(and(inArray(recoveryCases.loanId, loanIds), inArray(recoveryCases.status, [...RECOVERY_LIVE])));
    if (live.some((x) => x.loanId === l.id)) throw new ConflictError('This loan already has a recovery case.');
    loanIds = loanIds.filter((id) => !live.some((x) => x.loanId === id));
    const out: { id: string; ref: string; loanId: string }[] = [];
    for (const loanId of loanIds) {
      const [ln] = await tx.select({ subHead: loans.subHead }).from(loans).where(eq(loans.id, loanId));
      const ref = await nextRef(tx);
      const fromCall = loanId === l.id && v.marginCallId ? v.marginCallId : null;
      const [c] = await tx.insert(recoveryCases).values({
        ref, loanId, customerId: l.customerId, branchId: l.branchId, source: fromCall ? 'MARGIN_CALL' : 'DIRECT', marginCallId: fromCall, process: snapshot,
        reason: loanId === l.id ? v.reason : `${v.reason} (with ${l.subHead}, recovery.opening ${rules.opening!.scope})`, openedBy: actor.staffId,
      }).returning({ id: recoveryCases.id });
      await raiseStepItem(tx, { id: c!.id, ref, branchId: l.branchId, loanNo: ln!.subHead }, snapshot.process, []);
      await recordAudit(tx, { actorStaffId: actor.staffId, action: 'recovery.opened', entityType: 'recovery_case', entityId: c!.id, after: { ref, loanId, source: fromCall ? 'MARGIN_CALL' : 'DIRECT', marginCallId: fromCall }, reason: v.reason, ip: actor.ip });
      out.push({ id: c!.id, ref, loanId });
    }
    return { cases: out };
  });
}

async function lockCase(tx: DbOrTx, actor: Actor, id: string) {
  if (!z.uuid().safeParse(id).success) throw new NotFoundError('This recovery case was not found.');
  const [c] = await tx.select().from(recoveryCases).where(eq(recoveryCases.id, id)).for('update');
  if (!c || !can(actor, 'recovery.view', { branchId: c.branchId })) throw new NotFoundError('This recovery case was not found.');
  return { ...c, snap: snapshotSchema.parse(c.process) };
}

const stepSchema = z.object({
  caseId: z.uuid(),
  kind: z.string(),
  doneOn: z.iso.date('Give the date'),
  delivery: z.enum(NOTICE_DELIVERY_MODES).nullable().optional(),
  reference: z.string().trim().max(120).nullable().optional(),
  note: z.string().trim().max(1000).nullable().optional(),
}).strict();

/** recovery.manage: record the case's next step (in order; not before its earliest date; not in the future). */
export async function recordRecoveryStep(db: DbOrTx, actor: Actor, input: unknown): Promise<{ seq: number; closed: boolean }> {
  assertCan(actor, 'recovery.manage');
  const v = parseInput(stepSchema, input);
  return db.transaction(async (tx) => {
    const c = await lockCase(tx, actor, v.caseId);
    if (!can(actor, 'recovery.manage', { branchId: c.branchId })) throw new ForbiddenError();
    if (c.status !== 'OPEN') throw new ConflictError('Steps are recorded only on an open case.');
    const done = await tx.select({ doneOn: recoverySteps.doneOn }).from(recoverySteps).where(eq(recoverySteps.caseId, c.id)).orderBy(asc(recoverySteps.seq));
    const next = nextStepOf(c.snap.process, done, addDays);
    if (!next) throw new ConflictError('Every step of this case is recorded.');
    if (next.kind !== v.kind) throw new ConflictError('The case has moved on: reload and record the step it shows.');
    if (next.kind === 'MD_APPROVAL') throw new ConflictError('The MDs record this step by approving the sale.');
    if ((RECOVERY_LATER_STEPS as readonly string[]).includes(next.kind)) throw new ConflictError('This step is recorded by recording the sale.');
    if (v.doneOn > todayIST()) throw new ValidationError('A step is recorded once it is done (not a future date).', { doneOn: 'Not a future date' });
    if (next.earliest && v.doneOn < next.earliest) throw new ValidationError(`Not before ${next.earliest} (the process's days after the step before).`, { doneOn: `Not before ${next.earliest}` });
    const notice = (RECOVERY_NOTICE_KINDS as readonly string[]).includes(next.kind);
    if (notice && (!v.delivery || !c.snap.delivery.includes(v.delivery))) {
      throw new ValidationError('Choose how the notice was delivered (one of the ways in Settings).', { delivery: 'Choose how it was delivered' });
    }
    if (next.kind === 'VALUATION') {
      const vals = await tx.select({ kind: recoveryValuations.valuerKind }).from(recoveryValuations).where(eq(recoveryValuations.caseId, c.id));
      const missing = valuersNeeded(c.snap.valuation).filter((k) => !vals.some((x) => x.kind === k));
      if (missing.length > 0) throw new ValidationError(`Record the valuation first (${missing.join(' and ').toLowerCase()}).`);
    }
    const seq = next.index + 1;
    await tx.insert(recoverySteps).values({
      caseId: c.id, seq, kind: next.kind, doneOn: v.doneOn, delivery: notice ? v.delivery! : null, reference: v.reference || null, note: v.note || null,
      recordedBy: actor.staffId,
    });
    await completeActionItemsByDedupeKey(tx, `collection.recoveryStep:${c.id}:${next.index}`, actor.staffId);
    const closed = next.kind === 'CLOSE';
    if (closed) {
      const [sold] = await tx.select({ id: recoverySales.id }).from(recoverySales).where(eq(recoverySales.caseId, c.id));
      await tx.update(recoveryCases).set({ status: sold ? 'SOLD' : 'CLOSED', closedAt: new Date(), closeNote: v.note || null }).where(eq(recoveryCases.id, c.id));
      await closeStepItems(tx, c.id);
    } else {
      const [ln] = await tx.select({ subHead: loans.subHead }).from(loans).where(eq(loans.id, c.loanId));
      await raiseStepItem(tx, { id: c.id, ref: c.ref, branchId: c.branchId, loanNo: ln!.subHead }, c.snap.process, [...done, { doneOn: v.doneOn }]);
    }
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'recovery.step', entityType: 'recovery_case', entityId: c.id, after: { seq, kind: next.kind, doneOn: v.doneOn, delivery: v.delivery ?? null, reference: v.reference ?? null }, ip: actor.ip });
    return { seq, closed };
  });
}

const valuationSchema = z.object({
  caseId: z.uuid(),
  valuerKind: z.enum(VALUER_KINDS),
  valuerStaffId: z.uuid().nullable().optional(),
  valuerName: z.string().trim().max(120).nullable().optional(),
  valuePaise: z.string().regex(/^[1-9]\d*$/, 'Enter the value'),
  valuedOn: z.iso.date('Give the date'),
  note: z.string().trim().max(1000).nullable().optional(),
}).strict();

/** recovery.manage: a valuation of the case's gold (6.165) — while the case waits at VALUATION; one per valuer kind. */
export async function recordRecoveryValuation(db: DbOrTx, actor: Actor, input: unknown): Promise<void> {
  assertCan(actor, 'recovery.manage');
  const v = parseInput(valuationSchema, input);
  await db.transaction(async (tx) => {
    const c = await lockCase(tx, actor, v.caseId);
    if (!can(actor, 'recovery.manage', { branchId: c.branchId })) throw new ForbiddenError();
    if (c.status !== 'OPEN') throw new ConflictError('The case is not open.');
    const done = await tx.select({ doneOn: recoverySteps.doneOn }).from(recoverySteps).where(eq(recoverySteps.caseId, c.id)).orderBy(asc(recoverySteps.seq));
    if (nextStepOf(c.snap.process, done, addDays)?.kind !== 'VALUATION') throw new ConflictError('The gold is valued when the case reaches its valuation step.');
    if (!valuersNeeded(c.snap.valuation).includes(v.valuerKind)) throw new ValidationError('The recovery rules do not ask for this kind of valuer.');
    if (v.valuedOn > todayIST()) throw new ValidationError('Not a future date.', { valuedOn: 'Not a future date' });
    const [dup] = await tx.select({ id: recoveryValuations.id }).from(recoveryValuations).where(and(eq(recoveryValuations.caseId, c.id), eq(recoveryValuations.valuerKind, v.valuerKind)));
    if (dup) throw new ConflictError('This valuation is already recorded.');
    let name = (v.valuerName ?? '').trim();
    let staffId: string | null = null;
    if (v.valuerKind === 'APPRAISER') {
      if (!v.valuerStaffId) throw new ValidationError('Choose the appraiser.', { valuerStaffId: 'Choose the appraiser' });
      const [a] = await tx.select({ id: staff.id, name: staff.name }).from(staff).innerJoin(staffRoles, eq(staffRoles.staffId, staff.id))
        .where(and(eq(staff.id, v.valuerStaffId), eq(staffRoles.role, 'APPRAISER'), eq(staff.active, true)));
      if (!a) throw new ValidationError('Choose an active appraiser.', { valuerStaffId: 'Choose an appraiser' });
      staffId = a.id;
      name = a.name;
    } else if (name.length < 3) throw new ValidationError('Name the independent valuer.', { valuerName: 'Name the valuer' });
    await tx.insert(recoveryValuations).values({
      caseId: c.id, valuerKind: v.valuerKind, valuerStaffId: staffId, valuerName: name, valuePaise: BigInt(v.valuePaise), valuedOn: v.valuedOn, note: v.note || null, recordedBy: actor.staffId,
    });
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'recovery.valued', entityType: 'recovery_case', entityId: c.id, after: { valuerKind: v.valuerKind, valuerName: name, valuePaise: v.valuePaise, valuedOn: v.valuedOn }, ip: actor.ip });
  });
}

const approveSchema = z.object({ caseId: z.uuid(), note: z.string().trim().max(1000).nullable().optional() }).strict();

/**
 * recovery.approveSale (MD): approve the sale of the case's gold (6.177). The MD_APPROVAL step is recorded once enough
 * different MDs have approved (recovery.saleApproval: one or both). Only when the case waits at that step, on or after
 * its earliest date, with the reserve price known (the valuations).
 */
export async function approveRecoverySale(db: DbOrTx, actor: Actor, input: unknown): Promise<{ approvals: number; needed: number; stepRecorded: boolean }> {
  assertCan(actor, 'recovery.approveSale');
  const v = parseInput(approveSchema, input);
  const rule = await getSetting(db, 'recovery.saleApproval');
  if (rule === null) throw new ValidationError('An MD must set whether one MD or both MDs approve a sale, in Settings, first.');
  const needed = saleApprovalsNeeded(rule);
  return db.transaction(async (tx) => {
    const c = await lockCase(tx, actor, v.caseId);
    if (!can(actor, 'recovery.approveSale', { branchId: c.branchId })) throw new ForbiddenError();
    if (c.status !== 'OPEN') throw new ConflictError('The case is not open.');
    const done = await tx.select({ doneOn: recoverySteps.doneOn }).from(recoverySteps).where(eq(recoverySteps.caseId, c.id)).orderBy(asc(recoverySteps.seq));
    const next = nextStepOf(c.snap.process, done, addDays);
    if (next?.kind !== 'MD_APPROVAL') throw new ConflictError('The sale is approved when the case reaches that step.');
    const today = todayIST();
    if (next.earliest && today < next.earliest) throw new ValidationError(`Not before ${next.earliest} (the process's days after the step before).`);
    const vals = await tx.select({ v: recoveryValuations.valuePaise }).from(recoveryValuations).where(eq(recoveryValuations.caseId, c.id));
    if (reservePricePaise(vals.map((x) => x.v), c.snap.valuation.reservePriceBps) === null) throw new ValidationError('The gold is valued before the sale is approved.');
    const [mine] = await tx.select({ id: recoverySaleApprovals.id }).from(recoverySaleApprovals)
      .where(and(eq(recoverySaleApprovals.caseId, c.id), eq(recoverySaleApprovals.mdStaffId, actor.staffId)));
    if (mine) throw new ConflictError(needed > 1 ? 'You have approved this sale; the other MD approves next.' : 'You have approved this sale.');
    await tx.insert(recoverySaleApprovals).values({ caseId: c.id, mdStaffId: actor.staffId, note: v.note || null });
    const approvals = (await tx.select({ id: recoverySaleApprovals.id }).from(recoverySaleApprovals).where(eq(recoverySaleApprovals.caseId, c.id))).length;
    const stepRecorded = approvals >= needed;
    if (stepRecorded) {
      await tx.insert(recoverySteps).values({ caseId: c.id, seq: next.index + 1, kind: 'MD_APPROVAL', doneOn: today, note: v.note || null, recordedBy: actor.staffId });
      await completeActionItemsByDedupeKey(tx, `collection.recoveryStep:${c.id}:${next.index}`, actor.staffId);
      const [ln] = await tx.select({ subHead: loans.subHead }).from(loans).where(eq(loans.id, c.loanId));
      await raiseStepItem(tx, { id: c.id, ref: c.ref, branchId: c.branchId, loanNo: ln!.subHead }, c.snap.process, [...done, { doneOn: today }]);
    }
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'recovery.saleApproved', entityType: 'recovery_case', entityId: c.id, after: { approvals, needed, stepRecorded }, reason: v.note ?? undefined, ip: actor.ip });
    return { approvals, needed, stepRecorded };
  });
}

const saleSchema = z.object({
  caseId: z.uuid(),
  method: z.enum(RECOVERY_SALE_METHODS, 'Choose how the gold was sold'),
  buyerName: z.string().trim().min(3, 'Name the buyer').max(120),
  buyerIdRef: z.string().trim().max(60).nullable().optional(),
  buyerPhone: z.string().trim().max(20).nullable().optional(),
  connectedBuyer: z.boolean(),
  bidders: z.number().int().min(1).max(500),
  pricePaise: z.string().regex(/^[1-9]\d*$/, 'Enter the price'),
  proceedsAccountId: z.uuid().nullable().optional(),
  reference: z.string().trim().max(120).nullable().optional(),
  note: z.string().trim().max(1000).nullable().optional(),
}).strict();

/**
 * recovery.sell: record the sale of the case's gold (6.167–6.184) — when the case waits at its SALE step (the MDs have
 * approved). The rules: a method the MD allowed; at least the bidders / quotes they set; a connected buyer never, or
 * only with both MDs' approval; the price at least the reserve. The money is settled at once (lending's
 * settleRecoverySaleInTx: the loan settled, a surplus held as credit, a shortfall left owing); the lot leaves the loan
 * (owner STOCK, FOR_SALE: kept by MMGC, or waiting for the hand-over to the buyer); the SALE step is recorded.
 */
export async function recordRecoverySale(db: DbOrTx, actor: Actor, input: unknown) {
  assertCan(actor, 'recovery.sell');
  const v = parseInput(saleSchema, input);
  const [rules, order, after] = [await getSetting(db, 'recovery.saleRules'), await getSetting(db, 'recovery.proceedsOrder'), await getSetting(db, 'recovery.afterSale')];
  if (!rules || !order || !after) throw new ValidationError('An MD must set the sale rules, the order the money is applied in and what follows the sale, in Settings → Recovery, first.');
  return db.transaction(async (tx) => {
    const c = await lockCase(tx, actor, v.caseId);
    if (!can(actor, 'recovery.sell', { branchId: c.branchId })) throw new ForbiddenError();
    if (c.status !== 'OPEN') throw new ConflictError('The case is not open.');
    const done = await tx.select({ doneOn: recoverySteps.doneOn }).from(recoverySteps).where(eq(recoverySteps.caseId, c.id)).orderBy(asc(recoverySteps.seq));
    const next = nextStepOf(c.snap.process, done, addDays);
    if (next?.kind !== 'SALE') throw new ConflictError('The gold is sold when the case reaches its sale step (after the MDs approve).');
    const today = todayIST();
    if (next.earliest && today < next.earliest) throw new ValidationError(`Not before ${next.earliest} (the process's days after the step before).`);
    if (!rules.methods.includes(v.method)) throw new ValidationError('The sale rules do not allow this way of selling.', { method: 'Not allowed in Settings' });
    const bidders = v.method === 'OWN_STOCK' ? 1 : v.bidders;
    if (v.method !== 'OWN_STOCK' && bidders < rules.minBidders) throw new ValidationError(`At least ${rules.minBidders} bidders or quotes are needed.`, { bidders: `At least ${rules.minBidders}` });
    if (v.connectedBuyer) {
      if (rules.connectedBuyers === 'NEVER') throw new ValidationError('Staff, their relatives or the appraiser may not buy recovered gold.', { connectedBuyer: 'Not allowed' });
      const approvals = await tx.select({ id: recoverySaleApprovals.id }).from(recoverySaleApprovals).where(eq(recoverySaleApprovals.caseId, c.id));
      if (approvals.length < 2) throw new ValidationError('A connected buyer needs both MDs\' approval of this sale.', { connectedBuyer: 'Both MDs must approve' });
    }
    const vals = await tx.select({ v: recoveryValuations.valuePaise }).from(recoveryValuations).where(eq(recoveryValuations.caseId, c.id));
    const reserve = reservePricePaise(vals.map((x) => x.v), c.snap.valuation.reservePriceBps);
    if (reserve === null) throw new ValidationError('The gold has no valuation.');
    const price = BigInt(v.pricePaise);
    if (price < reserve) throw new ValidationError(`The price is below the reserve price (${formatINR(reserve)}). An MD decides what happens next (6.173).`, { price: `At least ${formatINR(reserve)}` });
    const [ln] = await tx.select({ subHead: loans.subHead, lotId: loans.goldLotId }).from(loans).where(eq(loans.id, c.loanId));
    if (!ln?.lotId) throw new ConflictError('This loan has no gold lot.');
    const [lot] = await tx.select().from(goldLots).where(eq(goldLots.id, ln.lotId)).for('update');
    if (!lot || lot.ownerKind !== 'LOAN' || lot.status !== 'UNDER_LOAN') {
      throw new ConflictError(lot?.status === 'PLEDGED_OUT' ? 'The gold is pledged with a bank: the Banker brings it back before the sale (6.176).' : 'The gold of this loan is not held under the loan.');
    }
    if (lot.frozen) throw new ConflictError('The gold lot is frozen; it cannot be sold until it is unfrozen.');
    let proceedsCode: string;
    let proceedsAccountId: string | null = null;
    if (v.method === 'OWN_STOCK') proceedsCode = 'OWN_STOCK';
    else {
      if (!v.proceedsAccountId) throw new ValidationError('Choose the account the buyer paid into.', { proceedsAccountId: 'Choose the account' });
      const [acc] = await tx.select({ id: ledgerAccounts.id, code: ledgerAccounts.code, kind: ledgerAccounts.kind, active: ledgerAccounts.active }).from(ledgerAccounts).where(eq(ledgerAccounts.id, v.proceedsAccountId));
      if (!acc || !['BANK', 'CASH'].includes(acc.kind) || acc.active === false) throw new ValidationError('Choose a bank or cash account.', { proceedsAccountId: 'A bank or cash account' });
      proceedsCode = acc.code;
      proceedsAccountId = acc.id;
    }
    const saleId = randomUUID();
    const status = v.method === 'OWN_STOCK' ? 'IN_STOCK' as const : 'AWAITING_DELIVERY' as const;
    const money = await settleRecoverySaleInTx(tx, actor, {
      saleId, caseRef: c.ref, loanId: c.loanId, pricePaise: price, order, proceedsAccountCode: proceedsCode, businessDate: today,
      recordSale: async (f) => {
        await tx.insert(recoverySales).values({
          id: saleId, caseId: c.id, loanId: c.loanId, lotId: lot.id, method: v.method, buyerName: v.method === 'OWN_STOCK' ? 'MMGC (own stock)' : v.buyerName,
          buyerIdRef: v.buyerIdRef || null, buyerPhone: v.buyerPhone || null, connectedBuyer: v.connectedBuyer, bidders, pricePaise: price, reservePaise: reserve,
          soldOn: today, proceedsAccountId, reference: v.reference || null, interestPaise: f.split.interestPaise, penalPaise: f.split.penalPaise,
          principalPaise: f.split.principalPaise, surplusPaise: f.surplusPaise, shortfallPaise: f.shortfallPaise, ledgerTransactionId: f.ledgerTransactionId,
          status, note: v.note || null, recordedBy: actor.staffId,
        });
      },
    });
    await tx.insert(goldLotChanges).values({
      lotId: lot.id, kind: 'RECOVERY_SALE', ownerKindBefore: lot.ownerKind, ownerKindAfter: 'STOCK', statusBefore: lot.status, statusAfter: 'FOR_SALE',
      loanFromId: c.loanId, recordedBy: actor.staffId,
      reason: v.method === 'OWN_STOCK' ? `Recovery ${c.ref}: taken into MMGC's stock` : `Recovery ${c.ref}: sold to ${v.buyerName}, waiting for the hand-over`,
    });
    await tx.update(goldLots).set({ ownerKind: 'STOCK', status: 'FOR_SALE', version: sql`${goldLots.version} + 1` }).where(eq(goldLots.id, lot.id));
    await tx.insert(recoverySteps).values({ caseId: c.id, seq: next.index + 1, kind: 'SALE', doneOn: today, reference: v.reference || null, note: v.note || null, recordedBy: actor.staffId });
    await completeActionItemsByDedupeKey(tx, `collection.recoveryStep:${c.id}:${next.index}`, actor.staffId);
    await raiseStepItem(tx, { id: c.id, ref: c.ref, branchId: c.branchId, loanNo: ln.subHead }, c.snap.process, [...done, { doneOn: today }]);
    if (money.shortfallPaise > 0n) {
      await createActionItem(tx, {
        kind: 'collection.recoveryShortfall', assigneeRole: 'MD', branchId: c.branchId, entityType: 'recovery_case', entityId: c.id, href: `/collection/recovery/${c.id}`,
        params: { ref: c.ref, loanNo: ln.subHead, amount: formatINR(money.shortfallPaise), next: after.shortfall }, dedupeKey: `collection.recoveryShortfall:${c.id}`,
      });
    }
    await tx.insert(customerEvents).values({
      customerId: c.customerId, kind: 'GOLD_SOLD', actorStaffId: actor.staffId, entityType: 'recovery_sale', entityId: saleId,
      summary: toAuditJson({ ref: c.ref, method: v.method, pricePaise: price, surplusPaise: money.surplusPaise, shortfallPaise: money.shortfallPaise }) as Record<string, unknown>,
    });
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'recovery.sold', entityType: 'recovery_case', entityId: c.id,
      after: { saleId, method: v.method, buyerName: v.buyerName, connectedBuyer: v.connectedBuyer, bidders, pricePaise: price, reservePaise: reserve, ...money }, ip: actor.ip,
    });
    return { saleId, ...money };
  });
}

/** The watch (worker): a live case whose loan closed (the customer redeemed the gold) closes as REDEEMED. */
export async function runRecoveryWatch(db: DbOrTx, now = new Date()): Promise<{ redeemed: number }> {
  const rows = await db.select({ id: recoveryCases.id }).from(recoveryCases).innerJoin(loans, eq(loans.id, recoveryCases.loanId))
    .where(and(inArray(recoveryCases.status, [...RECOVERY_LIVE]), eq(loans.status, 'CLOSED')));
  for (const r of rows) {
    await db.transaction(async (tx) => {
      await tx.update(recoveryCases).set({ status: 'REDEEMED', closedAt: now, closeNote: 'The loan was closed (the customer paid and took the gold back).' }).where(eq(recoveryCases.id, r.id));
      await closeStepItems(tx, r.id);
      await recordAudit(tx, { actorStaffId: null, action: 'recovery.redeemed', entityType: 'recovery_case', entityId: r.id, after: { status: 'REDEEMED' } });
    });
  }
  return { redeemed: rows.length };
}

export interface RecoveryCaseRow {
  id: string; ref: string; status: RecoveryStatus; loanId: string; loanNo: string; customerName: string; customerCid: string; openedAt: Date;
  stepsDone: number; stepsTotal: number; nextKind: string | null; nextEarliest: string | null;
}

/** recovery.view: the cases (live first), branch-scoped, with the step each has reached. */
export async function listRecoveryCases(db: DbOrTx, actor: Actor, q: { live?: boolean } = {}): Promise<RecoveryCaseRow[]> {
  assertCan(actor, 'recovery.view');
  const scope = branchScope(actor, 'recovery.view');
  const rows = await db.select({ c: recoveryCases, loanNo: loans.subHead, customerName: customers.fullName, customerCid: customers.cid }).from(recoveryCases)
    .innerJoin(loans, eq(loans.id, recoveryCases.loanId)).innerJoin(customers, eq(customers.id, recoveryCases.customerId))
    .where(and(q.live ? inArray(recoveryCases.status, [...RECOVERY_LIVE]) : undefined, scope ? eq(recoveryCases.branchId, scope) : undefined))
    .orderBy(sql`${recoveryCases.status} IN ('OPEN', 'PAUSED') DESC`, desc(recoveryCases.openedAt)).limit(500);
  const ids = rows.map((r) => r.c.id);
  const steps = ids.length ? await db.select({ caseId: recoverySteps.caseId, doneOn: recoverySteps.doneOn, seq: recoverySteps.seq }).from(recoverySteps)
    .where(inArray(recoverySteps.caseId, ids)).orderBy(asc(recoverySteps.seq)) : [];
  return rows.map(({ c, ...r }) => {
    const snap = snapshotSchema.parse(c.process);
    const done = steps.filter((s) => s.caseId === c.id);
    const next = c.status === 'OPEN' ? nextStepOf(snap.process, done, addDays) : null;
    return {
      id: c.id, ref: c.ref, status: c.status, loanId: c.loanId, loanNo: r.loanNo, customerName: r.customerName, customerCid: r.customerCid, openedAt: c.openedAt,
      stepsDone: done.length, stepsTotal: snap.process.steps.length, nextKind: next?.kind ?? null, nextEarliest: next?.earliest ?? null,
    };
  });
}

/** One case: the process with what is done, the valuations, the reserve price, the next step. */
export async function recoveryCaseDetail(db: DbOrTx, actor: Actor, id: string) {
  assertCan(actor, 'recovery.view');
  if (!z.uuid().safeParse(id).success) return null;
  const [row] = await db.select({ c: recoveryCases, loanNo: loans.subHead, customerName: customers.fullName, customerCid: customers.cid, openedByName: staff.name })
    .from(recoveryCases).innerJoin(loans, eq(loans.id, recoveryCases.loanId)).innerJoin(customers, eq(customers.id, recoveryCases.customerId))
    .innerJoin(staff, eq(staff.id, recoveryCases.openedBy)).where(eq(recoveryCases.id, id));
  if (!row || !can(actor, 'recovery.view', { branchId: row.c.branchId })) return null;
  const snap = snapshotSchema.parse(row.c.process);
  const steps = await db.select({ s: recoverySteps, by: staff.name }).from(recoverySteps).innerJoin(staff, eq(staff.id, recoverySteps.recordedBy))
    .where(eq(recoverySteps.caseId, id)).orderBy(asc(recoverySteps.seq));
  const valuations = await db.select().from(recoveryValuations).where(eq(recoveryValuations.caseId, id)).orderBy(asc(recoveryValuations.recordedAt));
  const next = row.c.status === 'OPEN' ? nextStepOf(snap.process, steps.map((x) => x.s), addDays) : null;
  const saleApprovals = await db.select({ mdStaffId: recoverySaleApprovals.mdStaffId, approvedAt: recoverySaleApprovals.approvedAt, note: recoverySaleApprovals.note, name: staff.name })
    .from(recoverySaleApprovals).innerJoin(staff, eq(staff.id, recoverySaleApprovals.mdStaffId)).where(eq(recoverySaleApprovals.caseId, id)).orderBy(asc(recoverySaleApprovals.approvedAt));
  const saleRule = await getSetting(db, 'recovery.saleApproval');
  const [sale] = await db.select().from(recoverySales).where(eq(recoverySales.caseId, id));
  const saleRules = next?.kind === 'SALE' ? await getSetting(db, 'recovery.saleRules') : null;
  const afterSale = await getSetting(db, 'recovery.afterSale');
  const proceedsAccounts = next?.kind === 'SALE' ? await db.select({ id: ledgerAccounts.id, name: ledgerAccounts.name, kind: ledgerAccounts.kind }).from(ledgerAccounts)
    .where(and(inArray(ledgerAccounts.kind, ['BANK', 'CASH']), eq(ledgerAccounts.active, true))).orderBy(asc(ledgerAccounts.name)) : [];
  const appraisers = next?.kind === 'VALUATION' ? await db.select({ id: staff.id, name: staff.name }).from(staff).innerJoin(staffRoles, eq(staffRoles.staffId, staff.id))
    .where(and(eq(staffRoles.role, 'APPRAISER'), eq(staff.active, true))).orderBy(asc(staff.name)) : [];
  // DV 4.158: the outside buyer's gold leaves by a custody hand-over (the holder starts it; another person receives it).
  const [handover] = sale ? await db.select({ id: custodyHandovers.id, ref: custodyHandovers.ref, status: custodyHandovers.status }).from(custodyHandovers)
    .where(and(eq(custodyHandovers.lotId, sale.lotId), eq(custodyHandovers.purpose, 'RECOVERY_SALE_DELIVERY'))).orderBy(desc(custodyHandovers.startedAt)).limit(1) : [];
  const waiting = sale?.status === 'AWAITING_DELIVERY' && handover?.status !== 'PENDING_RECEIPT';
  const deliveryReceivers = waiting ? (await db.selectDistinct({ id: staff.id, name: staff.name }).from(staff).innerJoin(staffRoles, eq(staffRoles.staffId, staff.id))
    .where(and(eq(staff.active, true), inArray(staffRoles.role, ['OH', 'OPERATIONS', 'LOCKER'])))).filter((x) => x.id !== actor.staffId).sort((x, y) => x.name.localeCompare(y.name)) : [];
  return {
    ...row.c, loanNo: row.loanNo, customerName: row.customerName, customerCid: row.customerCid, openedByName: row.openedByName,
    process: snap.process, valuationRule: snap.valuation as RecoveryValuation, delivery: snap.delivery as NoticeDeliveryMode[],
    steps: steps.map((x) => ({ ...x.s, byName: x.by })), valuations, next, appraisers,
    valuersNeeded: valuersNeeded(snap.valuation), reservePaise: reservePricePaise(valuations.map((x) => x.valuePaise), snap.valuation.reservePriceBps),
    laterStep: next ? (RECOVERY_LATER_STEPS as readonly string[]).includes(next.kind) : false,
    saleApprovals, saleApprovalsNeeded: saleRule === null ? null : saleApprovalsNeeded(saleRule),
    sale: sale ?? null, saleRules, afterSale, proceedsAccounts,
    buyerHandover: handover ?? null, deliveryReceivers, canHandOver: waiting && can(actor, 'custody.handover.give', { branchId: row.c.branchId }),
  };
}

/** The live case of a loan (the loan page and the margin call), or null. */
export async function liveRecoveryCaseOf(db: DbOrTx, loanId: string): Promise<{ id: string; ref: string; status: RecoveryStatus } | null> {
  const [c] = await db.select({ id: recoveryCases.id, ref: recoveryCases.ref, status: recoveryCases.status }).from(recoveryCases)
    .where(and(eq(recoveryCases.loanId, loanId), inArray(recoveryCases.status, [...RECOVERY_LIVE])));
  return c ?? null;
}
