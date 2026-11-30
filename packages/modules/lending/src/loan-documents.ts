// Owner: 3a track E (PDFs). Replace the body, keep the signature.
import type { Db } from '@mmgc/db';
import { notImplemented3a } from '@mmgc/domain';
import type { Actor } from '@mmgc/platform';

/**
 * After booking: gathers the loan, appraisal, jewels (thumbnails), payout and branding, renders the agreement (the
 * loan's pinned template version), appraisal slip and payout receipt (@mmgc/pdf), and stores each with
 * storeGeneratedPdf (documents linked to the loan; categories LOAN_AGREEMENT / GOLD / PAYMENT). Idempotent per loan
 * and kind (a second call returns the existing documents).
 */
export async function generateLoanDocuments(
  _db: Db,
  _actor: Actor | null,
  _loanId: string,
): Promise<{ agreementDocumentId: string; slipDocumentId: string; receiptDocumentId: string }> {
  return notImplemented3a('E', 'generateLoanDocuments');
}
