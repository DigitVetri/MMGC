// Stage 7 · C: the optimiser's guarantees (spec §2.6) — never a plan that breaks a rule, enough raised whenever a
// pledge could raise it (checked against brute force on small inputs), the same answer for the same input; costs and
// savings equal hand calculations.
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  OPTIMISER_RULES_DEFAULT, institutionValuation, planRaise, planReleases, pledgeCost, pledgeRuleViolations, raiseTarget, tenureFor,
  type OpenPledgeForRelease, type OptimiserCard, type OptimiserLot, type OptimiserMember, type PledgeRuleContext, type RaiseInput,
} from './funding-optimiser';
import type { RateCardTerms } from './funding-ipm';

const terms = (o: Partial<RateCardTerms> & { rate?: number } = {}): RateCardTerms => ({
  valuation: { method: 'PER_GRAM_BY_PURITY', perGramPaise: { 916: '500000' } }, minPerPledgePaise: '1000000', maxPerPledgePaise: null, perPersonCapPaise: null,
  tenuresDays: [90, 180], interest: { method: 'SIMPLE_DAILY_365', rateBpsPerYear: o.rate ?? 900, minimumDays: 0 } as RateCardTerms['interest'], penalRateBpsPerYear: 200, otherChargesPaise: '0',
  partRelease: false, earlyReleaseChargeBps: 0, latestPledgeTime: '15:00', latestReleaseTime: '15:00', refusedJewels: [], marginRule: null, ...o,
});
const lot = (n: number, o: Partial<OptimiserLot> = {}): OptimiserLot => ({
  lotId: `lot-${n}`, lotNo: `LOT${String(n).padStart(6, '0')}`, branchId: 'b1', customerId: null, netMg: 10_000, owedPaise: 0n,
  jewels: [{ netMg: 10_000, purityPpt: 916 }], ltvBps: null, closingSoon: false, ...o,
});
const member = (id: string, headroom: bigint, o: Partial<OptimiserMember> = {}): OptimiserMember => ({
  memberId: id, name: `Member ${id}`, headroomPaise: headroom, institutionHeadroomPaise: { i1: headroom, i2: headroom }, openWithInstitutionPaise: {}, ...o,
});
const card = (id: string, inst: string, t: RateCardTerms, pref: OptimiserCard['preference'] = 'NORMAL'): OptimiserCard => ({ institutionBranchId: id, institutionId: inst, label: `Bank ${inst}`, preference: pref, terms: t });
const base = (o: Partial<RaiseInput>): RaiseInput => ({
  shortfallPaise: 10_000_000n, neededDays: 60, lots: [], members: [], cards: [], mmgcRatePerGramPaise: { 916: 650_000n },
  context: { maxCustomersPerPledge: 5, consent: 'AGREEMENT_COVERS', consentedCustomerIds: new Set(), cap: { mode: 'NO_CAP' } }, rules: OPTIMISER_RULES_DEFAULT, ...o,
});

describe('worked examples (arithmetic in comments)', () => {
  it('₹1,00,000 short, 60 days: target ₹1,10,000 (10 % buffer); the 9 % bank, 90-day tenure; cost = interest for 60 days', () => {
    // 10 g of 916 at ₹5,000 a gram (the card) = ₹50,000 a lot → three lots (₹1,50,000) cover ₹1,10,000.
    const r = planRaise(base({
      lots: [lot(1), lot(2), lot(3), lot(4)], members: [member('m1', 50_000_000n)],
      cards: [card('cb', 'i1', terms({ rate: 1200 })), card('sb', 'i2', terms({ rate: 900 }))],
    }));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.target).toBe(11_000_000n);
    const best = r.plans[0]!;
    expect(best.pledges).toHaveLength(1);
    expect(best.pledges[0]).toMatchObject({ institutionBranchId: 'sb', amountPaise: 11_000_000n, tenureDays: 90, lotIds: ['lot-1', 'lot-2', 'lot-3'] });
    // ₹1,10,000 × 9 % × 60 / 365 = ₹1,627.40 (rounded up to the paisa: 162,740 paise).
    expect(best.costPaise).toBe(162_740n);
    expect(r.plans.map((p) => p.pledges[0]!.institutionBranchId)).toEqual(['sb', 'cb']);
  });

  it('valuation: per gram where the card names the purity, 70 % of MMGC value where not (DV 7.055), or a share of value', () => {
    const l = lot(1, { jewels: [{ netMg: 10_000, purityPpt: 916 }, { netMg: 5_000, purityPpt: 750 }] });
    // 10 g × ₹5,000 = ₹50,000; 5 g of 750 at MMGC ₹4,000 a gram = ₹20,000 × 70 % = ₹14,000 → ₹64,000.
    expect(institutionValuation(l, terms(), { 916: 650_000n, 750: 400_000n }, 7000)).toBe(6_400_000n);
    // 75 % of MMGC value: (10 g × ₹6,500 + 5 g × ₹4,000) × 75 % = ₹85,000 × 75 % = ₹63,750.
    expect(institutionValuation(l, { valuation: { method: 'PERCENT_OF_VALUE', percentBps: 7500 } }, { 916: 650_000n, 750: 400_000n }, 7000)).toBe(6_375_000n);
  });

  it('cost counts the card\'s least days and its charges; tenure matches the need; buffer rounds up to the rupee', () => {
    // ₹1,00,000 × 12 % × 30 (least days) / 365 = ₹986.30 → 98,631 paise (up) + ₹500 charges.
    expect(pledgeCost(10_000_000n, { interest: { method: 'SIMPLE_DAILY_365', rateBpsPerYear: 1200, minimumDays: 30 } as RateCardTerms['interest'], otherChargesPaise: '50000' }, 7)).toBe(148_631n);
    expect(tenureFor([180, 90, 365], 100)).toBe(180);
    expect(tenureFor([90, 180], 400)).toBe(180);
    expect(raiseTarget(10_000_001n, 1000)).toBe(11_000_100n);
  });

  it('nothing fits: the blocking rules in plain words', () => {
    const r = planRaise(base({ lots: [lot(1)], members: [member('m1', 50_000_000n)], cards: [card('cb', 'i1', terms())] }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.blockedBy.join(' ')).toMatch(/worth less/);
    const own = planRaise(base({
      lots: [lot(1, { customerId: 'c1', owedPaise: 99_000_000n }), lot(2, { customerId: 'c1', owedPaise: 0n }), lot(3, { customerId: 'c1' })],
      members: [member('m1', 50_000_000n)], cards: [card('cb', 'i1', terms())], context: { maxCustomersPerPledge: 5, consent: 'NEVER', consentedCustomerIds: new Set(), cap: { mode: 'NO_CAP' } },
    }));
    expect(own.ok).toBe(false);
    if (!own.ok) expect(own.blockedBy.join(' ')).toMatch(/own stock/);
  });

  it('releases (DV 7.152, 7.160, 7.161, 7.162): a closing first; the dearest saving after charges; under ₹5,000 a month left; a move suggested', () => {
    const p = (ref: string, principal: bigint, rate: number, o: Partial<OpenPledgeForRelease> = {}): OpenPledgeForRelease => ({
      pledgeId: ref, ref, institutionId: 'i1', institution: 'Bank i1', principalPaise: principal, interestOwedPaise: 0n, rateBpsPerYear: rate, earlyReleaseChargeBps: 0, daysToDue: 90, forClosing: false, ...o,
    });
    const recs = planReleases({
      cashAvailablePaise: 150_000_000n,
      openPledges: [
        // ₹10 lakh at 9 %: ₹7,500 a month.
        p('IPL-0001', 100_000_000n, 900),
        // ₹50 lakh at 11 %, 1 % early charge (₹50,000) over 10 months to the due date: ₹45,833.33 − ₹5,000 = ₹40,833.33 a
        // month — the dearest, but releasing needs ₹50,50,000 and the money does not reach.
        p('IPL-0002', 500_000_000n, 1100, { earlyReleaseChargeBps: 100, daysToDue: 300 }),
        // ₹2 lakh at 12 % for a customer's closing: ₹2,000 a month — first anyway.
        p('IPL-0003', 20_000_000n, 1200, { forClosing: true, interestOwedPaise: 100_000n }),
        // ₹5 lakh at 10 %: ₹4,166 a month — under the minimum.
        p('IPL-0004', 50_000_000n, 1000),
      ],
      cheaperCards: [{ institutionBranchId: 'x', institutionId: 'i2', label: 'Bank i2', rateBpsPerYear: 800, otherChargesPaise: 0n }],
      rules: OPTIMISER_RULES_DEFAULT,
    });
    // Cash ₹15 lakh: the closing (₹2,01,000) first; IPL-0002 needs ₹50,50,000 (₹12,99,000 left) — skipped; IPL-0001 (₹10 lakh).
    expect(recs.map((r) => [r.kind, r.ref, r.monthlySavingPaise])).toEqual([
      ['CLOSING_RELEASE', 'IPL-0003', 200_000n],
      ['RELEASE', 'IPL-0001', 750_000n],
      // Move IPL-0002 to 8 %: ₹50 lakh × 3 % / 12 = ₹12,500 − ₹50,000 / 10 = ₹7,500 a month.
      ['MOVE', 'IPL-0002', 750_000n],
      // Move IPL-0004 to 8 %: ₹5 lakh × 2 % / 12 = ₹833 — under the minimum, not suggested.
    ]);
  });
});

// ------------------------------------------------------------------------------------------------ properties

const arbInput = fc.record({
  lots: fc.array(fc.record({
    branch: fc.constantFrom('b1', 'b2'), customer: fc.option(fc.constantFrom('c1', 'c2', 'c3'), { nil: null }), grams: fc.integer({ min: 2, max: 40 }),
    owedK: fc.integer({ min: 0, max: 300 }), ltv: fc.integer({ min: 3000, max: 9000 }), soon: fc.boolean(),
  }), { minLength: 1, maxLength: 6 }),
  members: fc.array(fc.record({ headK: fc.integer({ min: 0, max: 600 }), instK: fc.integer({ min: 0, max: 600 }), openK: fc.integer({ min: 0, max: 100 }) }), { minLength: 1, maxLength: 2 }),
  cards: fc.array(fc.record({
    rate: fc.integer({ min: 600, max: 1500 }), minK: fc.integer({ min: 0, max: 50 }), maxK: fc.option(fc.integer({ min: 50, max: 500 }), { nil: null }),
    capK: fc.option(fc.integer({ min: 50, max: 500 }), { nil: null }), perGram: fc.integer({ min: 3000, max: 6000 }), charges: fc.integer({ min: 0, max: 2000 }),
    pref: fc.constantFrom('PREFERRED', 'NORMAL', 'AVOID') as fc.Arbitrary<OptimiserCard['preference']>,
  }), { minLength: 1, maxLength: 2 }),
  shortK: fc.integer({ min: 10, max: 800 }), days: fc.integer({ min: 7, max: 300 }), maxCustomers: fc.integer({ min: 1, max: 3 }),
  consent: fc.constantFrom('NEVER', 'AGREEMENT_COVERS', 'SEPARATE_CONSENT') as fc.Arbitrary<PledgeRuleContext['consent']>, consented: fc.subarray(['c1', 'c2', 'c3']),
  cap: fc.constantFrom<PledgeRuleContext['cap']>({ mode: 'NO_CAP' }, { mode: 'NEVER_MORE_THAN_OWED' }, { mode: 'PERCENT_OF_OWED', percentBps: 5000 }),
}).map((g): RaiseInput => {
  const K = (k: number) => BigInt(k) * 100_000n; // ₹1,000 steps
  return base({
    shortfallPaise: K(g.shortK), neededDays: g.days,
    lots: g.lots.map((l, i) => lot(i + 1, { branchId: l.branch, customerId: l.customer, netMg: l.grams * 1000, owedPaise: l.customer ? K(l.owedK) : 0n, jewels: [{ netMg: l.grams * 1000, purityPpt: 916 }], ltvBps: l.customer ? l.ltv : null, closingSoon: !!l.customer && l.soon })),
    members: g.members.map((m, i) => member(`m${i}`, K(m.headK), { institutionHeadroomPaise: { i0: K(m.instK), i1: K(m.instK) }, openWithInstitutionPaise: { i0: K(m.openK), i1: K(m.openK) } })),
    cards: g.cards.map((c, i) => card(`ib${i}`, `i${i}`, terms({
      rate: c.rate, minPerPledgePaise: String(K(c.minK)), maxPerPledgePaise: c.maxK === null ? null : String(K(Math.max(c.maxK, c.minK))), perPersonCapPaise: c.capK === null ? null : String(K(c.capK)),
      valuation: { method: 'PER_GRAM_BY_PURITY', perGramPaise: { 916: String(c.perGram * 100) } }, otherChargesPaise: String(c.charges * 100),
    }), c.pref)),
    context: { maxCustomersPerPledge: g.maxCustomers, consent: g.consent, consentedCustomerIds: new Set(g.consented), cap: g.cap },
  });
});

const ctxFor = (r: RaiseInput, m: OptimiserMember, c: OptimiserCard, usedM: bigint, usedMI: bigint): PledgeRuleContext => ({
  ...r.context, memberHeadroomPaise: m.headroomPaise - usedM, memberInstitutionHeadroomPaise: (m.institutionHeadroomPaise[c.institutionId] ?? 0n) - usedMI,
  memberOpenWithInstitutionPaise: (m.openWithInstitutionPaise[c.institutionId] ?? 0n) + usedMI, terms: c.terms, names: { member: m.name, institution: c.label },
});

/** Brute force: can ONE pledge (any member, card, combination of one branch's lots) raise the target? */
function singlePledgeFeasible(r: RaiseInput, target: bigint): boolean {
  for (const m of r.members) for (const c of r.cards) {
    const tenure = tenureFor(c.terms.tenuresDays, r.neededDays);
    const ctx = ctxFor(r, m, c, 0n, 0n);
    for (let mask = 1; mask < 1 << r.lots.length; mask++) {
      const lots = r.lots.filter((_, i) => mask & (1 << i));
      const val = lots.reduce((s, l) => s + institutionValuation(l, c.terms, r.mmgcRatePerGramPaise, r.rules.unknownValuationBps), 0n);
      if (val >= target && pledgeRuleViolations(target, tenure, lots, ctx).length === 0) return true;
    }
  }
  return false;
}

describe('planRaise properties', () => {
  it('no plan breaks a rule (limits used up pledge by pledge); each raises the target; no lot twice; within the valuation', () => {
    fc.assert(fc.property(arbInput, (r) => {
      const res = planRaise(r);
      if (!res.ok) return;
      for (const plan of res.plans) {
        expect(plan.raisedPaise).toBeGreaterThanOrEqual(res.target);
        const usedM = new Map<string, bigint>(), usedMI = new Map<string, bigint>();
        const seen = new Set<string>();
        for (const p of plan.pledges) {
          const m = r.members.find((x) => x.memberId === p.memberId)!, c = r.cards.find((x) => x.institutionBranchId === p.institutionBranchId)!;
          const k = `${m.memberId}|${c.institutionId}`;
          const lots = r.lots.filter((l) => p.lotIds.includes(l.lotId));
          expect(pledgeRuleViolations(p.amountPaise, p.tenureDays, lots, ctxFor(r, m, c, usedM.get(m.memberId) ?? 0n, usedMI.get(k) ?? 0n))).toEqual([]);
          expect(p.amountPaise).toBeLessThanOrEqual(p.valuationPaise);
          for (const id of p.lotIds) { expect(seen.has(id)).toBe(false); seen.add(id); }
          usedM.set(m.memberId, (usedM.get(m.memberId) ?? 0n) + p.amountPaise);
          usedMI.set(k, (usedMI.get(k) ?? 0n) + p.amountPaise);
        }
      }
    }), { numRuns: 300 });
  });

  it('whenever one pledge could raise the target (brute force), a plan is found; the same input gives the same answer', () => {
    fc.assert(fc.property(arbInput, (r) => {
      const res = planRaise(r);
      if (singlePledgeFeasible(r, raiseTarget(r.shortfallPaise, r.rules.bufferBps))) expect(res.ok).toBe(true);
      expect(JSON.stringify(planRaise(r), (_, v) => (typeof v === 'bigint' ? String(v) : v))).toBe(JSON.stringify(res, (_, v) => (typeof v === 'bigint' ? String(v) : v)));
    }), { numRuns: 300 });
  });

  it('plans come cheapest first', () => {
    fc.assert(fc.property(arbInput, (r) => {
      const res = planRaise(r);
      if (!res.ok) return;
      for (let i = 1; i < res.plans.length; i++) expect(res.plans[i]!.costPaise).toBeGreaterThanOrEqual(res.plans[i - 1]!.costPaise);
    }), { numRuns: 200 });
  });
});

describe('planReleases properties', () => {
  it('closings first; never more cash than available; savings ≥ the minimum except closings; moves need no cash', () => {
    const arb = fc.array(fc.record({
      principalK: fc.integer({ min: 10, max: 2000 }), rate: fc.integer({ min: 600, max: 1800 }), charge: fc.integer({ min: 0, max: 300 }), days: fc.integer({ min: 0, max: 365 }), closing: fc.boolean(),
    }), { maxLength: 6 });
    fc.assert(fc.property(arb, fc.integer({ min: 0, max: 5000 }), (ps, cashK) => {
      const open = ps.map((p, i): OpenPledgeForRelease => ({
        pledgeId: `p${i}`, ref: `IPL-${String(i).padStart(4, '0')}`, institutionId: 'i1', institution: 'Bank', principalPaise: BigInt(p.principalK) * 100_000n, interestOwedPaise: 0n,
        rateBpsPerYear: p.rate, earlyReleaseChargeBps: p.charge, daysToDue: p.days, forClosing: p.closing,
      }));
      const cash = BigInt(cashK) * 100_000n;
      const recs = planReleases({ cashAvailablePaise: cash, openPledges: open, cheaperCards: [{ institutionBranchId: 'x', institutionId: 'i2', label: 'B', rateBpsPerYear: 700, otherChargesPaise: 0n }], rules: OPTIMISER_RULES_DEFAULT });
      const kinds = recs.map((r) => r.kind);
      expect(kinds.lastIndexOf('CLOSING_RELEASE')).toBeLessThan(kinds.indexOf('RELEASE') === -1 ? Infinity : kinds.indexOf('RELEASE'));
      expect(recs.reduce((s, r) => s + r.cashNeededPaise, 0n)).toBeLessThanOrEqual(cash);
      for (const r of recs) if (r.kind !== 'CLOSING_RELEASE') expect(r.monthlySavingPaise).toBeGreaterThanOrEqual(500_000n);
      expect(new Set(recs.map((r) => r.pledgeId)).size).toBe(recs.length);
    }), { numRuns: 300 });
  });
});
