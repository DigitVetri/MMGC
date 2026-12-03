// Stage 6 · A — live gold value (PDF §9.1). Every live gold loan is revalued the moment a gold rate is approved (the
// outbox row decideGoldRate writes) and every night (DV 6.011): value = Σ net mg per purity × the latest approved rate for
// that purity (yesterday's stays until today's is approved, DV 6.009); owed = the 3b dues per risk.ltvBasis; LTV per loan
// and per customer; band per ltv.bands, driven by the loan or the customer per risk.ltvScope. A move up raises a band task
// (DV 6.016–6.018), a move down closes it (DV 6.019); the top band tells the OH and the MDs (DV 6.020).
//
// Rows are append-only and written once per (loan, rate set, day, trigger): running again changes nothing.
import { and, asc, desc, eq, inArray, isNull, lte, ne, sql, customers, goldLots, goldRates, loanRevaluations, loans, revaluationOutbox, riskBandTasks, staff, type DbOrTx, type Tx } from '@mmgc/db';
import {
  bandMove, computeLtvBps, customerLtv, divHalfUp, owedFor, riskBandOf, todayIST, topBandOf, valueForLtv,
  type LtvBandsV2, type LtvBasis, type LtvScope, type RevaluationTrigger,
} from '@mmgc/domain';
import { lotPurityBreakdowns } from '@mmgc/custody';
import { currentCollector } from './lists';
import { applyMarginCallInTx, marginCallContext } from './margin-calls';
import { loanDues } from '@mmgc/lending';
import { assertCan, completeActionItemsByDedupeKey, createActionItem, getSetting, getSettingStrict, type Actor } from '@mmgc/platform';

/** The live gold loans (not closed). */
const live = and(eq(loans.type, 'GOLD'), ne(loans.status, 'CLOSED'));

/** The latest approved rate per purity on or before `day` (yesterday's stays until today's is approved — DV 6.009). */
export async function latestApprovedRates(db: DbOrTx, day: string): Promise<{ id: string; purity: number; rateDate: string; ratePaisePerGram: bigint }[]> {
  return db.selectDistinctOn([goldRates.purity], { id: goldRates.id, purity: goldRates.purity, rateDate: goldRates.rateDate, ratePaisePerGram: goldRates.ratePaisePerGram })
    .from(goldRates).where(and(eq(goldRates.status, 'APPROVED'), lte(goldRates.rateDate, day)))
    .orderBy(goldRates.purity, desc(goldRates.rateDate), desc(goldRates.decidedAt), desc(goldRates.id));
}

/** The risk settings; null for any that is unset (or an old value that no longer parses). */
export async function riskSettings(db: DbOrTx): Promise<{ bands: LtvBandsV2 | null; basis: LtvBasis | null; scope: LtvScope | null }> {
  const read = async <T>(p: Promise<T>) => p.catch(() => null);
  return {
    bands: (await read(getSettingStrict(db, 'ltv.bands'))) ?? null,
    basis: (await read(getSettingStrict(db, 'risk.ltvBasis'))) ?? null,
    scope: (await read(getSettingStrict(db, 'risk.ltvScope'))) ?? null,
  };
}

export interface RevaluationResult { written: number; skipped: number; valueUnknown: number; owedUnknown: number; bandTasksRaised: number; bandTasksClosed: number; waitingForSettings: boolean; marginCallsRaised?: number; marginCallsClosed?: number }

/**
 * Revalues the live gold loans of the customers of `loanIds` (all live gold loans when null) — every loan of a customer
 * together, so the customer LTV is whole. Waits (raises risk.settingsMissing to the MDs, writes nothing) while
 * risk.ltvBasis is unset: there is no "owed" to compute without it. Bands and scope may be unset: LTV is still stored.
 */
export async function revalueLoansInTx(tx: Tx, input: { loanIds: readonly string[] | null; trigger: RevaluationTrigger; now: Date }): Promise<RevaluationResult> {
  const result: RevaluationResult = { written: 0, skipped: 0, valueUnknown: 0, owedUnknown: 0, bandTasksRaised: 0, bandTasksClosed: 0, waitingForSettings: false };
  const { bands, basis, scope } = await riskSettings(tx);
  if (!basis) {
    result.waitingForSettings = true;
    await createActionItem(tx, { kind: 'risk.settingsMissing', assigneeRole: 'MD', entityType: 'setting', params: { setting: 'risk.ltvBasis' }, dedupeKey: 'risk.settingsMissing:risk.ltvBasis', href: '/admin/settings#risk' });
    return result;
  }
  await completeActionItemsByDedupeKey(tx, 'risk.settingsMissing:risk.ltvBasis');
  const today = todayIST(input.now);
  let customerIds: string[] | null = null;
  if (input.loanIds) {
    if (input.loanIds.length === 0) return result;
    customerIds = [...new Set((await tx.select({ c: loans.customerId }).from(loans).where(inArray(loans.id, [...input.loanIds]))).map((r) => r.c))];
    if (customerIds.length === 0) return result;
  }
  const rows = await tx.select({ id: loans.id, customerId: loans.customerId, branchId: customers.branchId, goldLotId: loans.goldLotId, loanNo: loans.subHead })
    .from(loans).innerJoin(customers, eq(customers.id, loans.customerId))
    .where(customerIds ? and(live, inArray(loans.customerId, customerIds)) : live).orderBy(asc(loans.customerId), asc(loans.id));
  if (rows.length === 0) return result;

  const rates = await latestApprovedRates(tx, today);
  const rateOf = new Map(rates.map((r) => [r.purity, r]));
  const rateSetKey = rates.map((r) => r.id).sort().join(',') || 'none';
  // Only gold the loan still holds: a recovery sale's lot (now MMGC's stock, or with its buyer) no longer secures the
  // loan left owing a shortfall.
  const lotIds = rows.map((r) => r.goldLotId).filter((x): x is string => x !== null);
  const held = new Set(lotIds.length === 0 ? [] : (await tx.select({ id: goldLots.id }).from(goldLots)
    .where(and(inArray(goldLots.id, lotIds), eq(goldLots.ownerKind, 'LOAN'), ne(goldLots.status, 'RELEASED')))).map((x) => x.id));
  const weights = await lotPurityBreakdowns(tx, [...held]);

  // 1. Each loan's value and owed.
  const facts = [];
  for (const l of rows) {
    const lines = l.goldLotId && held.has(l.goldLotId) ? (weights.get(l.goldLotId) ?? []).filter((p) => p.netMg > 0) : [];
    let market: bigint | null = null;
    if (lines.length > 0 && lines.every((p) => rateOf.has(p.purityPpt))) {
      market = lines.reduce((a, p) => a + divHalfUp(BigInt(p.netMg) * rateOf.get(p.purityPpt)!.ratePaisePerGram, 1000n), 0n);
    }
    // A loan whose dues the engine cannot work out (a scheme rule not set — 3b EngineRuleRequiredError) is left out of
    // this run; it is revalued once the rule is set.
    let owed: bigint;
    try {
      owed = owedFor((await loanDues(tx, l.id, today)).outstanding, basis);
    } catch {
      result.owedUnknown++;
      continue;
    }
    const value = market === null ? null : valueForLtv(market, basis);
    facts.push({ ...l, market, value, owed, ltv: value === null ? null : computeLtvBps(owed, value) });
  }
  // 2. Customer LTV (loans of unknown value left out, DV 6.005).
  const byCustomer = new Map<string, typeof facts>();
  for (const f of facts) byCustomer.set(f.customerId, [...(byCustomer.get(f.customerId) ?? []), f]);
  const customerLtvOf = new Map([...byCustomer].map(([c, fs]) => [c, customerLtv(fs.map((f) => ({ valuePaise: f.value, owedPaise: f.owed })))]));

  // E1: margin calls (nothing raised while a rule is unset — the MDs get one item).
  const mc = await marginCallContext(tx, bands);
  const rate916 = rateOf.get(916);
  const mcCtx = mc ? { ...mc, bands, valuePerGram916Paise: rate916 ? valueForLtv(rate916.ratePaisePerGram, basis) : null } : null;
  result.marginCallsRaised = 0;
  result.marginCallsClosed = 0;
  // 3. One row per loan; band of the scope's subject.
  for (const f of facts) {
    const cLtv = customerLtvOf.get(f.customerId) ?? null;
    const drivingLtv = scope === 'CUSTOMER_TOTAL' ? cLtv : f.ltv;
    const band = bands && scope && drivingLtv !== null ? riskBandOf(drivingLtv, bands) : null;
    const [prev] = await tx.select({ band: loanRevaluations.band }).from(loanRevaluations).where(eq(loanRevaluations.loanId, f.id)).orderBy(desc(loanRevaluations.createdAt)).limit(1);
    const [row] = await tx.insert(loanRevaluations).values({
      loanId: f.id, customerId: f.customerId, businessDate: today, trigger: input.trigger, rateSetKey,
      rateIds: rates.map((r) => ({ id: r.id, purity: r.purity, rateDate: r.rateDate, ratePaisePerGram: r.ratePaisePerGram.toString() })),
      valueKnown: f.value !== null, marketValuePaise: f.market, valuePaise: f.value, owedPaise: f.owed, basis,
      ltvBps: f.ltv, customerLtvBps: cLtv, band, bands: band === null ? null : bands, previousBand: prev?.band ?? null, scope,
    }).onConflictDoNothing().returning({ id: loanRevaluations.id });
    if (!row) { result.skipped++; continue; }
    result.written++;
    if (f.value !== null) await completeActionItemsByDedupeKey(tx, `risk.valueUnknown:${f.id}`);
    if (f.value === null) {
      result.valueUnknown++;
      await createActionItem(tx, { kind: 'risk.valueUnknown', assigneeRole: 'OH', branchId: f.branchId, entityType: 'loan', entityId: f.id, href: `/loans/${f.id}`, params: { loanNo: f.loanNo }, dedupeKey: `risk.valueUnknown:${f.id}` });
    }
    if (mcCtx) {
      const m = await applyMarginCallInTx(tx, mcCtx, {
        loanId: f.id, customerId: f.customerId, branchId: f.branchId, loanNo: f.loanNo, owedPaise: f.owed, valuePaise: f.value,
        drivingLtv: scope === null ? f.ltv : drivingLtv, revaluationId: row.id, now: input.now,
      });
      if (m === 'RAISED') result.marginCallsRaised++;
      if (m === 'CLOSED') result.marginCallsClosed++;
    }
    if (band !== null && bands && scope && drivingLtv !== null) {
      const subject = scope === 'CUSTOMER_TOTAL' ? { kind: 'CUSTOMER' as const, id: f.customerId, loanId: null } : { kind: 'LOAN' as const, id: f.id, loanId: f.id };
      const moved = await applyBandMove(tx, { subject, customerId: f.customerId, branchId: f.branchId, band, ltvBps: drivingLtv, revaluationId: row.id, bands, loanNo: f.loanNo, now: input.now });
      result.bandTasksRaised += moved.raised;
      result.bandTasksClosed += moved.closed;
    }
  }
  // 4. Loans that closed: their open loan band tasks close; tasks of the other scope close when risk.ltvScope changed.
  result.bandTasksClosed += await closeTasksOfClosedLoans(tx, input.now);
  if (scope) {
    const other = scope === 'CUSTOMER_TOTAL' ? 'LOAN' : 'CUSTOMER';
    const stale = await tx.select({ id: riskBandTasks.id }).from(riskBandTasks).where(and(isNull(riskBandTasks.closedAt), eq(riskBandTasks.subjectKind, other)));
    for (const t of stale) {
      await tx.update(riskBandTasks).set({ closedAt: input.now, closeReason: 'SCOPE_CHANGED' }).where(eq(riskBandTasks.id, t.id));
      await closeBandItems(tx, t.id);
    }
    result.bandTasksClosed += stale.length;
  }
  return result;
}

/** The subject's open band task decides the move (one per subject); a customer's loans share one task per scope. */
async function applyBandMove(tx: Tx, i: {
  subject: { kind: 'LOAN' | 'CUSTOMER'; id: string; loanId: string | null }; customerId: string; branchId: string; band: number; ltvBps: number;
  revaluationId: string; bands: LtvBandsV2; loanNo: string; now: Date;
}): Promise<{ raised: number; closed: number }> {
  const [open] = await tx.select().from(riskBandTasks).where(and(eq(riskBandTasks.subjectKind, i.subject.kind), eq(riskBandTasks.subjectId, i.subject.id), isNull(riskBandTasks.closedAt))).for('update');
  const move = bandMove(open ? open.band : 0, i.band);
  if (move === 'SAME') return { raised: 0, closed: 0 };
  let closed = 0;
  if (open && (move === 'DOWN' || move === 'UP')) {
    // DV 6.019: a move down closes the open task; a further move up replaces it with the higher band's task.
    await tx.update(riskBandTasks).set({ closedAt: i.now, closeReason: move === 'DOWN' ? 'MOVED_DOWN' : 'MOVED_UP', closedByRevaluationId: i.revaluationId }).where(eq(riskBandTasks.id, open.id));
    await closeBandItems(tx, open.id);
    closed = 1;
  }
  if (move === 'DOWN' || i.band === 0) return { raised: 0, closed };
  // DV 6.016 / 6.018: every move to a higher band, at once.
  const [task] = await tx.insert(riskBandTasks).values({
    subjectKind: i.subject.kind, subjectId: i.subject.id, customerId: i.customerId, loanId: i.subject.loanId, branchId: i.branchId, band: i.band,
    ltvBps: i.ltvBps, revaluationId: i.revaluationId, raisedAt: i.now, lastRemindedAt: i.now,
  }).returning({ id: riskBandTasks.id });
  await raiseBandItems(tx, { taskId: task!.id, ...i });
  return { raised: 1, closed };
}

const BAND_PARAMS = (i: { bands: LtvBandsV2; band: number; ltvBps: number; loanNo: string }) => ({
  band: i.bands.labels[i.band] ?? String(i.band), ltv: (i.ltvBps / 100).toFixed(2), loanNo: i.loanNo,
});

/** The band task's items: the collection team (B routes it to the customer's collector); DV 6.017 the collection head's
 *  copy for the top two bands; DV 6.020 the OH and the MDs for the top band. `round` > 0 = a repeat (DV 6.021). */
async function raiseBandItems(tx: Tx, i: { taskId: string; customerId: string; branchId: string; band: number; ltvBps: number; bands: LtvBandsV2; loanNo: string }, round = 0): Promise<void> {
  const params = BAND_PARAMS(i);
  const href = `/customers/${i.customerId}`;
  const key = (k: string) => `${k}:${i.taskId}${round ? `:${round}` : ''}`;
  // B: the customer's own collector gets the task; without one, the collection team of the branch.
  const collector = await currentCollector(tx, i.customerId);
  const to = collector ? { assigneeStaffId: collector } : { assigneeRole: 'COLLECTION' as const, branchId: i.branchId };
  if (round === 0) await createActionItem(tx, { kind: 'risk.bandTask', ...to, entityType: 'risk_band_task', entityId: i.taskId, href, params, dedupeKey: key('risk.bandTask') });
  const top = topBandOf(i.bands);
  if (i.band >= top - 1) {
    const heads = await tx.select({ id: staff.id }).from(staff).where(and(eq(staff.department, 'COLLECTION'), eq(staff.isDepartmentHead, true), eq(staff.active, true)));
    for (const h of heads) await createActionItem(tx, { kind: 'risk.bandTaskCopy', assigneeStaffId: h.id, entityType: 'risk_band_task', entityId: i.taskId, href, params, dedupeKey: `${key('risk.bandTaskCopy')}:${h.id}` });
  }
  if (i.band === top) {
    await createActionItem(tx, { kind: 'risk.topBand', assigneeRole: 'OH', branchId: i.branchId, entityType: 'risk_band_task', entityId: i.taskId, href, params, dedupeKey: key('risk.topBand:OH') });
    await createActionItem(tx, { kind: 'risk.topBand', assigneeRole: 'MD', entityType: 'risk_band_task', entityId: i.taskId, href, params, dedupeKey: key('risk.topBand:MD') });
  }
}

/** The collection team's item closes with its task (the copies and alerts are notices the person closes). */
async function closeBandItems(tx: Tx, taskId: string): Promise<void> {
  await tx.execute(sql`UPDATE action_items SET done_at = now() WHERE kind = 'risk.bandTask' AND entity_id = ${taskId} AND done_at IS NULL`);
}

async function closeTasksOfClosedLoans(tx: Tx, now: Date): Promise<number> {
  const stale = await tx.select({ id: riskBandTasks.id }).from(riskBandTasks).innerJoin(loans, eq(loans.id, riskBandTasks.loanId))
    .where(and(isNull(riskBandTasks.closedAt), eq(riskBandTasks.subjectKind, 'LOAN'), eq(loans.status, 'CLOSED')));
  for (const s of stale) {
    await tx.update(riskBandTasks).set({ closedAt: now, closeReason: 'LOAN_CLOSED' }).where(eq(riskBandTasks.id, s.id));
    await closeBandItems(tx, s.id);
  }
  return stale.length;
}

/** The latest revaluation of a loan, or null. */
export async function latestRevaluation(db: DbOrTx, loanId: string) {
  const [r] = await db.select().from(loanRevaluations).where(eq(loanRevaluations.loanId, loanId)).orderBy(desc(loanRevaluations.createdAt)).limit(1);
  return r ?? null;
}

/** Worker: each approved rate not yet processed revalues every live gold loan (RATE_APPROVED; DV 6.010 a second rate again). */
export async function runRevaluation(db: DbOrTx, now = new Date()): Promise<RevaluationResult & { processed: number }> {
  const pending = await db.select({ id: revaluationOutbox.id }).from(revaluationOutbox).where(isNull(revaluationOutbox.processedAt)).orderBy(asc(revaluationOutbox.createdAt));
  const total: RevaluationResult & { processed: number } = { written: 0, skipped: 0, valueUnknown: 0, owedUnknown: 0, bandTasksRaised: 0, bandTasksClosed: 0, waitingForSettings: false, processed: 0 };
  if (pending.length === 0) return total;
  // One revaluation covers every pending approval (the latest rates are read at once).
  const r = await db.transaction((tx) => revalueLoansInTx(tx, { loanIds: null, trigger: 'RATE_APPROVED', now }));
  if (r.waitingForSettings) return { ...total, ...r };
  // A rate approved for today clears today's "no rate approved" alert.
  const [todays] = await db.select({ id: goldRates.id }).from(goldRates).where(and(eq(goldRates.status, 'APPROVED'), eq(goldRates.rateDate, todayIST(now)))).limit(1);
  if (todays) await completeActionItemsByDedupeKey(db, `risk.rateMissing:${todayIST(now)}`);
  await db.update(revaluationOutbox).set({ processedAt: now }).where(and(inArray(revaluationOutbox.id, pending.map((p) => p.id)), isNull(revaluationOutbox.processedAt)));
  return { ...r, processed: pending.length };
}

/** Worker (DV 6.011): nightly — interest added each day raises what is owed. */
export async function runNightlyRevaluation(db: DbOrTx, now = new Date()): Promise<RevaluationResult> {
  return db.transaction((tx) => revalueLoansInTx(tx, { loanIds: null, trigger: 'NIGHTLY', now }));
}

/** The worker's nightly slot: runs once a day, at or after risk.operations.nightlyRevaluationAt (IST). */
export async function runNightlyRevaluationIfDue(db: DbOrTx, now = new Date()): Promise<RevaluationResult | null> {
  const ops = await getSetting(db, 'risk.operations');
  if (istHhmm(now) < ops.nightlyRevaluationAt) return null;
  const [done] = await db.select({ id: loanRevaluations.id }).from(loanRevaluations)
    .where(and(eq(loanRevaluations.trigger, 'NIGHTLY'), eq(loanRevaluations.businessDate, todayIST(now)))).limit(1);
  if (done) return null;
  return runNightlyRevaluation(db, now);
}

const istHhmm = (now: Date) => new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: false }).format(now);

/**
 * risk.revalue (MANUAL): an OH or MD revalues now — some loans (after correcting a weight) or every live gold loan (null);
 * pending rate approvals are taken in at the same time. Once per loan, rate set and day (a second run the same day with the
 * same rates writes nothing).
 */
export async function revalueNow(db: DbOrTx, actor: Actor, loanIds: readonly string[] | null, now = new Date()): Promise<RevaluationResult> {
  assertCan(actor, 'risk.revalue');
  const pending = loanIds === null ? await db.select({ id: revaluationOutbox.id }).from(revaluationOutbox).where(isNull(revaluationOutbox.processedAt)) : [];
  const r = await db.transaction((tx) => revalueLoansInTx(tx, { loanIds, trigger: 'MANUAL', now }));
  if (!r.waitingForSettings && pending.length > 0) {
    await db.update(revaluationOutbox).set({ processedAt: now }).where(and(inArray(revaluationOutbox.id, pending.map((p) => p.id)), isNull(revaluationOutbox.processedAt)));
  }
  return r;
}

/** Worker (DV 6.009): no rate approved for today by risk.operations.rateMissingAlertAt → the MDs are told (once a day). */
export async function runRateMissingCheck(db: DbOrTx, now = new Date()): Promise<{ raised: boolean }> {
  const today = todayIST(now);
  const ops = await getSetting(db, 'risk.operations');
  if (istHhmm(now) < ops.rateMissingAlertAt) return { raised: false };
  const [approved] = await db.select({ id: goldRates.id }).from(goldRates).where(and(eq(goldRates.status, 'APPROVED'), eq(goldRates.rateDate, today))).limit(1);
  if (approved) return { raised: false };
  const latest = await latestApprovedRates(db, today);
  const item = await createActionItem(db, {
    kind: 'risk.rateMissing', assigneeRole: 'MD', entityType: 'gold_rate', href: '/gold-rates',
    params: { since: latest[0]?.rateDate ?? '—' }, dedupeKey: `risk.rateMissing:${today}`,
  });
  return { raised: item !== null };
}

/** Worker (DV 6.021): an open band task with no action logged repeats its alert every risk.operations.bandTaskRepeatDays. */
export async function runBandTaskRepeat(db: DbOrTx, now = new Date()): Promise<{ repeated: number }> {
  const ops = await getSetting(db, 'risk.operations');
  const { bands } = await riskSettings(db);
  if (!bands) return { repeated: 0 };
  const due = new Date(now.getTime() - ops.bandTaskRepeatDays * 86_400_000);
  const open = await db.select({ t: riskBandTasks, loanNo: loans.subHead }).from(riskBandTasks).leftJoin(loans, eq(loans.id, riskBandTasks.loanId))
    .where(and(isNull(riskBandTasks.closedAt), lte(riskBandTasks.lastRemindedAt, due)));
  let repeated = 0;
  for (const { t, loanNo } of open) {
    await db.transaction(async (tx) => {
      const round = Math.floor((now.getTime() - t.raisedAt.getTime()) / (ops.bandTaskRepeatDays * 86_400_000));
      await tx.update(riskBandTasks).set({ lastRemindedAt: now }).where(eq(riskBandTasks.id, t.id));
      await raiseBandItems(tx, { taskId: t.id, customerId: t.customerId, branchId: t.branchId, band: t.band, ltvBps: t.ltvBps, bands, loanNo: loanNo ?? '—' }, Math.max(1, round));
      await createActionItem(tx, {
        kind: 'risk.bandTask', ...(await (async () => { const c = await currentCollector(tx, t.customerId); return c ? { assigneeStaffId: c } : { assigneeRole: 'COLLECTION' as const, branchId: t.branchId }; })()), entityType: 'risk_band_task', entityId: t.id, href: `/customers/${t.customerId}`,
        params: BAND_PARAMS({ bands, band: t.band, ltvBps: t.ltvBps, loanNo: loanNo ?? '—' }), dedupeKey: `risk.bandTask:${t.id}`,
      });
    });
    repeated++;
  }
  return { repeated };
}

/** Worker (DV 6.022): each morning, the band changes since yesterday to the MDs and every OH (one item each, a count). */
export async function runBandChangesDigest(db: DbOrTx, now = new Date()): Promise<{ changes: number }> {
  const today = todayIST(now);
  const [r] = (await db.execute(sql`
    SELECT count(DISTINCT loan_id)::int AS n FROM loan_revaluations
     WHERE created_at >= ${new Date(now.getTime() - 86_400_000)} AND band IS NOT NULL AND previous_band IS NOT NULL AND band <> previous_band`)).rows as { n: number }[];
  const n = r?.n ?? 0;
  if (n === 0) return { changes: 0 };
  for (const role of ['MD', 'OH'] as const) {
    await createActionItem(db, { kind: 'risk.bandChanges', assigneeRole: role, entityType: 'report', href: '/risk/bands?changed=1', params: { count: n }, dedupeKey: `risk.bandChanges:${role}:${today}` });
  }
  return { changes: n };
}
