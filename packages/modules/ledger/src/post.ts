// Owner: 3a track D (Payout + booking + ledger). Replace the bodies, keep the signatures.
import type { DbOrTx } from '@mmgc/db';
import { notImplemented3a, type LedgerTransactionDraft } from '@mmgc/domain';
import type { Actor } from '@mmgc/platform';
import type { AccountBalance, AccountRow, AccountSpec, LedgerEntryQuery, LedgerEntryRow, PostedTransaction } from './types';

/**
 * Posts one transaction: checks isBalanced (ValidationError otherwise — the DB's deferred trigger is the backstop),
 * resolves account codes to active ledger_accounts (NotFound for unknown codes), inserts the transaction and its lines.
 * actor null = the system. Call inside the business transaction (payout check + booking) so all of it commits together.
 */
export async function post(_db: DbOrTx, _actor: Actor | null, _draft: LedgerTransactionDraft): Promise<PostedTransaction> {
  return notImplemented3a('D', 'post');
}

/** A REVERSAL of `transactionId` (every line mirrored), with a reason. One reversal per transaction (DB unique). */
export async function reverse(
  _db: DbOrTx,
  _actor: Actor,
  _input: { transactionId: string; reason: string; businessDate: string },
): Promise<PostedTransaction> {
  return notImplemented3a('D', 'reverse');
}

/** Get-or-create an account by code (idempotent; a different type/kind for an existing code is a ConflictError). */
export async function ensureAccount(_db: DbOrTx, _spec: AccountSpec): Promise<{ id: string }> {
  return notImplemented3a('D', 'ensureAccount');
}

/** ledger.view */
export async function listAccounts(_db: DbOrTx, _actor: Actor): Promise<AccountRow[]> {
  return notImplemented3a('D', 'listAccounts');
}

/** Derived from ledger_account_balances (ledger.view). */
export async function accountBalance(_db: DbOrTx, _actor: Actor, _accountId: string): Promise<AccountBalance> {
  return notImplemented3a('D', 'accountBalance');
}

/** Lines, newest first, paged (ledger.view). */
export async function listEntries(_db: DbOrTx, _actor: Actor, _query: LedgerEntryQuery): Promise<{ rows: LedgerEntryRow[]; total: number }> {
  return notImplemented3a('D', 'listEntries');
}
