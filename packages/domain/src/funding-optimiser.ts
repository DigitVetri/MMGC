// Stage 7 · C: the pledge optimiser (PDF §7.6, §11.1, §16.3; spec §2.6) — pure: no DB, no clock, no randomness.
//
// planRaise: which gold to pledge, with which IPM member and institution, to raise a shortfall (+ buffer) at the lowest
// cost, within every rule a pledge must meet (the SAME checker the pledge service uses: pledgeRuleViolations). Returns
// the best plan and up to two alternatives, each with its cost and why it ranks where it does; when nothing fits, the
// rules that block it.
// planReleases: with money to spare, which pledges to release first — customers' closings first (DV 7.152), then the
// largest monthly saving after early-release charges (DV 7.160), at least the minimum saving (DV 7.161); and moves to a
// cheaper institution as suggestions (DV 7.162).
import { z } from 'zod';
import type { RateCardTerms } from './funding-ipm';

// ------------------------------------------------------------------------------------------------ rules (settings)

/** optimiser.rules — DigitalVetri defaults (DV 7.055, 7.088–7.092, 7.161, 7.162); an MD may change them. */
export const optimiserRulesSchema = z.object({
  /** DV 7.090: raise the shortfall plus this buffer. */
  bufferBps: z.number().int().min(0).max(10_000),
  /** DV 7.055: an institution's valuation not known for some gold → this share of MMGC's own value. */
  unknownValuationBps: z.number().int().min(1).max(10_000),
  /** DV 7.088 #2: a loan maturing within this many days is "likely to close soon" (used only if nothing else fits). */
  closingSoonDays: z.number().int().min(0).max(365),
  /** DV 7.092: plans shown (the best + alternatives). */
  plansShown: z.number().int().min(1).max(5),
  /** DV 7.161: the smallest monthly saving worth a release or a move. */
  minMonthlySavingPaise: z.string().regex(/^\d+$/),
  /** DV 7.162: suggest moving a pledge to a cheaper institution. */
  suggestMoves: z.boolean(),
  /**
   * What stays in MMGC's banks before money counts as spare for releasing pledges early. MMGC's choice — null until an
   * MD sets it (then only customers' closings and moves are recommended). Stage 7 · E's idle money replaces it.
   */
  keepInBankPaise: z.string().regex(/^\d+$/).nullable(),
}).strict();
export type OptimiserRules = z.infer<typeof optimiserRulesSchema>;
export const OPTIMISER_RULES_DEFAULT: OptimiserRules = {
  bufferBps: 1000, unknownValuationBps: 7000, closingSoonDays: 30, plansShown: 3, minMonthlySavingPaise: '500000', suggestMoves: true, keepInBankPaise: null,
};

// ------------------------------------------------------------------------------------------------ the rule checker

export interface RuleLot {
  lotId: string; lotNo: string; branchId: string;
  /** null = MMGC's own stock. */
  customerId: string | null;
  netMg: number;
  /** What the customer owes on the loan this lot secures (0 for stock). */
  owedPaise: bigint;
}
export interface PledgeRuleContext {
  /** The member's total limit left, and with this institution (their per-institution limit less what is open there). */
  memberHeadroomPaise: bigint;
  memberInstitutionHeadroomPaise: bigint;
  /** What the member already has open with this institution (for the card's per-person cap). */
  memberOpenWithInstitutionPaise: bigint;
  terms: Pick<RateCardTerms, 'minPerPledgePaise' | 'maxPerPledgePaise' | 'perPersonCapPaise' | 'tenuresDays'>;
  maxCustomersPerPledge: number;
  consent: 'NEVER' | 'AGREEMENT_COVERS' | 'SEPARATE_CONSENT';
  /** SEPARATE_CONSENT: the customers with a verified pledge consent on file. */
  consentedCustomerIds: ReadonlySet<string>;
  cap: { mode: 'NEVER_MORE_THAN_OWED' } | { mode: 'PERCENT_OF_OWED'; percentBps: number } | { mode: 'NO_CAP' };
  names: { member: string; institution: string; customers?: ReadonlyMap<string, string> };
}
export interface PledgeRuleViolation { code: string; field: 'amountPaise' | 'tenureDays' | 'lotIds'; message: string; fieldMessage: string }

/** The amount / tenure rules (the institution's card and the member's limits). Pure. */
export function pledgeTermViolations(amountPaise: bigint, tenureDays: number, c: PledgeRuleContext): PledgeRuleViolation[] {
  const t = c.terms;
  const v: PledgeRuleViolation[] = [];
  const { member, institution } = c.names;
  if (amountPaise < BigInt(t.minPerPledgePaise)) v.push({ code: 'BELOW_MIN', field: 'amountPaise', message: 'Below the institution\'s minimum per pledge.', fieldMessage: 'Below the minimum' });
  if (t.maxPerPledgePaise !== null && amountPaise > BigInt(t.maxPerPledgePaise)) v.push({ code: 'ABOVE_MAX', field: 'amountPaise', message: 'Above the institution\'s maximum per pledge.', fieldMessage: 'Above the maximum' });
  if (!t.tenuresDays.includes(tenureDays)) v.push({ code: 'TENURE', field: 'tenureDays', message: `The institution lends for ${t.tenuresDays.join(' / ')} days.`, fieldMessage: 'Choose one of its tenures' });
  if (t.perPersonCapPaise !== null && c.memberOpenWithInstitutionPaise + amountPaise > BigInt(t.perPersonCapPaise)) {
    v.push({ code: 'PER_PERSON_CAP', field: 'amountPaise', message: `${institution} lends at most its per-person cap to ${member}.`, fieldMessage: 'Above the institution\'s per-person cap' });
  }
  if (amountPaise > c.memberHeadroomPaise) v.push({ code: 'MEMBER_LIMIT', field: 'amountPaise', message: `Above ${member}'s total limit.`, fieldMessage: 'Above the member\'s limit' });
  if (amountPaise > c.memberInstitutionHeadroomPaise) v.push({ code: 'MEMBER_INSTITUTION_LIMIT', field: 'amountPaise', message: `Above ${member}'s limit with ${institution}.`, fieldMessage: 'Above the member\'s limit there' });
  return v;
}

/** The gold rules (one branch, customers per pledge, consent, the cap against what customers owe). Pure. */
export function pledgeGoldViolations(amountPaise: bigint, lots: readonly RuleLot[], c: PledgeRuleContext): PledgeRuleViolation[] {
  const v: PledgeRuleViolation[] = [];
  if (lots.length === 0) return [{ code: 'NO_LOTS', field: 'lotIds', message: 'Choose at least one lot.', fieldMessage: 'Choose lots' }];
  if (new Set(lots.map((l) => l.branchId)).size !== 1) v.push({ code: 'ONE_BRANCH', field: 'lotIds', message: 'One pledge takes the gold of one branch.', fieldMessage: 'Choose lots of one branch' });
  const customers = [...new Set(lots.flatMap((l) => (l.customerId ? [l.customerId] : [])))];
  if (customers.length > c.maxCustomersPerPledge) v.push({ code: 'CUSTOMERS', field: 'lotIds', message: `At most ${c.maxCustomersPerPledge} customers' gold in one pledge.`, fieldMessage: 'Fewer customers' });
  if (customers.length === 0) return v;
  if (c.consent === 'NEVER') {
    v.push({ code: 'CONSENT_NEVER', field: 'lotIds', message: 'Customers\' gold is not pledged (Settings: pledge consent). Choose MMGC\'s own stock.', fieldMessage: 'Own stock only' });
    return v;
  }
  if (c.consent === 'SEPARATE_CONSENT') {
    const missing = customers.filter((id) => !c.consentedCustomerIds.has(id));
    if (missing.length) {
      const names = missing.map((id) => c.names.customers?.get(id) ?? 'a customer').join(', ');
      v.push({ code: 'CONSENT_MISSING', field: 'lotIds', message: `No verified pledge consent on file for ${names}.`, fieldMessage: 'Consent needed' });
    }
  }
  if (c.cap.mode !== 'NO_CAP') {
    const owed = lots.reduce((s, l) => s + (l.customerId ? l.owedPaise : 0n), 0n);
    const totalNet = lots.reduce((s, l) => s + BigInt(l.netMg), 0n);
    const customerNet = lots.reduce((s, l) => s + (l.customerId ? BigInt(l.netMg) : 0n), 0n);
    // The part of the amount on customers' gold, by net weight (own stock carries the rest).
    const onCustomers = (amountPaise * customerNet + totalNet - 1n) / totalNet;
    const allowed = c.cap.mode === 'NEVER_MORE_THAN_OWED' ? owed : (owed * BigInt(c.cap.percentBps)) / 10_000n;
    if (onCustomers > allowed) v.push({ code: 'CAP_VS_DUES', field: 'lotIds', message: 'More than the cap against what these customers owe (Settings: pledge cap).', fieldMessage: 'Above the cap on customers\' gold' });
  }
  return v;
}

/** Every rule a pledge must meet (the pledge service and the optimiser both use this). Pure. */
export const pledgeRuleViolations = (amountPaise: bigint, tenureDays: number, lots: readonly RuleLot[], c: PledgeRuleContext): PledgeRuleViolation[] =>
  [...pledgeTermViolations(amountPaise, tenureDays, c), ...pledgeGoldViolations(amountPaise, lots, c)];

// ------------------------------------------------------------------------------------------------ planRaise

export interface OptimiserJewel { netMg: number; purityPpt: number }
export interface OptimiserLot extends RuleLot {
  jewels: OptimiserJewel[];
  /** Latest loan-to-value (bps) of the loan; null for stock or unknown. */
  ltvBps: number | null;
  /** The loan matures within optimiser.rules.closingSoonDays. */
  closingSoon: boolean;
}
export interface OptimiserMember {
  memberId: string; name: string; headroomPaise: bigint;
  /** institutionId → the member's limit left with it. */
  institutionHeadroomPaise: Record<string, bigint>;
  /** institutionId → what the member has open with it. */
  openWithInstitutionPaise: Record<string, bigint>;
}
export interface OptimiserCard {
  institutionBranchId: string; institutionId: string; label: string; preference: 'PREFERRED' | 'NORMAL' | 'AVOID'; terms: RateCardTerms;
}
export interface RaiseInput {
  shortfallPaise: bigint;
  /** How long the money is needed (DV 7.091 tenure, DV 7.089 cost). */
  neededDays: number;
  lots: OptimiserLot[];
  members: OptimiserMember[];
  cards: OptimiserCard[];
  /** purity (ppt) → today's approved MMGC rate per gram (paise). */
  mmgcRatePerGramPaise: Record<number, bigint>;
  context: Omit<PledgeRuleContext, 'memberHeadroomPaise' | 'memberInstitutionHeadroomPaise' | 'memberOpenWithInstitutionPaise' | 'terms' | 'names'>;
  rules: OptimiserRules;
}
export interface PlannedPledge {
  memberId: string; memberName: string; institutionBranchId: string; institution: string; preference: OptimiserCard['preference'];
  lotIds: string[]; lotNos: string[]; amountPaise: bigint; tenureDays: number; rateBpsPerYear: number;
  /** Interest over the days needed (at least the card's minimum days) plus the card's other charges. */
  costPaise: bigint;
  /** What the institution would lend on these lots (its valuation; DV 7.055 estimate where unknown). */
  valuationPaise: bigint;
}
export interface RaisePlan {
  pledges: PlannedPledge[];
  raisedPaise: bigint;
  targetPaise: bigint;
  costPaise: bigint;
  /** Why it ranks where it does (codes the screen turns into words): see RANK_REASONS. */
  reasons: { code: string; value: string }[];
  closingSoonLots: number;
  avoidPledges: number;
}
export type RaiseResult = { ok: true; target: bigint; plans: RaisePlan[] } | { ok: false; target: bigint; blockedBy: string[] };

const div = (a: bigint, b: bigint) => (a + b - 1n) / b;

/** What the institution lends on a lot under its card (per purity, or a share of MMGC's value; DV 7.055 otherwise). */
export function institutionValuation(lot: Pick<OptimiserLot, 'jewels'>, card: Pick<RateCardTerms, 'valuation'>, mmgcRate: Record<number, bigint>, unknownBps: number): bigint {
  let total = 0n;
  for (const j of lot.jewels) {
    const mmgc = ((mmgcRate[j.purityPpt] ?? 0n) * BigInt(j.netMg)) / 1000n;
    if (card.valuation.method === 'PER_GRAM_BY_PURITY') {
      const per = card.valuation.perGramPaise[String(j.purityPpt).padStart(3, '0')];
      total += per !== undefined ? (BigInt(per) * BigInt(j.netMg)) / 1000n : (mmgc * BigInt(unknownBps)) / 10_000n;
    } else {
      total += (mmgc * BigInt(card.valuation.percentBps)) / 10_000n;
    }
  }
  return total;
}

/** DV 7.091: the shortest tenure of the card that covers the need (else its longest). */
export const tenureFor = (tenures: readonly number[], neededDays: number): number => {
  const s = [...tenures].sort((a, b) => a - b);
  return s.find((d) => d >= neededDays) ?? s[s.length - 1]!;
};

/** DV 7.089: interest over the days needed (at least the card's minimum days) plus the card's other charges. */
export function pledgeCost(amountPaise: bigint, terms: Pick<RateCardTerms, 'interest' | 'otherChargesPaise'>, neededDays: number): bigint {
  const days = BigInt(Math.max(neededDays, terms.interest.minimumDays, 1));
  return div(amountPaise * BigInt(terms.interest.rateBpsPerYear) * days, 365n * 10_000n) + BigInt(terms.otherChargesPaise);
}

const lotOrder = (a: OptimiserLot, b: OptimiserLot) =>
  Number(a.closingSoon) - Number(b.closingSoon) || (a.ltvBps ?? 0) - (b.ltvBps ?? 0) || a.lotNo.localeCompare(b.lotNo);

interface Pair { m: OptimiserMember; c: OptimiserCard }

function ruleContext(p: Pair, r: RaiseInput, used: Map<string, bigint>, usedAt: Map<string, bigint>): PledgeRuleContext {
  const k = `${p.m.memberId}|${p.c.institutionId}`;
  return {
    ...r.context,
    memberHeadroomPaise: p.m.headroomPaise - (used.get(p.m.memberId) ?? 0n),
    memberInstitutionHeadroomPaise: (p.m.institutionHeadroomPaise[p.c.institutionId] ?? 0n) - (usedAt.get(k) ?? 0n),
    memberOpenWithInstitutionPaise: (p.m.openWithInstitutionPaise[p.c.institutionId] ?? 0n) + (usedAt.get(k) ?? 0n),
    terms: p.c.terms, names: { member: p.m.name, institution: p.c.label },
  };
}

/** The largest amount ≤ want these lots may carry under every rule (and the institution's valuation), or null. */
function maxAmount(lots: OptimiserLot[], want: bigint, tenure: number, ctx: PledgeRuleContext, valuation: bigint): bigint | null {
  let hi = want < valuation ? want : valuation;
  const ok = (a: bigint) => pledgeRuleViolations(a, tenure, lots, ctx).length === 0;
  if (hi <= 0n) return null;
  if (ok(hi)) return hi;
  const lo0 = BigInt(ctx.terms.minPerPledgePaise) > 0n ? BigInt(ctx.terms.minPerPledgePaise) : 1n;
  if (lo0 > hi || !ok(lo0)) return null;
  // Every amount rule is monotone above the minimum: binary search the largest that passes.
  let lo = lo0;
  while (lo < hi) {
    const mid = (lo + hi + 1n) / 2n;
    if (ok(mid)) lo = mid; else hi = mid - 1n;
  }
  return lo;
}

/** The best single pledge for one member + card on the lots left (exhaustive for ≤ 8 lots of a branch, else greedy). */
function bestPledge(p: Pair, pool: OptimiserLot[], want: bigint, r: RaiseInput, used: Map<string, bigint>, usedAt: Map<string, bigint>): PlannedPledge | null {
  const ctx = ruleContext(p, r, used, usedAt);
  const tenure = tenureFor(p.c.terms.tenuresDays, r.neededDays);
  const val = new Map(pool.map((l) => [l.lotId, institutionValuation(l, p.c.terms, r.mmgcRatePerGramPaise, r.rules.unknownValuationBps)]));
  let best: { lots: OptimiserLot[]; amount: bigint; key: [number, number, number, number] } | null = null;
  const consider = (lots: OptimiserLot[]) => {
    const v = lots.reduce((s, l) => s + val.get(l.lotId)!, 0n);
    const a = maxAmount(lots, want, tenure, ctx, v);
    if (a === null) return;
    // Raise as much as is wanted; then the fewest lots likely to close, fewest lots, lowest LTV.
    const key: [number, number, number, number] = [
      a >= want ? 0 : 1, lots.filter((l) => l.closingSoon).length, lots.length, lots.reduce((s, l) => s + (l.ltvBps ?? 0), 0),
    ];
    const b0 = best as { amount: bigint; key: number[] } | null;
    const better = !b0
      || (a >= want && b0.amount < want)
      || (a >= want && b0.amount >= want && cmpKey(key, b0.key) < 0)
      || (a < want && b0.amount < want && (a > b0.amount || (a === b0.amount && cmpKey(key, b0.key) < 0)));
    if (better) best = { lots, amount: a, key };
  };
  for (const branch of [...new Set(pool.map((l) => l.branchId))].sort()) {
    const lots = pool.filter((l) => l.branchId === branch).sort(lotOrder);
    if (lots.length <= EXHAUSTIVE_LOTS) {
      for (let mask = 1; mask < 1 << lots.length; mask++) consider(lots.filter((_, i) => mask & (1 << i)));
    } else {
      const pick: OptimiserLot[] = [];
      for (const l of lots) {
        pick.push(l);
        consider([...pick]);
        if (best && (best as { amount: bigint }).amount >= want) break;
      }
    }
  }
  if (!best) return null;
  const b = best as { lots: OptimiserLot[]; amount: bigint };
  return {
    memberId: p.m.memberId, memberName: p.m.name, institutionBranchId: p.c.institutionBranchId, institution: p.c.label, preference: p.c.preference,
    lotIds: b.lots.map((l) => l.lotId), lotNos: b.lots.map((l) => l.lotNo), amountPaise: b.amount, tenureDays: tenure,
    rateBpsPerYear: p.c.terms.interest.rateBpsPerYear, costPaise: pledgeCost(b.amount, p.c.terms, r.neededDays),
    valuationPaise: b.lots.reduce((s, l) => s + val.get(l.lotId)!, 0n),
  };
}
/** Up to this many lots of a branch, every combination is tried (beyond, lots are added in order). */
export const EXHAUSTIVE_LOTS = 8;
const cmpKey = (a: readonly number[], b: readonly number[]) => { for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i]! - b[i]!; return 0; };

/** Cost per rupee raised (lower first), for ordering member + card pairs. */
const pairRank = (p: Pair) => [p.c.preference === 'AVOID' ? 1 : 0, p.c.terms.interest.rateBpsPerYear, p.c.preference === 'PREFERRED' ? 0 : 1, p.c.label, p.m.name] as const;
const cmpPair = (a: Pair, b: Pair) => { const x = pairRank(a), y = pairRank(b); for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i]! < y[i]! ? -1 : 1; return 0; };

function buildPlan(first: Pair | null, pairs: Pair[], lots: OptimiserLot[], target: bigint, r: RaiseInput, allowClosingSoon: boolean): RaisePlan | null {
  const used = new Map<string, bigint>();
  const usedAt = new Map<string, bigint>();
  let pool = lots.filter((l) => allowClosingSoon || !l.closingSoon);
  const pledges: PlannedPledge[] = [];
  let raised = 0n;
  for (let n = 0; n < 6 && raised < target && pool.length; n++) {
    const want = target - raised;
    const cands = (n === 0 && first ? [first] : pairs).map((p) => ({ p, x: bestPledge(p, pool, want, r, used, usedAt) })).filter((c) => c.x !== null);
    if (!cands.length) break;
    // Prefer the pledge that covers what is left at the lowest cost; else the one that raises the most.
    cands.sort((a, b) => {
      const ax = a.x!, bx = b.x!;
      const af = ax.amountPaise >= want, bf = bx.amountPaise >= want;
      if (af !== bf) return af ? -1 : 1;
      if (af) return ax.costPaise < bx.costPaise ? -1 : ax.costPaise > bx.costPaise ? 1 : cmpPair(a.p, b.p);
      return ax.amountPaise > bx.amountPaise ? -1 : ax.amountPaise < bx.amountPaise ? 1 : cmpPair(a.p, b.p);
    });
    const { p, x } = cands[0]!;
    pledges.push(x!);
    raised += x!.amountPaise;
    used.set(p.m.memberId, (used.get(p.m.memberId) ?? 0n) + x!.amountPaise);
    const k = `${p.m.memberId}|${p.c.institutionId}`;
    usedAt.set(k, (usedAt.get(k) ?? 0n) + x!.amountPaise);
    pool = pool.filter((l) => !x!.lotIds.includes(l.lotId));
  }
  if (raised < target) return null;
  const closingSoonLots = pledges.reduce((s, pl) => s + pl.lotIds.filter((id) => lots.find((l) => l.lotId === id)!.closingSoon).length, 0);
  const cost = pledges.reduce((s, pl) => s + pl.costPaise, 0n);
  return {
    pledges, raisedPaise: raised, targetPaise: target, costPaise: cost, closingSoonLots, avoidPledges: pledges.filter((pl) => pl.preference === 'AVOID').length,
    reasons: [
      { code: 'COST', value: String(cost) },
      { code: 'CLOSING_SOON', value: String(closingSoonLots) },
      { code: 'PLEDGES', value: String(pledges.length) },
      { code: 'SPREAD', value: `${new Set(pledges.map((x) => x.memberId)).size}/${new Set(pledges.map((x) => x.institutionBranchId)).size}` },
    ],
  };
}

const ltvOf = (p: RaisePlan, lots: OptimiserLot[]) => p.pledges.reduce((s, pl) => s + pl.lotIds.reduce((a, id) => a + (lots.find((l) => l.lotId === id)!.ltvBps ?? 0), 0), 0);
/** DV 7.088: lowest cost → fewest loans likely to close → fewest pledges → no "avoid" institution → spread → low LTV. */
function cmpPlans(a: RaisePlan, b: RaisePlan, lots: OptimiserLot[]): number {
  if (a.costPaise !== b.costPaise) return a.costPaise < b.costPaise ? -1 : 1;
  const spread = (p: RaisePlan) => new Set(p.pledges.map((x) => x.memberId)).size + new Set(p.pledges.map((x) => x.institutionBranchId)).size;
  return a.closingSoonLots - b.closingSoonLots || a.pledges.length - b.pledges.length || a.avoidPledges - b.avoidPledges || spread(b) - spread(a) || ltvOf(a, lots) - ltvOf(b, lots)
    || signature(a).localeCompare(signature(b));
}
const signature = (p: RaisePlan) => p.pledges.map((x) => `${x.memberId}:${x.institutionBranchId}:${[...x.lotIds].sort().join(',')}:${x.amountPaise}`).join('|');

/** The shortfall plus the buffer (DV 7.090), rounded up to the rupee. */
export const raiseTarget = (shortfallPaise: bigint, bufferBps: number): bigint => div(div(shortfallPaise * BigInt(10_000 + bufferBps), 10_000n), 100n) * 100n;

/** The best plan and alternatives to raise the shortfall (+ buffer); or, when nothing fits, why (plain English). Pure. */
export function planRaise(r: RaiseInput): RaiseResult {
  const target = raiseTarget(r.shortfallPaise, r.rules.bufferBps);
  const pairs: Pair[] = r.members.flatMap((m) => r.cards.map((c) => ({ m, c }))).sort(cmpPair);
  if (target <= 0n) return { ok: false, target, blockedBy: ['Nothing to raise.'] };
  if (!r.lots.length) return { ok: false, target, blockedBy: ['No gold can be pledged now (all frozen, pledged, out of MMGC\'s hands or without an open loan).'] };
  if (!r.members.length) return { ok: false, target, blockedBy: ['No active IPM member with a limit left.'] };
  if (!r.cards.length) return { ok: false, target, blockedBy: ['No approved institution with a rate card in force.'] };
  const lots = [...r.lots].sort(lotOrder);
  const plans: RaisePlan[] = [];
  for (const allowSoon of [false, true]) {
    // The best overall, and plans that start with each of the cheapest member + institution pairs (alternatives).
    for (const first of [null, ...pairs.slice(0, 4)]) {
      const p = buildPlan(first, pairs, lots, target, r, allowSoon);
      if (p && !plans.some((q) => signature(q) === signature(p))) plans.push(p);
    }
    if (plans.length) break;
  }
  if (!plans.length) return { ok: false, target, blockedBy: blockers(r, lots, pairs, target) };
  plans.sort((a, b) => cmpPlans(a, b, lots));
  return { ok: true, target, plans: plans.slice(0, r.rules.plansShown) };
}

/** Why nothing fits: the rules that stop the most raise on the gold available (deduplicated, plain English). */
function blockers(r: RaiseInput, lots: OptimiserLot[], pairs: Pair[], target: bigint): string[] {
  const out = new Map<string, string>();
  const totalHeadroom = r.members.reduce((s, m) => s + m.headroomPaise, 0n);
  if (totalHeadroom < target) out.set('HEADROOM', 'The IPM members\' limits left are less than the amount needed.');
  for (const p of pairs) {
    const ctx = ruleContext(p, r, new Map(), new Map());
    const tenure = tenureFor(p.c.terms.tenuresDays, r.neededDays);
    for (const branch of new Set(lots.map((l) => l.branchId))) {
      const bl = lots.filter((l) => l.branchId === branch);
      const val = bl.reduce((s, l) => s + institutionValuation(l, p.c.terms, r.mmgcRatePerGramPaise, r.rules.unknownValuationBps), 0n);
      if (val < target) out.set('VALUE', 'The gold available is worth less to the institutions than the amount needed.');
      for (const v of pledgeRuleViolations(target < val ? target : val, tenure, bl, ctx)) out.set(v.code, v.message);
    }
  }
  return [...out.values()].slice(0, 6);
}

// ------------------------------------------------------------------------------------------------ planReleases

export interface OpenPledgeForRelease {
  pledgeId: string; ref: string; institutionId: string; institution: string;
  principalPaise: bigint; interestOwedPaise: bigint; rateBpsPerYear: number; earlyReleaseChargeBps: number;
  /** Days to the institution's due date (≥ 0). */
  daysToDue: number;
  /** A customer who closes waits for this pledge's gold (DV 7.152). */
  forClosing: boolean;
}
export interface CheaperCard { institutionBranchId: string; institutionId: string; label: string; rateBpsPerYear: number; otherChargesPaise: bigint }
export interface ReleaseRecommendation {
  kind: 'CLOSING_RELEASE' | 'RELEASE' | 'MOVE';
  pledgeId: string; ref: string; institution: string; rateBpsPerYear: number;
  /** What the release costs now (principal + interest owed + early-release charge). */
  cashNeededPaise: bigint;
  /** Saving a month after the early-release charge (and, for a move, the new institution's charges), spread to the due date. */
  monthlySavingPaise: bigint;
  toInstitutionBranchId: string | null; toInstitution: string | null; toRateBpsPerYear: number | null;
}

/** Monthly interest on `principal` at `bps` a year. */
const monthly = (principal: bigint, bps: number) => (principal * BigInt(bps)) / 120_000n;
/** The months left to the due date (at least one): a one-off charge is spread over them. */
const monthsLeft = (days: number) => BigInt(Math.max(1, Math.ceil(days / 30)));

/**
 * With `cashAvailablePaise` to spare: customers' closings first (any saving), then the largest monthly saving after the
 * early-release charge, while the money lasts and the saving is at least the minimum; then moves to a cheaper
 * institution as suggestions (no money needed: the new pledge pays the old one off). Pure; deterministic.
 */
export function planReleases(input: { cashAvailablePaise: bigint; openPledges: OpenPledgeForRelease[]; cheaperCards: CheaperCard[]; rules: OptimiserRules }): ReleaseRecommendation[] {
  const min = BigInt(input.rules.minMonthlySavingPaise);
  let cash = input.cashAvailablePaise;
  const out: ReleaseRecommendation[] = [];
  const charge = (p: OpenPledgeForRelease) => (p.principalPaise * BigInt(p.earlyReleaseChargeBps)) / 10_000n;
  const need = (p: OpenPledgeForRelease) => p.principalPaise + p.interestOwedPaise + charge(p);
  const saving = (p: OpenPledgeForRelease) => monthly(p.principalPaise, p.rateBpsPerYear) - charge(p) / monthsLeft(p.daysToDue);
  const rec = (p: OpenPledgeForRelease, kind: ReleaseRecommendation['kind'], monthlySavingPaise: bigint, to: CheaperCard | null): ReleaseRecommendation => ({
    kind, pledgeId: p.pledgeId, ref: p.ref, institution: p.institution, rateBpsPerYear: p.rateBpsPerYear, cashNeededPaise: kind === 'MOVE' ? 0n : need(p),
    monthlySavingPaise, toInstitutionBranchId: to?.institutionBranchId ?? null, toInstitution: to?.label ?? null, toRateBpsPerYear: to?.rateBpsPerYear ?? null,
  });
  const byRef = (a: OpenPledgeForRelease, b: OpenPledgeForRelease) => a.ref.localeCompare(b.ref);
  for (const p of input.openPledges.filter((x) => x.forClosing).sort(byRef)) {
    if (need(p) > cash) continue;
    cash -= need(p);
    out.push(rec(p, 'CLOSING_RELEASE', saving(p), null));
  }
  const rest = input.openPledges.filter((x) => !x.forClosing).map((p) => ({ p, s: saving(p) }))
    .sort((a, b) => (a.s === b.s ? byRef(a.p, b.p) : a.s > b.s ? -1 : 1));
  for (const { p, s } of rest) {
    if (s < min || need(p) > cash) continue;
    cash -= need(p);
    out.push(rec(p, 'RELEASE', s, null));
  }
  if (input.rules.suggestMoves) {
    const released = new Set(out.map((r) => r.pledgeId));
    for (const { p } of rest) {
      if (released.has(p.pledgeId)) continue;
      let best: { c: CheaperCard; s: bigint } | null = null;
      for (const c of input.cheaperCards) {
        if (c.institutionId === p.institutionId || c.rateBpsPerYear >= p.rateBpsPerYear) continue;
        const s = monthly(p.principalPaise, p.rateBpsPerYear - c.rateBpsPerYear) - (charge(p) + c.otherChargesPaise) / monthsLeft(p.daysToDue);
        if (!best || s > best.s || (s === best.s && c.label < best.c.label)) best = { c, s };
      }
      if (best && best.s >= min) out.push(rec(p, 'MOVE', best.s, best.c));
    }
  }
  return out;
}

export const OPTIMISER_RECOMMENDATION_KINDS = ['CLOSING_RELEASE', 'RELEASE', 'MOVE'] as const;
export const OPTIMISER_RECOMMENDATION_STATUSES = ['OPEN', 'DISMISSED', 'DONE', 'SUPERSEDED'] as const;
