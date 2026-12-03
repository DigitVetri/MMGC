// Stage 5 · A — the estimate (spec §4.3): the receipts' gross × count % − stones, valued at the day's approved rate at the
// purity basis (domain takeoverEstimate → 3a valueGold), then 3a eligibilityForSchemes under every active scheme, capped
// by takeover.loanTerms; the money at risk (Σ closing + charges + buffer) and the funding snapshot (show only, DV 5.068).
// A submitted case uses its settings snapshot; a draft uses the live settings (unset → the setting's message).
import { asc, eq, takeoverLenderLoans, takeovers, type DbOrTx } from '@mmgc/db';
import {
  GoldRateMissingError, eligibilityForSchemes, moneyAtRiskAmount, takeoverEstimate, takeoverSettingsSnapshotSchema, todayIST,
  type TakeoverEstimate, type TakeoverEstimateSetting, type TakeoverLineFigures, type takeoverLoanTermsSettingSchema,
} from '@mmgc/domain';
import { approvedGoldRatesOn, fundingSnapshot, schemeCandidates } from '@mmgc/lending';
import { NotFoundError, SettingNotSetError, assertCan, can, type Actor } from '@mmgc/platform';
import { requireTakeoverSetting } from './settings';
import type { EstimateView, SettingMissing } from './types';

/** The lines' figures, or null while any line lacks its gross weight or closing amount. */
export async function lineFigures(db: DbOrTx, takeoverId: string): Promise<TakeoverLineFigures[] | null> {
  const rows = await db.select({
    grossMg: takeoverLenderLoans.grossMg, closingPaise: takeoverLenderLoans.closingPaise,
    lenderChargesPaise: takeoverLenderLoans.lenderChargesPaise, bufferPaise: takeoverLenderLoans.bufferPaise,
  }).from(takeoverLenderLoans).where(eq(takeoverLenderLoans.takeoverId, takeoverId)).orderBy(asc(takeoverLenderLoans.lineNo));
  if (rows.length === 0 || rows.some((r) => r.grossMg === null || r.closingPaise === null)) return null;
  return rows.map((r) => ({ grossMg: r.grossMg!, closingPaise: r.closingPaise!, lenderChargesPaise: r.lenderChargesPaise, bufferPaise: r.bufferPaise }));
}

/** The estimate of these lines on `day` (approved rates of the day). Throws GoldRateMissingError / RangeError when it cannot be made. */
export async function computeEstimate(db: DbOrTx, lines: readonly TakeoverLineFigures[], setting: TakeoverEstimateSetting, day: string): Promise<TakeoverEstimate> {
  const rates = await approvedGoldRatesOn(db, day);
  return takeoverEstimate(lines, rates, setting);
}

/** The estimate as stored on the takeover (paise as strings). */
export function estimateToJson(e: TakeoverEstimate) {
  return {
    ...e,
    valuation: JSON.parse(JSON.stringify(e.valuation, (_k, v: unknown) => (typeof v === 'bigint' ? v.toString() : v))) as unknown,
    paymentPaise: e.paymentPaise.toString(),
  };
}

type TakeoverLoanTermsSetting = import('zod').infer<typeof takeoverLoanTermsSettingSchema>;

const missing = (key: string, message: string): SettingMissing => ({ key, message });

/** takeover.view — while takeover.estimate is unset: estimate null with the setting's message. */
export async function estimateTakeover(db: DbOrTx, actor: Actor, takeoverId: string): Promise<EstimateView> {
  assertCan(actor, 'takeover.view');
  const [t] = await db.select().from(takeovers).where(eq(takeovers.id, takeoverId));
  if (!t || !can(actor, 'takeover.view', { branchId: t.branchId })) throw new NotFoundError('This takeover was not found.');
  const lines = await lineFigures(db, t.id);
  const moneyAtRiskPaise = lines ? moneyAtRiskAmount(lines) : 0n;
  const funding = await fundingSnapshot(db, { branchId: t.branchId, amountPaise: moneyAtRiskPaise });
  const view: EstimateView = { estimate: null, settingMissing: null, eligibility: [], moneyAtRiskPaise, funding };
  const snap = t.settingsSnapshot ? takeoverSettingsSnapshotSchema.parse(t.settingsSnapshot) : null;
  let setting: TakeoverEstimateSetting;
  let terms: TakeoverLoanTermsSetting;
  try {
    setting = snap?.estimate ?? await requireTakeoverSetting(db, 'takeover.estimate');
  } catch (e) {
    if (e instanceof SettingNotSetError) return { ...view, settingMissing: missing('takeover.estimate', e.message) };
    throw e;
  }
  try {
    terms = snap?.loanTerms ?? await requireTakeoverSetting(db, 'takeover.loanTerms');
  } catch (e) {
    if (e instanceof SettingNotSetError) return { ...view, settingMissing: missing('takeover.loanTerms', e.message) };
    throw e;
  }
  if (!lines) return view;
  let est: TakeoverEstimate;
  try {
    est = await computeEstimate(db, lines, setting, todayIST());
  } catch (e) {
    if (e instanceof GoldRateMissingError || e instanceof RangeError) return { ...view, settingMissing: missing('goldRate', 'Today\'s gold rate is not approved yet, so the gold cannot be valued.') };
    throw e;
  }
  const candidates = (await schemeCandidates(db, t.concernId))
    .filter((s) => terms.kind !== 'TAKEOVER_SCHEMES_ONLY' || terms.schemeIds.includes(s.schemeId));
  const metal = est.valuation.metalValuePaise;
  const eligibility = eligibilityForSchemes(est.valuation, [], candidates).map((s) => {
    let amount = s.eligible ? s.eligiblePaise : null;
    // LTV_CAP: never more than the cap of the metal value (floored to the paisa).
    if (amount !== null && terms.kind === 'LTV_CAP') {
      const cap = (metal * BigInt(terms.ltvCapBps)) / 10_000n;
      if (amount > cap) amount = cap;
    }
    return { schemeId: s.schemeId, schemeVersion: s.schemeVersion, schemeName: s.name, eligiblePaise: amount, reasons: s.reasons as string[] };
  });
  return { ...view, estimate: est, eligibility };
}
