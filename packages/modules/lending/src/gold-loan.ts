// Owner: 3a track F (Gold-loan journey). Replace the body, keep the signature.
import type { Db } from '@mmgc/db';
import { notImplemented3a } from '@mmgc/domain';
import type { Actor } from '@mmgc/platform';

/**
 * requests.raise: SubmitGoldLoanInput → checks the appraisal is COMPLETED and not used, the scheme version is in its
 * eligibility snapshot and eligible, a reason when not the best fit, amount ≤ eligible (and within the scheme's
 * min/max), the GOLD_LOAN checklist's required items; then, in one transaction, marks the appraisal USED and calls
 * raiseRequest({ type: 'GOLD_LOAN', amountPaise, appraisalId, data: goldLoanRequestDataSchema }).
 */
export async function submitGoldLoanRequest(_db: Db, _actor: Actor, _input: unknown): Promise<{ requestId: string; ref: string }> {
  return notImplemented3a('F', 'submitGoldLoanRequest');
}
