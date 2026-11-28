// Owner: 3a track B (Appraisal). Pure valuation maths; replace the bodies, keep the signatures.
import type { IneligibleReason } from './gold';
import { notImplemented3a } from './not-implemented';
import type { SchemeConfigV2 } from './scheme-v2';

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
export function valueGold(_jewels: readonly JewelMeasure[], _rates: readonly ApprovedGoldRate[]): GoldValuation {
  return notImplemented3a('B', 'valueGold');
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
  /** min(Σ netMg × loanPerGram[purity], metal value × maxLtv, maxAmount); 0 when not eligible. */
  eligiblePaise: bigint;
  ltvBps: number | null;
  maxLtvBps: number | null;
}

/** Eligible amount + LTV under every candidate scheme (PDF §7.1: "the eligible amount under every active scheme"). */
export function eligibilityForSchemes(
  _valuation: GoldValuation,
  _jewels: readonly JewelMeasure[],
  _schemes: readonly SchemeCandidate[],
): SchemeEligibility[] {
  return notImplemented3a('B', 'eligibilityForSchemes');
}

export interface BestFit {
  schemeId: string;
  schemeVersion: number;
  /** i18n `appraisal.bestFit.<code>` + params, e.g. { code: 'HIGHEST_ELIGIBLE', params: { amount: '₹1,20,000' } }. */
  reason: { code: string; params: Record<string, string | number> };
}

/** The recommended scheme among the eligible ones, with its reason; null when none is eligible. */
export function bestFit(_eligibility: readonly SchemeEligibility[]): BestFit | null {
  return notImplemented3a('B', 'bestFit');
}
