// Stage 5 contracts → owner: track A. A lender's own payment accounts (DV 5.033, 5.034): recorder ≠ verifier (service + DB); a change = a new row + retire.
// Bodies are the track's; the signatures are the contract (s5-contracts-report.md appendix). Mutations validate `input`
// with parseInput and the domain schemas; I6 (gatedAction) at the web layer; audit row last.
import type { DbOrTx } from '@mmgc/db';
import { notImplemented5 } from '@mmgc/domain';
import type { Actor } from '@mmgc/platform';
import type { LenderAccountView } from './types';

/** lenderAccounts.record — encrypts the number / UPI id (platform encryptSecret), last 4 shown; item lenders.accountToVerify. */
export async function recordLenderAccount(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<{ accountId: string }> {
  return notImplemented5('a', 'recordLenderAccount');
}

/** lenderAccounts.verify — a second Accounts person. */
export async function verifyLenderAccount(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<{ accountId: string }> {
  return notImplemented5('a', 'verifyLenderAccount');
}

/** lenderAccounts.record — with a reason. */
export async function retireLenderAccount(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<{ accountId: string }> {
  return notImplemented5('a', 'retireLenderAccount');
}

/** takeover.view — masked only. */
export async function listLenderAccounts(_db: DbOrTx, _actor: Actor, _lenderId: string): Promise<LenderAccountView[]> {
  return notImplemented5('a', 'listLenderAccounts');
}
