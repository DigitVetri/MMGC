// Stage 5 contracts → owner: track A. Lenders (spec §4.1; DV 5.031–5.035). Adder ≠ approver (service + DB). PRIVATE_MONEYLENDER needs an MD when takeover.lenderTypes says so.
// Bodies are the track's; the signatures are the contract (s5-contracts-report.md appendix). Mutations validate `input`
// with parseInput and the domain schemas; I6 (gatedAction) at the web layer; audit row last.
import type { DbOrTx } from '@mmgc/db';
import { notImplemented5 } from '@mmgc/domain';
import type { Actor } from '@mmgc/platform';
import type { LenderRow } from './types';

/** lenders.add — a lender not in the list is added NEW_UNCHECKED; kind must be allowed by takeover.lenderTypes. */
export async function addLender(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<{ lenderId: string }> {
  return notImplemented5('a', 'addLender');
}

/** lenders.approve — an OH / MD other than the adder; item takeover.lenderToApprove closed. */
export async function approveLender(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<{ lenderId: string; version: number }> {
  return notImplemented5('a', 'approveLender');
}

/** lenders.manage — contact, usual release hours, roles, active / inactive (kind and name never change once approved). */
export async function updateLender(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<{ lenderId: string; version: number }> {
  return notImplemented5('a', 'updateLender');
}

/** lenders.manage — "do not take over from" is a warning only (DV 5.035). */
export async function setLenderWarning(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<{ lenderId: string; version: number }> {
  return notImplemented5('a', 'setLenderWarning');
}

/** takeover.view — POST search (no names in URLs). */
export async function listLenders(_db: DbOrTx, _actor: Actor, _filter: { q?: string; status?: string; newLendersOnly?: boolean }): Promise<LenderRow[]> {
  return notImplemented5('a', 'listLenders');
}
