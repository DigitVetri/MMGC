// Stage 5 contracts → owner: track A. Lender receipts (PDF §7.2 step 1, §15): upload (route), AI read through the Stage 2 provider (masking; FakeAiProvider in tests), a person confirms every figure.
// Bodies are the track's; the signatures are the contract (s5-contracts-report.md appendix). Mutations validate `input`
// with parseInput and the domain schemas; I6 (gatedAction) at the web layer; audit row last.
import type { DbOrTx } from '@mmgc/db';
import { notImplemented5 } from '@mmgc/domain';
import type { Actor } from '@mmgc/platform';
import type { ReceiptSuggestion, SettingMissing } from './types';

/** takeover.raise — called by POST /takeovers/receipts (multipart; S3 before the transaction). */
export async function uploadReceipt(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<{ receiptId: string; documentId: string }> {
  return notImplemented5('a', 'uploadReceipt');
}

/** takeover.raise — only when takeover.aiReadReceipts is on; nothing saved but the suggestion; item takeover.receiptToConfirm. */
export async function readReceiptWithAi(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<ReceiptSuggestion | { settingMissing: SettingMissing }> {
  return notImplemented5('a', 'readReceiptWithAi');
}

/** takeover.receipt.confirm — copies the confirmed figures onto the line. */
export async function confirmReceipt(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<{ receiptId: string; lenderLoanId: string }> {
  return notImplemented5('a', 'confirmReceipt');
}
