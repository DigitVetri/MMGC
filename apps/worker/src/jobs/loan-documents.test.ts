import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { LOAN_DOCUMENTS_CRON, LOAN_DOCUMENTS_JOB, runLoanDocumentsJob } from './loan-documents';

let t: TestDb;
beforeAll(async () => { t = await createTestDb(); });
afterAll(async () => { await t.drop(); });

// The generation itself is tested in @mmgc/lending (loan-documents.test.ts: outbox, backoff, Accounts item).
it('is the every-minute loan.documents job; with no pending rows it does nothing', async () => {
  expect(LOAN_DOCUMENTS_JOB).toBe('loan.documents');
  expect(LOAN_DOCUMENTS_CRON).toBe('* * * * *');
  expect(await runLoanDocumentsJob(t.db)).toEqual({ generated: 0, failed: 0 });
});
