// Stage 5 contracts → owner: track B. MMGC bank accounts marked unavailable (PO v6 stage5 Q1).
// Bodies are the track's; the signatures are the contract (s5-contracts-report.md appendix). Mutations validate `input`
// with parseInput and the domain schemas; I6 (gatedAction) at the web layer; audit row last.
import type { DbOrTx } from '@mmgc/db';
import { notImplemented5 } from '@mmgc/domain';
import type { Actor } from '@mmgc/platform';

/** bankAccounts.setUnavailable — reason required when marking; audited; item ledger.bankAccountUnavailable to Accounts. */
export async function setBankAccountUnavailable(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<{ accountId: string; unavailable: boolean }> {
  return notImplemented5('b', 'setBankAccountUnavailable');
}

/** bankAccounts.setUnavailable / takeover.pay.prepare. */
export async function listBankAccounts(_db: DbOrTx, _actor: Actor): Promise<{ id: string; code: string; name: string; last4: string | null; unavailable: boolean; unavailableReason: string | null }[]> {
  return notImplemented5('b', 'listBankAccounts');
}
