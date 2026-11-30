// Stage 3a integration (decision 30 Nov): the MD's policy for lending to a customer whose identity is not established
// (setting customers.flaggedLoanPolicy, defined by Stage 2, no default). Enforced at submit / resubmit and again at booking.
import { customers, eq, type DbOrTx } from '@mmgc/db';
import { FLAGGED_LOAN_RISK_FLAGS, type FlaggedLoanRiskFlag } from '@mmgc/domain';
import { flaggedCustomerLoanPolicy } from '@mmgc/customers';
import { NotFoundError, ValidationError } from '@mmgc/platform';

export interface FlaggedLoanCheck {
  policy: 'BLOCK' | 'WARN' | 'UNSET';
  /** The customer's flags the policy is about (empty = the policy does not apply). */
  flags: FlaggedLoanRiskFlag[];
}

/** Read-only: the policy and the customer's relevant flags (the journey shows them on its review step). */
export async function flaggedLoanCheck(db: DbOrTx, customerId: string): Promise<FlaggedLoanCheck> {
  const [c] = await db.select({ riskFlags: customers.riskFlags }).from(customers).where(eq(customers.id, customerId));
  if (!c) throw new NotFoundError('This customer was not found.');
  const flags = FLAGGED_LOAN_RISK_FLAGS.filter((f) => (c.riskFlags as readonly string[]).includes(f));
  return { policy: flags.length ? await flaggedCustomerLoanPolicy(db) : 'UNSET', flags };
}

const FLAG_WORDS: Record<FlaggedLoanRiskFlag, string> = {
  AADHAAR_UNVERIFIED: 'Aadhaar not verified',
  IMPORTED_UNCHECKED: 'imported record not yet checked by Compliance',
};

/**
 * Refuses a loan for a flagged customer unless the MD's policy is WARN: unset → "The MD must choose how to treat
 * flagged customers…"; BLOCK → refused while a flag is set. Returns the flags staff were warned about (WARN), [] when
 * the customer has none of them.
 */
export async function assertFlaggedLoanPolicy(db: DbOrTx, customerId: string): Promise<FlaggedLoanRiskFlag[]> {
  const { policy, flags } = await flaggedLoanCheck(db, customerId);
  if (flags.length === 0) return [];
  const words = flags.map((f) => FLAG_WORDS[f]).join(' and ');
  if (policy === 'UNSET') {
    throw new ValidationError(`This customer is flagged (${words}). The MD must choose how to treat flagged customers in Settings before their loans can go ahead.`);
  }
  if (policy === 'BLOCK') {
    throw new ValidationError(`This customer is flagged (${words}). The MD’s policy blocks loans until the flag is cleared.`);
  }
  return flags;
}
