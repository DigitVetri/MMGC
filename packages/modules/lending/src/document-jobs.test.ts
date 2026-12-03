// Track A: the 3b document outbox — a payment's receipt PDF is generated after the commit by the worker (idempotent per
// job), filed through the one Stage 2 document path; failures back off and reach Accounts; month-end recognition runs only
// on the last day under ON_SETTLEMENT_AND_MONTH_END, once per loan and month.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { actionItems, and, documentJobs, documentTemplateVersions, documents, eq, generatedDocuments, ledgerTransactions, sql } from '@mmgc/db';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { updateSetting } from '@mmgc/platform';
import { todayIST } from '@mmgc/domain';
import { DOCUMENT_JOB_ATTEMPTS_BEFORE_ITEM, paymentReceiptData, registerDocumentGenerator, runDocumentJobs } from './document-jobs';
import { runInterestMonthEnd, takePayment } from './payments';
import { bookedLoan, confirmedPayment, engineVsLedger, setupPaymentsWorld, type PaymentsWorld } from './test-support/payments-world';

let t: TestDb;
let w: PaymentsWorld;
beforeAll(async () => {
  t = await createTestDb();
  w = await setupPaymentsWorld(t.db);
});
afterAll(async () => { await t.drop(); });

describe('receipt documents', () => {
  it('the worker renders the receipt once, files it as a PAYMENT_RECEIPT of the loan (source = the payment), marks the job done', async () => {
    const { loanId } = await bookedLoan(t.db, w, { daysAgo: 45 });
    const r = await takePayment(t.db, w.ops.actor, await confirmedPayment(t.db, w, w.ops.actor, loanId, 300_000n, { mode: 'UPI', reference: 'UTRDOC00001' }));
    const { data } = await paymentReceiptData(t.db, r.paymentId);
    expect(data.receiptNo).toBe(r.receiptNo);
    expect(data.upiQr).toMatch(/^upi:\/\/pay\?pa=mmgc\.test%40okbank/); // the TEST UPI id saved by the world
    expect(data.balanceAfter.principalPaise).toBeGreaterThan(0n);
    const run = await runDocumentJobs(t.db, new Date(Date.now() + 1000));
    expect(run.done).toBeGreaterThanOrEqual(1);
    const [job] = await t.db.select().from(documentJobs).where(eq(documentJobs.id, r.documentJobId));
    expect(job!.doneAt).not.toBeNull();
    const [doc] = await t.db.select().from(documents).where(eq(documents.id, job!.documentId!));
    expect(doc).toMatchObject({ type: 'PAYMENT_RECEIPT', loanId, mime: 'application/pdf', uploadedBy: w.ops.id });
    const [g] = await t.db.select().from(generatedDocuments).where(eq(generatedDocuments.documentId, doc!.id));
    expect(g).toMatchObject({ sourceType: 'payment', sourceId: r.paymentId });
    expect((await runDocumentJobs(t.db, new Date(Date.now() + 1000))).done).toBe(0);
  });

  it('final review P-I6: the receipt uses the MD’s FINAL wording even when a newer draft exists', async () => {
    const add = (version: number, isDraft: boolean) => t.db.insert(documentTemplateVersions)
      .values({ kind: 'PAYMENT_RECEIPT', language: 'en', version, body: `## Receipt v${version}\n\nReceived {{amountPaid}}.`, isDraft, createdBy: w.md.id })
      .returning({ id: documentTemplateVersions.id }).then((x) => x[0]!.id);
    const v1 = await add(901, false);
    await add(902, true);
    const { loanId } = await bookedLoan(t.db, w, { daysAgo: 45 });
    const r = await takePayment(t.db, w.ops.actor, await confirmedPayment(t.db, w, w.ops.actor, loanId, 300_000n, { mode: 'UPI', reference: 'UTRDOCFINAL1' }));
    await runDocumentJobs(t.db, new Date(Date.now() + 1000));
    const [job] = await t.db.select().from(documentJobs).where(eq(documentJobs.id, r.documentJobId));
    const [g] = await t.db.select().from(generatedDocuments).where(eq(generatedDocuments.documentId, job!.documentId!));
    expect(g!.templateVersionId).toBe(v1);
  });

  it('a failing kind backs off and raises documents.generationFailed for Accounts after the set attempts', async () => {
    registerDocumentGenerator('CLOSURE_SLIP', async () => { throw new Error('boom'); });
    const { loanId } = await bookedLoan(t.db, w, { daysAgo: 5 });
    const [job] = await t.db.insert(documentJobs).values({ kind: 'CLOSURE_SLIP', sourceType: 'loan_event', sourceId: crypto.randomUUID(), loanId, customerId: w.customerId }).returning();
    let at = Date.now();
    for (let i = 0; i < DOCUMENT_JOB_ATTEMPTS_BEFORE_ITEM; i++) {
      at += 2 * 60 * 60_000;
      const r = await runDocumentJobs(t.db, new Date(at));
      expect(r.failed).toBeGreaterThanOrEqual(1);
    }
    const [item] = await t.db.select().from(actionItems).where(eq(actionItems.dedupeKey, `documents.generationFailed:${job!.id}`));
    expect(item).toMatchObject({ kind: 'documents.generationFailed', assigneeRole: 'ACCOUNTS' });
    await t.db.execute(sql`UPDATE document_jobs SET next_attempt_at = 'infinity' WHERE id = ${job!.id}`);
  });
});

describe('month-end interest recognition (ledger.interestRecognition)', () => {
  it('ON_SETTLEMENT_ONLY (the TEST value): nothing; ON_SETTLEMENT_AND_MONTH_END: only on the last day, once per loan and month', async () => {
    const { loanId } = await bookedLoan(t.db, w, { daysAgo: 20 });
    // The last day of this month (IST), 23:30 — when the worker runs it.
    const [y, m] = todayIST().split('-').map(Number) as [number, number];
    const monthEnd = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
    const lastDay = new Date(`${monthEnd}T18:00:00Z`);
    expect(await runInterestMonthEnd(t.db, lastDay)).toEqual({ loans: 0, posted: 0 });
    await updateSetting(t.db, w.md.actor, 'ledger.interestRecognition', 'ON_SETTLEMENT_AND_MONTH_END');
    try {
      expect(await runInterestMonthEnd(t.db, new Date(lastDay.getTime() - 86_400_000))).toEqual({ loans: 0, posted: 0 });
      const r = await runInterestMonthEnd(t.db, lastDay);
      expect(r.loans).toBeGreaterThan(0);
      expect(r.posted).toBeGreaterThan(0);
      const cmp = await engineVsLedger(t.db, loanId, monthEnd);
      expect(cmp.ledger).toEqual(cmp.engine);
      expect((await runInterestMonthEnd(t.db, lastDay)).posted).toBe(0);
      const posts = await t.db.select().from(ledgerTransactions).where(and(eq(ledgerTransactions.sourceType, 'interest_month_end'), eq(ledgerTransactions.loanId, loanId)));
      expect(posts.map((p) => p.sourceId)).toEqual(posts.map(() => `${loanId}:${monthEnd.slice(0, 7)}`));
    } finally {
      await updateSetting(t.db, w.md.actor, 'ledger.interestRecognition', 'ON_SETTLEMENT_ONLY');
    }
  });
});
