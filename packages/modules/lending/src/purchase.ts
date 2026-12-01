// Owner: 3b track D. Gold purchase (PDF §7.5; spec §2.6): fresh appraisal or the customer's own loan lot (D-1), value at the latest approved rate − purchase.deductions (each line), loan netted with C's quoteClosing, consent form (FINAL PURCHASE_CONSENT) photographed by one person and confirmed by another, MD approval, GOLD_PURCHASE payout → completePurchase.
// Replace the bodies, keep the signatures (s3b-contracts-report.md appendix). Services (db, actor, input: unknown) validate
// with parseInput; functions that compose into one business transaction take Tx. I6: callers run them inside
// gatedAction's transaction; S3 / PDFs only through the document_jobs outbox.
import { notImplemented3b } from '@mmgc/domain';
import type { DbOrTx, Tx } from '@mmgc/db';
import type { Actor } from '@mmgc/platform';
import type { PayoutCompletion, PayoutCompletionInput, PayoutTerms, PurchaseQuote, PurchaseView, RequestRecord } from './types-3b';

/** purchase.request: starts a DRAFT purchase `{ customerId, source, appraisalId | loanId }` (ref PUR000001). */
export async function startPurchase(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<{ purchaseId: string; ref: string }> {
  return notImplemented3b('d', 'startPurchase');
}

/** purchase.request: the figures for `{ purchaseId }` today (read-only; refuses while purchase.deductions / purchase.shortfall are unset). */
export async function quotePurchase(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<PurchaseQuote> {
  return notImplemented3b('d', 'quotePurchase');
}

/** purchase.request: the signed consent photo `{ purchaseId, documentId }` (uploader recorded). */
export async function recordConsent(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<void> {
  return notImplemented3b('d', 'recordConsent');
}

/** purchase.request: a different person confirms the consent `{ purchaseId, expectedVersion }` (service + DB CHECK). */
export async function confirmConsent(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<void> {
  return notImplemented3b('d', 'confirmConsent');
}

/** purchase.request: raises GOLD_PURCHASE (amount = net payable) after re-quoting. */
export async function submitPurchase(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<{ requestId: string; ref: string }> {
  return notImplemented3b('d', 'submitPurchase');
}

/** purchase.request: cancels a purchase not yet completed `{ purchaseId, reason }`. */
export async function cancelPurchase(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<void> {
  return notImplemented3b('d', 'cancelPurchase');
}

/** purchase.request / stock.view: one purchase. */
export async function getPurchase(_db: DbOrTx, _actor: Actor, _purchaseId: string): Promise<PurchaseView | null> {
  return notImplemented3b('d', 'getPurchase');
}

/** purchase.request / stock.view: purchases, newest first. */
export async function listPurchases(_db: DbOrTx, _actor: Actor, _query: { status?: string }): Promise<PurchaseView[]> {
  return notImplemented3b('d', 'listPurchases');
}

/** preparePayout for a GOLD_PURCHASE: the net payable. */
export async function purchasePayoutTerms(_tx: Tx, _actor: Actor, _request: RequestRecord): Promise<PayoutTerms> {
  return notImplemented3b('d', 'purchasePayoutTerms');
}

/**
 * checkPayout of a GOLD_PURCHASE payout: the source loan closed (C's closeLoanInTx, reason PURCHASE), Stage 4 TO_STOCK
 * lot change (owner STOCK, status FOR_SALE — no physical move), posting, purchase COMPLETED, purchase slip outbox.
 */
export async function completePurchase(_tx: Tx, _actor: Actor, _input: PayoutCompletionInput): Promise<PayoutCompletion> {
  return notImplemented3b('d', 'completePurchase');
}
