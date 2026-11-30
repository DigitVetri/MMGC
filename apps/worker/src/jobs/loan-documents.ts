import type { Db } from '@mmgc/db';
import { runPendingLoanDocuments } from '@mmgc/lending';

/**
 * Stage 3a D-7: generates the PDFs (agreement, appraisal slip, receipt) of booked loans from their outbox rows
 * (loan_document_jobs, written in the booking transaction), every minute; failures back off and, after repeated
 * failures, raise a My-actions item for Accounts. Idempotent per loan (generateLoanDocuments).
 */
export const LOAN_DOCUMENTS_JOB = 'loan.documents';
export const LOAN_DOCUMENTS_CRON = '* * * * *';

export async function runLoanDocumentsJob(db: Db, now: Date = new Date()): Promise<{ generated: number; failed: number }> {
  return runPendingLoanDocuments(db, now);
}
