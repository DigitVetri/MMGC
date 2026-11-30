// Owner: 3a track D. Replace the body, keep the signature.
import type { Tx } from '@mmgc/db';
import { notImplemented3a } from '@mmgc/domain';
import type { Actor } from '@mmgc/platform';
import type { BookedLoan, BookGoldLoanInput } from './types-3a';

/**
 * Books a gold loan inside checkPayout's transaction (loans.book). In order: nextLoanSubHead (D8) → gold lot
 * (nextGoldLotNo, reference weights = Σ jewels, reference photos) → loans row (scheme_id + version pinned, appraisal,
 * gold lot, current agreement template, loan_date = businessDate) → loan_gold_rates from appraisal_gold_rates →
 * jewels.gold_lot_id → post(postDisbursal(...)) → DISBURSAL loan event (seq 1, disbursalPayloadSchema — it carries
 * the ledgerTransactionId, so the posting comes first) → requests.loan_id → checklist copied to
 * customer_checklist_items (request type GOLD_LOAN, loan_id) → customer event LOAN_BOOKED → audit 'loan.booked' (last).
 * Refuses: a scheme version that is not bookable (assertBookableSchemeConfig; the DB trigger loans_native_scheme
 * repeats it); a gold rate that is not the approved rate of the appraisal's date (D8 stale rate); an appraisal whose
 * rate date is more than setting appraisal.maxRateAgeDays (getRequiredSetting — required, no default: booking is
 * refused with SettingNotSetError until an MD sets it) days before businessDate.
 */
export async function bookGoldLoan(_tx: Tx, _actor: Actor, _input: BookGoldLoanInput): Promise<BookedLoan> {
  return notImplemented3a('D', 'bookGoldLoan');
}
