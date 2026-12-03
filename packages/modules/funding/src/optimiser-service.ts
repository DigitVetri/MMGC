// Stage 7 · C: the optimiser's inputs from the database, the raise plan a person asks for (never creates a pledge — the
// chosen plan opens the proposal form pre-filled), and the morning's release / move recommendations (DV 7.160–7.165):
// stored, dismissed with a reason (the saving lost is reported monthly), closed when the pledge is released or moved.
import {
  and, asc, eq, gte, inArray, institutionBranches, institutions, ipmMembers, isNull, jewels, ledgerAccounts, ledgerEntries, loanRevaluations, optimiserRecommendations,
  pledges, sql, actionItems, documents, type DbOrTx,
} from '@mmgc/db';
import {
  addDays, planRaise, planReleases, type CheaperCard, type OpenPledgeForRelease, type OptimiserCard, type OptimiserLot, type OptimiserMember, type PledgeRuleContext,
  type RaiseResult, type ReleaseRecommendation,
} from '@mmgc/domain';
import { currentGoldRates, loanDues, upcomingDueDates } from '@mmgc/lending';
import {
  NotFoundError, SettingNotSetError, ValidationError, assertCan, can, createActionItem, getRequiredSetting, getSetting, parseInput, recordAudit, type Actor,
} from '@mmgc/platform';
import { z } from 'zod';
import { rateCardInForce } from './institutions';
import { currentTerms, istToday, memberOpenPaise, owedWith, pledgeInterestPaid } from './pledges';

const dayDiff = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

/** The approved institution branches with a card in force today, of the kinds pledging allows. */
async function cardsInForce(db: DbOrTx, today: string): Promise<OptimiserCard[]> {
  const enabled = await getRequiredSetting(db, 'pledging.enabled');
  if (!enabled.enabled) return [];
  const rows = await db.select({ b: institutionBranches, i: institutions }).from(institutionBranches).innerJoin(institutions, eq(institutions.id, institutionBranches.institutionId))
    .where(eq(institutions.status, 'ACTIVE')).orderBy(asc(institutions.name), asc(institutionBranches.name));
  const out: OptimiserCard[] = [];
  for (const x of rows) {
    if (!enabled.allowedInstitutionTypes.includes(x.i.type)) continue;
    const c = await rateCardInForce(db, x.b.id, today);
    if (!c) continue;
    out.push({ institutionBranchId: x.b.id, institutionId: x.i.id, label: `${x.i.name} · ${x.b.name}`, preference: x.i.flag, terms: c.terms });
  }
  return out;
}

export interface RaiseRequest { shortfallPaise: string; neededDays: number }
export type FundingPlan = RaiseResult & { lots: Record<string, { lotNo: string; branch: string; who: string; netMg: number }> };

/**
 * pledges.optimiser — plans to raise `shortfallPaise` (+ buffer) for `neededDays` from the gold, members and cards in the
 * actor's branches. A missing setting is reported as a blocking rule (no plan, never a guess).
 */
export async function planFunding(db: DbOrTx, actor: Actor, input: RaiseRequest): Promise<FundingPlan> {
  assertCan(actor, 'pledges.optimiser');
  const inp = parseInput(z.object({ shortfallPaise: z.string().regex(/^[1-9]\d*$/, 'Enter the amount needed'), neededDays: z.number().int().min(1).max(3650) }), input);
  const today = istToday();
  const rules = await getSetting(db, 'optimiser.rules');
  let limits, consent, cap;
  try {
    limits = await getRequiredSetting(db, 'pledging.approvalLimits');
    consent = await getRequiredSetting(db, 'pledging.consentRule');
    cap = await getRequiredSetting(db, 'pledging.capVsCustomerDues');
  } catch (e) {
    if (e instanceof SettingNotSetError) return { ok: false, target: BigInt(inp.shortfallPaise), blockedBy: [e.message], lots: {} };
    throw e;
  }
  const cards = await cardsInForce(db, today).catch((e: unknown) => { if (e instanceof SettingNotSetError) return []; throw e; });

  // Members in the actor's branches with a limit left, by institution.
  const members: OptimiserMember[] = [];
  for (const m of await db.select().from(ipmMembers).where(eq(ipmMembers.status, 'ACTIVE')).orderBy(asc(ipmMembers.ref))) {
    if (!can(actor, 'pledges.optimiser', { branchId: m.branchId }) || m.outstandingCapPaise === null) continue;
    const head = m.outstandingCapPaise - await memberOpenPaise(db, m.id);
    if (head <= 0n) continue;
    const inst: Record<string, bigint> = {}, open: Record<string, bigint> = {};
    for (const c of cards) {
      if (c.institutionId in open) continue;
      open[c.institutionId] = await memberOpenPaise(db, m.id, c.institutionId);
      inst[c.institutionId] = (m.perInstitutionCapPaise ?? 0n) - open[c.institutionId]!;
    }
    members.push({ memberId: m.id, name: `${m.fullName} (${m.ref})`, headroomPaise: head, institutionHeadroomPaise: inst, openWithInstitutionPaise: open });
  }

  // The gold that may be pledged now (the same filter as the proposal form), with its jewels, LTV, dues and maturity.
  const rows = (await db.execute(sql`
    SELECT g.id, g.lot_no, g.branch_id, b.name AS branch_name, g.reference_net_mg, g.owner_kind, l.id AS loan_id, l.customer_id, c.full_name, l.sub_head
      FROM gold_lots g JOIN branches b ON b.id = g.branch_id
      LEFT JOIN loans l ON l.gold_lot_id = g.id AND l.status = 'OPEN'
      LEFT JOIN customers c ON c.id = l.customer_id
     WHERE NOT g.frozen AND g.location::text IN ('COUNTER', 'LOCKER', 'STAFF')
       AND ((g.owner_kind = 'LOAN' AND g.status = 'UNDER_LOAN' AND l.id IS NOT NULL) OR (g.owner_kind = 'STOCK' AND g.status::text NOT IN ('RELEASED', 'PLEDGED_OUT')))
       AND NOT EXISTS (SELECT 1 FROM pledge_lots pl WHERE pl.lot_id = g.id AND pl.open)
     ORDER BY g.lot_no LIMIT 300`)).rows as {
      id: string; lot_no: string; branch_id: string; branch_name: string; reference_net_mg: number; owner_kind: string; loan_id: string | null; customer_id: string | null; full_name: string | null; sub_head: string | null;
    }[];
  const mine = rows.filter((r) => can(actor, 'pledges.optimiser', { branchId: r.branch_id }));
  const js = mine.length ? await db.select({ lotId: jewels.goldLotId, netMg: jewels.netMg, purity: jewels.purityPpt }).from(jewels)
    .where(and(inArray(jewels.goldLotId, mine.map((r) => r.id)), isNull(jewels.releasedByRequestId))) : [];
  const soonBy = addDays(today, rules.closingSoonDays);
  const lots: OptimiserLot[] = [];
  const labels: FundingPlan['lots'] = {};
  for (const r of mine) {
    let ltv: number | null = null, owed = 0n, soon = false;
    if (r.loan_id) {
      const [rv] = await db.select({ ltv: loanRevaluations.ltvBps }).from(loanRevaluations).where(eq(loanRevaluations.loanId, r.loan_id)).orderBy(sql`${loanRevaluations.createdAt} DESC`).limit(1);
      ltv = rv?.ltv ?? null;
      if (cap.mode !== 'NO_CAP') owed = (await loanDues(db, r.loan_id, today)).totalOutstandingPaise;
      const mat = (await upcomingDueDates(db, r.loan_id, today, soonBy).catch(() => null))?.maturity ?? null;
      soon = mat !== null && mat <= soonBy;
    }
    const lj = js.filter((j) => j.lotId === r.id).map((j) => ({ netMg: j.netMg, purityPpt: j.purity }));
    lots.push({
      lotId: r.id, lotNo: r.lot_no, branchId: r.branch_id, customerId: r.customer_id, netMg: Number(r.reference_net_mg), owedPaise: owed,
      jewels: lj.length ? lj : [{ netMg: Number(r.reference_net_mg), purityPpt: 0 }], ltvBps: ltv, closingSoon: soon,
    });
    labels[r.id] = { lotNo: r.lot_no, branch: r.branch_name, who: r.owner_kind === 'STOCK' ? 'STOCK' : `${r.full_name ?? ''} · ${r.sub_head ?? ''}`, netMg: Number(r.reference_net_mg) };
  }
  const customerIds = [...new Set(lots.flatMap((l) => (l.customerId ? [l.customerId] : [])))];
  const consented = consent.customerLots === 'SEPARATE_CONSENT' && customerIds.length
    ? new Set((await db.selectDistinct({ c: documents.customerId }).from(documents)
      .where(and(inArray(documents.customerId, customerIds), eq(documents.category, 'PLEDGE'), eq(documents.verificationStatus, 'VERIFIED'), isNull(documents.supersededAt))))
      .flatMap((x) => (x.c ? [x.c] : [])))
    : new Set<string>();
  const rates: Record<number, bigint> = {};
  for (const g of await currentGoldRates(db, today)) rates[g.purity] = g.ratePaisePerGram;
  const context: Omit<PledgeRuleContext, 'memberHeadroomPaise' | 'memberInstitutionHeadroomPaise' | 'memberOpenWithInstitutionPaise' | 'terms' | 'names'> = {
    maxCustomersPerPledge: limits.maxCustomersPerPledge, consent: consent.customerLots, consentedCustomerIds: consented, cap,
  };
  const plan = planRaise({ shortfallPaise: BigInt(inp.shortfallPaise), neededDays: inp.neededDays, lots, members, cards, mmgcRatePerGramPaise: rates, context, rules });
  return { ...plan, lots: labels };
}

// ------------------------------------------------------------------------------------------------ recommendations

/** Money in MMGC's bank accounts (ledger balances, available accounts only). */
async function bankBalancePaise(db: DbOrTx): Promise<bigint> {
  const [r] = await db.select({ s: sql<string>`coalesce(sum(CASE ${ledgerEntries.side} WHEN 'DR' THEN ${ledgerEntries.amountPaise} ELSE -${ledgerEntries.amountPaise} END), 0)` })
    .from(ledgerEntries).innerJoin(ledgerAccounts, eq(ledgerAccounts.id, ledgerEntries.accountId))
    .where(and(eq(ledgerAccounts.kind, 'BANK'), eq(ledgerAccounts.unavailable, false)));
  return BigInt(r?.s ?? '0');
}

/**
 * Job (DV 7.164, every morning): the release / move recommendations for the live pledges. Same (pledge, kind, target)
 * as an OPEN one → kept; an OPEN one no longer recommended → superseded (done when its pledge is released / moving);
 * one dismissed in the last 30 days is not raised again. New ones → the Banker's list.
 */
export async function runOptimiserRefresh(db: DbOrTx, today: string = istToday()): Promise<{ open: number; added: number; spareCashPaise: bigint | null }> {
  const rules = await getSetting(db, 'optimiser.rules');
  const live = await db.select({ p: pledges, inst: institutions.name, instId: institutions.id }).from(pledges)
    .innerJoin(institutionBranches, eq(institutionBranches.id, pledges.institutionBranchId)).innerJoin(institutions, eq(institutions.id, institutionBranches.institutionId))
    .where(eq(pledges.status, 'ACTIVE'));
  const closingItems = new Set((await db.select({ id: actionItems.entityId }).from(actionItems)
    .where(and(eq(actionItems.kind, 'funding.pledgeReleaseForClosing'), isNull(actionItems.doneAt)))).map((x) => x.id));
  const open: OpenPledgeForRelease[] = [];
  for (const x of live) {
    if (!x.p.moneyInDate) continue;
    const ct = await currentTerms(db, x.p);
    const owed = owedWith(ct, today) - await pledgeInterestPaid(db, x.p.id);
    const card = x.p.rateCardId ? await rateCardInForce(db, x.p.institutionBranchId, today) : null;
    open.push({
      pledgeId: x.p.id, ref: x.p.ref, institutionId: x.instId, institution: x.inst, principalPaise: ct.principalPaise, interestOwedPaise: owed > 0n ? owed : 0n,
      rateBpsPerYear: ct.terms.rateBpsPerYear, earlyReleaseChargeBps: card?.terms.earlyReleaseChargeBps ?? 0, daysToDue: x.p.dueDate ? Math.max(0, dayDiff(today, x.p.dueDate)) : 0,
      forClosing: closingItems.has(x.p.id),
    });
  }
  const cheaper: CheaperCard[] = (await cardsInForce(db, today).catch((e: unknown) => { if (e instanceof SettingNotSetError) return []; throw e; }))
    .filter((c) => c.preference !== 'AVOID')
    .map((c) => ({ institutionBranchId: c.institutionBranchId, institutionId: c.institutionId, label: c.label, rateBpsPerYear: c.terms.interest.rateBpsPerYear, otherChargesPaise: BigInt(c.terms.otherChargesPaise) }));
  const spare = rules.keepInBankPaise === null ? null : (await bankBalancePaise(db)) - BigInt(rules.keepInBankPaise);
  const recs = planReleases({
    // Customers' closings bring their own money (the customer pays first); without the reserve set nothing else counts as spare.
    cashAvailablePaise: (spare !== null && spare > 0n ? spare : 0n)
      + open.filter((o) => o.forClosing).reduce((s, o) => s + o.principalPaise + o.interestOwedPaise + (o.principalPaise * BigInt(o.earlyReleaseChargeBps)) / 10_000n, 0n),
    openPledges: open, cheaperCards: cheaper, rules,
  }).filter((r) => spare !== null || r.kind !== 'RELEASE');

  return db.transaction(async (tx) => {
    const existing = await tx.select().from(optimiserRecommendations).where(eq(optimiserRecommendations.status, 'OPEN')).for('update');
    const same = (e: typeof existing[number], r: ReleaseRecommendation) => e.pledgeId === r.pledgeId && e.kind === r.kind && e.toInstitutionBranchId === r.toInstitutionBranchId;
    const liveIds = new Set(open.map((o) => o.pledgeId));
    for (const e of existing) {
      if (recs.some((r) => same(e, r))) continue;
      await tx.update(optimiserRecommendations).set({ status: liveIds.has(e.pledgeId) ? 'SUPERSEDED' : 'DONE', closedAt: sql`now()` }).where(eq(optimiserRecommendations.id, e.id));
    }
    const recentDismissed = await tx.select().from(optimiserRecommendations)
      .where(and(eq(optimiserRecommendations.status, 'DISMISSED'), gte(optimiserRecommendations.runDate, addDays(today, -30))));
    let added = 0;
    for (const r of recs) {
      if (existing.some((e) => same(e, r))) continue;
      if (recentDismissed.some((e) => same(e, r))) continue;
      await tx.insert(optimiserRecommendations).values({
        runDate: today, kind: r.kind, pledgeId: r.pledgeId, toInstitutionBranchId: r.toInstitutionBranchId, rateBps: r.rateBpsPerYear, toRateBps: r.toRateBpsPerYear,
        monthlySavingPaise: r.monthlySavingPaise > 0n ? r.monthlySavingPaise : 0n, cashNeededPaise: r.cashNeededPaise,
      });
      added += 1;
    }
    if (added) {
      const [b] = await tx.select({ id: pledges.branchId }).from(pledges).where(eq(pledges.id, recs[0]!.pledgeId));
      await createActionItem(tx, {
        kind: 'funding.optimiserRecommendations', assigneeRole: 'BANKER', branchId: b!.id, entityType: 'optimiser', entityId: null,
        href: '/funding/pledges/optimiser', params: { date: today }, dedupeKey: `funding.optimiserRecommendations:${today}`,
      });
    }
    const [n] = await tx.select({ n: sql<number>`count(*)::int` }).from(optimiserRecommendations).where(eq(optimiserRecommendations.status, 'OPEN'));
    return { open: n!.n, added, spareCashPaise: spare };
  });
}

export interface RecommendationView {
  id: string; runDate: string; kind: 'CLOSING_RELEASE' | 'RELEASE' | 'MOVE'; status: string; pledgeId: string; ref: string; institution: string; rateBps: number;
  toInstitution: string | null; toInstitutionBranchId: string | null; toRateBps: number | null; monthlySavingPaise: bigint; cashNeededPaise: bigint; principalPaise: bigint;
  dismissedBy: string | null; dismissReason: string | null;
}

/** pledges.view — the open recommendations (and, with `month`, the dismissed ones of that month and the saving lost). */
export async function listRecommendations(db: DbOrTx, actor: Actor, opts: { month?: string } = {}): Promise<{ open: RecommendationView[]; dismissed: RecommendationView[]; lostMonthlyPaise: bigint }> {
  assertCan(actor, 'pledges.view');
  const month = opts.month ?? istToday().slice(0, 7);
  if (!/^\d{4}-\d{2}$/.test(month)) throw new ValidationError('Choose a month.');
  const from = `${month}-01`;
  const to = `${addDays(from, 31).slice(0, 7)}-01`;
  const rows = await db.select({ r: optimiserRecommendations, p: pledges, inst: institutions.name }).from(optimiserRecommendations)
    .innerJoin(pledges, eq(pledges.id, optimiserRecommendations.pledgeId)).innerJoin(institutionBranches, eq(institutionBranches.id, pledges.institutionBranchId))
    .innerJoin(institutions, eq(institutions.id, institutionBranches.institutionId))
    .where(sql`${optimiserRecommendations.status} = 'OPEN' OR (${optimiserRecommendations.status} = 'DISMISSED' AND (${optimiserRecommendations.dismissedAt} AT TIME ZONE 'Asia/Kolkata')::date >= ${from} AND (${optimiserRecommendations.dismissedAt} AT TIME ZONE 'Asia/Kolkata')::date < ${to})`)
    .orderBy(sql`${optimiserRecommendations.kind} = 'CLOSING_RELEASE' DESC`, sql`${optimiserRecommendations.monthlySavingPaise} DESC`);
  const toIds = [...new Set(rows.flatMap((x) => (x.r.toInstitutionBranchId ? [x.r.toInstitutionBranchId] : [])))];
  const tos = toIds.length ? await db.select({ id: institutionBranches.id, b: institutionBranches.name, i: institutions.name }).from(institutionBranches)
    .innerJoin(institutions, eq(institutions.id, institutionBranches.institutionId)).where(inArray(institutionBranches.id, toIds)) : [];
  const views: RecommendationView[] = [];
  for (const x of rows) {
    if (!can(actor, 'pledges.view', { branchId: x.p.branchId })) continue;
    const t = tos.find((y) => y.id === x.r.toInstitutionBranchId);
    views.push({
      id: x.r.id, runDate: x.r.runDate, kind: x.r.kind, status: x.r.status, pledgeId: x.p.id, ref: x.p.ref, institution: x.inst, rateBps: x.r.rateBps,
      toInstitution: t ? `${t.i} · ${t.b}` : null, toInstitutionBranchId: x.r.toInstitutionBranchId, toRateBps: x.r.toRateBps, monthlySavingPaise: x.r.monthlySavingPaise,
      cashNeededPaise: x.r.cashNeededPaise, principalPaise: (await currentTerms(db, x.p)).principalPaise, dismissedBy: x.r.dismissedBy, dismissReason: x.r.dismissReason,
    });
  }
  const dismissed = views.filter((v) => v.status === 'DISMISSED');
  return { open: views.filter((v) => v.status === 'OPEN'), dismissed, lostMonthlyPaise: dismissed.reduce((s, v) => s + v.monthlySavingPaise, 0n) };
}

/** pledges.optimiser — not acting on a recommendation, with the reason (DV 7.165). */
export async function dismissRecommendation(db: DbOrTx, actor: Actor, input: { recommendationId: string; reason: string }): Promise<void> {
  assertCan(actor, 'pledges.optimiser');
  const inp = parseInput(z.object({ recommendationId: z.uuid(), reason: z.string().trim().min(3, 'Say why it is not acted on').max(500) }), input);
  await db.transaction(async (tx) => {
    const [x] = await tx.select({ r: optimiserRecommendations, branchId: pledges.branchId }).from(optimiserRecommendations)
      .innerJoin(pledges, eq(pledges.id, optimiserRecommendations.pledgeId)).where(eq(optimiserRecommendations.id, inp.recommendationId)).for('update');
    if (!x || !can(actor, 'pledges.optimiser', { branchId: x.branchId })) throw new NotFoundError('This recommendation was not found.');
    if (x.r.status !== 'OPEN') throw new ValidationError('This recommendation is no longer open.');
    await tx.update(optimiserRecommendations).set({ status: 'DISMISSED', dismissedBy: actor.staffId, dismissedAt: sql`now()`, dismissReason: inp.reason }).where(eq(optimiserRecommendations.id, x.r.id));
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'optimiser.recommendation_dismissed', entityType: 'optimiser_recommendation', entityId: x.r.id,
      after: { kind: x.r.kind, monthlySavingPaise: String(x.r.monthlySavingPaise) }, reason: inp.reason, ip: actor.ip,
    });
  });
}

