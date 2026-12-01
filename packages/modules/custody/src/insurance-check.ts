// Owner: Stage 4 track D (insurance check; worker job insurance-check, 0 6 * * * IST). Replace the bodies, keep the signatures.
import type { DbOrTx, Tx } from '@mmgc/db';
import { notImplemented4 } from './stub';
import type { InsuranceCheckRunResult } from './types';

/**
 * Daily, per coverage: held value per insurance.check.valuationBasis vs active cover → insurance_checks row
 * (insuranceStatus) and items insurance.exceedsCover / expiring / noPolicy / checkBlocked, deduped per coverage. Unset
 * setting → SETTING_NOT_SET + MD item. Alerts only (PDF §9.4).
 */
export async function runInsuranceCheck(_db: DbOrTx, _now?: Date): Promise<InsuranceCheckRunResult> {
  return notImplemented4('d', 'runInsuranceCheck');
}

/** After a runner pickup (C calls it inside the receipt's transaction, before the audit row): the IN_TRANSIT cover; alert only. */
export async function checkTransitCover(_tx: Tx, _input: { handoverId: string; now?: Date }): Promise<void> {
  return notImplemented4('d', 'checkTransitCover');
}
