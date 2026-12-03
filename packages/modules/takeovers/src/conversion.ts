// Stage 5 contracts → owner: track C. Conversion (spec §4.7): to loan (bookTakeoverLoanInTx), to sale (3b purchase, source TAKEOVER_LOT), part loan + part sale; the last closes money at risk.
// Bodies are the track's; the signatures are the contract (s5-contracts-report.md appendix). Mutations validate `input`
// with parseInput and the domain schemas; I6 (gatedAction) at the web layer; audit row last.
import type { DbOrTx, Tx } from '@mmgc/db';
import { notImplemented5 } from '@mmgc/domain';
import type { Actor } from '@mmgc/platform';
import type { ConversionQuote, ConversionResult } from './types';

/** takeover.view — from the settings snapshot only. */
export async function quoteConversion(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<ConversionQuote> {
  return notImplemented5('c', 'quoteConversion');
}

/** takeover.convert — with extra cash: raises the payout whose check books the loan; without: waits for confirmConversion. */
export async function convertToLoan(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<ConversionResult> {
  return notImplemented5('c', 'convertToLoan');
}

/** takeover.conversion.confirm — a second person (preparer ≠ confirmer, DB). */
export async function confirmConversion(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<ConversionResult> {
  return notImplemented5('c', 'confirmConversion');
}

/** takeover.convert — starts the TAKEOVER_LOT purchase (settlement = takeoverSaleSettlement). */
export async function convertToSale(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<{ purchaseId: string }> {
  return notImplemented5('c', 'convertToSale');
}

/** 3b purchase TAKEOVER_LOT settlement hook (receivable + gap interest when sameOnSale). */
export async function takeoverSaleSettlement(_tx: Tx, _input: { takeoverId: string; asOf: string }): Promise<{ settlementPaise: bigint; gapInterestPaise: bigint }> {
  return notImplemented5('c', 'takeoverSaleSettlement');
}
