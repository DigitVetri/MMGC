// Stage 3a final review I3: what the approver of a gold-loan request sees on the Approvals panel (PDF §7.1 "the case
// goes to approval with a one-screen summary"). Read from the appraisal's snapshots frozen at completion — the figures
// the request was checked against at submit.
import { appraisals, eq, type DbOrTx } from '@mmgc/db';
import {
  appraisalEligibilitySchema, appraisalValuationSchema, computeLtvBps, isUuid, type AppraisalEligibilitySnapshot, type AppraisalValuationSnapshot,
  type GoldLoanRequestData,
} from '@mmgc/domain';
import { assertCan, can, type Actor } from '@mmgc/platform';

export interface GoldLoanApprovalFigures {
  /** The chosen scheme version as offered on the appraisal (null when the appraisal did not offer it). */
  scheme: { code: string; name: string; version: number; rateBps: number; interestBasis: 'MONTHLY_RATE' | 'ANNUAL_RATE'; maxLtvBps: number | null } | null;
  /** YES / NO against the appraisal's recommendation; NONE when there was none (appraisal.bestFitRule not set then). */
  recommended: 'YES' | 'NO' | 'NONE';
  netMg: number | null;
  metalValuePaise: string | null;
  rateDate: string | null;
  /** LTV at the requested amount against the metal value, bps (null without a metal value). */
  ltvBps: number | null;
}

/** Pure: the summary figures from the request data and the appraisal's snapshots (either may be missing). */
export function goldLoanApprovalFigures(
  d: GoldLoanRequestData, valuation: AppraisalValuationSnapshot | null, eligibility: AppraisalEligibilitySnapshot | null,
): GoldLoanApprovalFigures {
  const o = eligibility?.schemes.find((s) => s.schemeId === d.schemeId && s.schemeVersion === d.schemeVersion) ?? null;
  const best = eligibility?.bestFit ?? null;
  const metal = valuation ? BigInt(valuation.metalValuePaise) : null;
  return {
    scheme: o ? { code: o.code, name: o.name, version: o.schemeVersion, rateBps: o.rateBps, interestBasis: o.interestBasis, maxLtvBps: o.maxLtvBps } : null,
    recommended: best === null ? 'NONE' : best.schemeId === d.schemeId && best.schemeVersion === d.schemeVersion ? 'YES' : 'NO',
    netMg: valuation?.totalNetMg ?? null,
    metalValuePaise: valuation?.metalValuePaise ?? null,
    rateDate: valuation?.rateDate ?? null,
    ltvBps: metal === null ? null : computeLtvBps(BigInt(d.amountPaise), metal),
  };
}

/** requests.view: the summary figures for a gold-loan request on `appraisalId` (in the actor's scope; null outside it). */
export async function goldLoanApprovalSummary(db: DbOrTx, actor: Actor, appraisalId: string | null, d: GoldLoanRequestData): Promise<GoldLoanApprovalFigures> {
  assertCan(actor, 'requests.view');
  let valuation: AppraisalValuationSnapshot | null = null;
  let eligibility: AppraisalEligibilitySnapshot | null = null;
  if (appraisalId && isUuid(appraisalId)) {
    const [a] = await db.select({ branchId: appraisals.branchId, valuation: appraisals.valuation, eligibility: appraisals.eligibility })
      .from(appraisals).where(eq(appraisals.id, appraisalId));
    if (a && can(actor, 'requests.view', { branchId: a.branchId })) {
      const v = appraisalValuationSchema.safeParse(a.valuation);
      const e = appraisalEligibilitySchema.safeParse(a.eligibility);
      valuation = v.success ? v.data : null;
      eligibility = e.success ? e.data : null;
    }
  }
  return goldLoanApprovalFigures(d, valuation, eligibility);
}
