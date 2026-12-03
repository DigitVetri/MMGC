// Owner: 3a track B (Appraisal). Pure valuation maths; replace the bodies, keep the signatures.
import type { BestFitRule, IneligibleReason } from './gold';
import { computeLtvBps } from './ltv';
import { divHalfUp, formatINR } from './money';
import { formatBps } from './percent';
import type { InterestBasis, SchemeConfigV2 } from './scheme-v2';

export { MAX_WEIGHT_MG, parseGramsStrict } from './grams-strict';

/** A purity in the jewels has no APPROVED gold rate for the valuation date (the screen names the latest approved date). */
export class GoldRateMissingError extends Error {
  constructor(public readonly purities: readonly number[]) {
    super(`No approved gold rate for purity ${purities.join(', ')}`);
    this.name = 'GoldRateMissingError';
  }
}

/** One jewel's contribution (net weight at the purity used for valuation). */
export interface JewelMeasure {
  netMg: number;
  /** jewels.purity_ppt (the valuation purity). */
  purityPpt: number;
}

/** An APPROVED gold_rates row for the valuation date. */
export interface ApprovedGoldRate {
  id: string;
  purity: number;
  /** YYYY-MM-DD */
  rateDate: string;
  ratePaisePerGram: bigint;
}

export interface PurityValue {
  purityPpt: number;
  netMg: number;
  goldRateId: string;
  ratePaisePerGram: bigint;
  /** netMg × rate ÷ 1000, rounded half-up to the paisa. */
  valuePaise: bigint;
}

export interface GoldValuation {
  rateDate: string;
  byPurity: PurityValue[];
  totalNetMg: number;
  metalValuePaise: bigint;
}

/**
 * Metal value at the approved rate per purity. Throws GoldRateMissingError (track B defines it in this file) when a
 * purity in `jewels` has no approved rate in `rates` — the caller shows "today's rate isn't approved" with the latest
 * approved date. All rates must share one rateDate.
 */
export function valueGold(jewels: readonly JewelMeasure[], rates: readonly ApprovedGoldRate[]): GoldValuation {
  if (jewels.length === 0) throw new RangeError('Add at least one jewel before valuing the gold');
  const byPurityMg = new Map<number, number>();
  for (const j of jewels) {
    if (!Number.isSafeInteger(j.netMg) || j.netMg <= 0) throw new RangeError('Net weight must be a whole number of mg, more than 0');
    if (!Number.isInteger(j.purityPpt) || j.purityPpt < 1 || j.purityPpt > 999) throw new RangeError('Purity must be 1 to 999 parts per thousand');
    const total = (byPurityMg.get(j.purityPpt) ?? 0) + j.netMg;
    if (!Number.isSafeInteger(total)) throw new RangeError('Total weight is too large');
    byPurityMg.set(j.purityPpt, total);
  }
  const dates = new Set(rates.map((r) => r.rateDate));
  if (dates.size > 1) throw new RangeError('All gold rates of one valuation must be of the same date');
  const rateOf = new Map<number, ApprovedGoldRate>();
  for (const r of rates) {
    if (rateOf.has(r.purity)) throw new RangeError(`Two gold rates were given for purity ${r.purity}`);
    if (r.ratePaisePerGram <= 0n) throw new RangeError('A gold rate must be more than 0');
    rateOf.set(r.purity, r);
  }
  // Highest purity first (999, 916, 750 …): the order the slip and the screen show.
  const purities = [...byPurityMg.keys()].sort((a, b) => b - a);
  const missing = purities.filter((p) => !rateOf.has(p));
  if (missing.length) throw new GoldRateMissingError(missing);
  const byPurity: PurityValue[] = purities.map((p) => {
    const r = rateOf.get(p)!;
    const netMg = byPurityMg.get(p)!;
    return { purityPpt: p, netMg, goldRateId: r.id, ratePaisePerGram: r.ratePaisePerGram, valuePaise: divHalfUp(BigInt(netMg) * r.ratePaisePerGram, 1000n) };
  });
  return {
    rateDate: rates[0]!.rateDate,
    byPurity,
    totalNetMg: byPurity.reduce((a, p) => a + p.netMg, 0),
    metalValuePaise: byPurity.reduce((a, p) => a + p.valuePaise, 0n),
  };
}

/** A scheme version offered for eligibility (active schemes only; config read with parseStoredSchemeConfig). */
export interface SchemeCandidate {
  schemeId: string;
  schemeVersion: number;
  code: string;
  name: string;
  active: boolean;
  /** False when parseStoredSchemeConfig listed assumed fields (v1 upgraded and not yet re-saved). */
  bookable: boolean;
  config: SchemeConfigV2;
}

export interface SchemeEligibility {
  schemeId: string;
  schemeVersion: number;
  code: string;
  name: string;
  eligible: boolean;
  reasons: IneligibleReason[];
  /**
   * min(Σ netMg × loanPerGram[purity], metal value × maxLtv, maxAmount); 0 when not eligible. This formula is as
   * implemented and documented, not confirmed by MMGC (open question in docs/decisions-2026-11-28-later-stages.md).
   */
  eligiblePaise: bigint;
  ltvBps: number | null;
  maxLtvBps: number | null;
  rateBps: number;
  interestBasis: InterestBasis;
}

/** Eligible amount + LTV under every candidate scheme (PDF §7.1: "the eligible amount under every active scheme"). */
export function eligibilityForSchemes(
  valuation: GoldValuation,
  _jewels: readonly JewelMeasure[],
  schemes: readonly SchemeCandidate[],
): SchemeEligibility[] {
  // The per-purity net weights come from the valuation (valueGold already grouped the jewels), so both always agree.
  const metal = valuation.metalValuePaise;
  return [...schemes]
    .sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : a.schemeVersion - b.schemeVersion))
    .map((s) => {
      const c = s.config;
      const reasons: IneligibleReason[] = [];
      let amount = 0n;
      if (!s.active) reasons.push('SCHEME_INACTIVE');
      else if (!s.bookable) reasons.push('NOT_BOOKABLE');
      else if (c.maxLtvBps === null || Object.keys(c.loanPerGramPaise).length === 0) reasons.push('WRONG_LOAN_TYPE');
      else {
        const perGram = valuation.byPurity.map((p) => c.loanPerGramPaise[String(p.purityPpt).padStart(3, '0')]);
        if (perGram.some((v) => v === undefined)) reasons.push('NO_RATE_FOR_PURITY');
        else {
          // Floored to the paisa: the offer never exceeds what the scheme allows.
          const byWeight = valuation.byPurity.reduce((a, p, i) => a + BigInt(p.netMg) * BigInt(perGram[i]!), 0n) / 1000n;
          const byLtv = (metal * BigInt(c.maxLtvBps)) / 10_000n;
          let cap = byWeight < byLtv ? byWeight : byLtv;
          if (c.maxAmountPaise !== null && BigInt(c.maxAmountPaise) < cap) cap = BigInt(c.maxAmountPaise);
          // No minimum set still needs a positive amount.
          const min = c.minAmountPaise !== null && BigInt(c.minAmountPaise) > 1n ? BigInt(c.minAmountPaise) : 1n;
          if (cap < min) reasons.push('BELOW_MIN_AMOUNT');
          else amount = cap;
        }
      }
      return {
        schemeId: s.schemeId, schemeVersion: s.schemeVersion, code: s.code, name: s.name,
        eligible: reasons.length === 0, reasons, eligiblePaise: amount,
        ltvBps: computeLtvBps(amount, metal), maxLtvBps: c.maxLtvBps, rateBps: c.rateBps, interestBasis: c.interestBasis,
      };
    });
}

export interface BestFit {
  schemeId: string;
  schemeVersion: number;
  /** i18n `appraisal.bestFit.<code>` + params, e.g. { code: 'HIGHEST_ELIGIBLE_AMOUNT', params: { amount: '₹1,20,000' } }. */
  reason: { code: BestFitRule; params: Record<string, string | number> };
}

/**
 * The recommended scheme among the eligible ones by `rule` (setting appraisal.bestFitRule — the caller does not call
 * this while the setting is unset, and stores bestFit null), with its reason; null when none is eligible (or, for
 * HIGHEST_AMOUNT_WITHIN_SAFE_BAND, none stays below `safeBelowBps` = the first limit of ltv.bands). Ties: the lower scheme code.
 * HIGHEST_AMOUNT_WITHIN_SAFE_BAND is exactly: the highest eligible amount among the schemes whose LTV at that (maximum)
 * eligible amount is below the safe band. It never lowers an amount to fit the band (that would be a money rule).
 */
export function bestFit(eligibility: readonly SchemeEligibility[], rule: BestFitRule, ctx: { safeBelowBps: number }): BestFit | null {
  const byCode = (a: SchemeEligibility, b: SchemeEligibility) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0);
  const higherAmount = (a: SchemeEligibility, b: SchemeEligibility) =>
    a.eligiblePaise > b.eligiblePaise ? -1 : a.eligiblePaise < b.eligiblePaise ? 1 : byCode(a, b);
  let pool = eligibility.filter((e) => e.eligible && e.eligiblePaise > 0n);
  if (rule === 'HIGHEST_AMOUNT_WITHIN_SAFE_BAND') pool = pool.filter((e) => e.ltvBps !== null && e.ltvBps < ctx.safeBelowBps);
  if (pool.length === 0) return null;
  const fit = (e: SchemeEligibility, params: Record<string, string | number>): BestFit =>
    ({ schemeId: e.schemeId, schemeVersion: e.schemeVersion, reason: { code: rule, params } });
  switch (rule) {
    case 'HIGHEST_ELIGIBLE_AMOUNT': {
      const e = [...pool].sort(higherAmount)[0]!;
      return fit(e, { amount: formatINR(e.eligiblePaise) });
    }
    case 'LOWEST_RATE': {
      // Yearly-equivalent rate in bps (monthly × 12) so monthly and yearly schemes compare; ties → the lower code.
      const yearly = (e: SchemeEligibility) => (e.interestBasis === 'MONTHLY_RATE' ? e.rateBps * 12 : e.rateBps);
      const e = [...pool].sort((a, b) => yearly(a) - yearly(b) || byCode(a, b))[0]!;
      return fit(e, { rate: formatBps(e.rateBps), per: e.interestBasis === 'MONTHLY_RATE' ? 'month' : 'year' });
    }
    case 'HIGHEST_AMOUNT_WITHIN_SAFE_BAND': {
      const e = [...pool].sort(higherAmount)[0]!;
      return fit(e, { amount: formatINR(e.eligiblePaise), ltv: formatBps(e.ltvBps!) });
    }
  }
}
