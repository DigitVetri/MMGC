// Stage 10 · G — integration: one customer through the AI helpers, and no AI output reaching a record without a named
// person. The reader's values are confirmed by a person (outcomes kept without values); a document mismatch blocks the
// loan gate until Compliance clears it; the brief carries only verified figures; signals only flag and are dismissed by a
// person; Ask answers from live data as the asker; AI usage shows it all.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FakeAiProvider } from '@mmgc/ai';
import { aiFieldOutcomes, customerPhones, documents, eq, morningBriefs } from '@mmgc/db';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { aiUsage, assertMismatchGate, clearDocumentMismatches, confirmDocumentFields, readDocumentWithAi, uploadCustomerDocument } from '@mmgc/kyc';
import { memoryS3, SAMPLE } from '@mmgc/kyc/testing';
import { bookedLoan, seedCustomer, setupPaymentsWorld, type PaymentsWorld } from '@mmgc/lending/testing/payments-world';
import { ConflictError, lookupHash, updateSetting } from '@mmgc/platform';
import { makeStaff, type TestStaff } from '@mmgc/platform/testing';
import { askMmgc, buildMorningBrief, latestBrief } from './brief-ask';
import { dismissRiskSignal, listRiskSignals, scanRiskSignals } from './risk-signals';

let t: TestDb; let w: PaymentsWorld; let comp: TestStaff;
const { s3 } = memoryS3();

beforeAll(async () => {
  process.env.S3_BUCKET_FILES ??= 'test-files';
  t = await createTestDb();
  w = await setupPaymentsWorld(t.db);
  comp = await makeStaff(t.db, { roles: ['COMPLIANCE'] });
  await bookedLoan(t.db, w, { daysAgo: 20 });
});
afterAll(async () => { await t.drop(); });

describe('Stage 10 · G — the AI helpers together', () => {
  it('read → confirm → mismatch gate → Compliance clears → signals → brief → Ask', async () => {
    // A — the reader suggests; low confidence comes back blank; a person types and confirms; outcomes keep no values.
    const ai = new FakeAiProvider({ db: t.db, documents: { PAN_CARD: { name: { value: 'RAJA MANI', confidence: 0.95 }, pan: { value: 'ABCPE1234G', confidence: 0.5 } } } });
    const pan = await uploadCustomerDocument(t.db, s3, w.ops.actor, { customerId: w.customerId, type: 'PAN', file: { bytes: SAMPLE.jpeg('g'), mime: 'image/jpeg', name: 'pan.jpg' } });
    const read = await readDocumentWithAi(t.db, s3, ai, w.ops.actor, pan.documentId);
    expect(read.fields.pan).toEqual({ value: null, confidence: 0.5 });
    const [before] = await t.db.select().from(documents).where(eq(documents.id, pan.documentId));
    expect(before!.extracted).toBeNull(); // nothing saved until a person confirms
    await confirmDocumentFields(t.db, w.ops.actor, pan.documentId, { name: 'RAJA MANI', fatherName: '', dob: '', pan: 'ABCPE1234G' });
    const outcomes = await t.db.select().from(aiFieldOutcomes).where(eq(aiFieldOutcomes.entityId, pan.documentId));
    expect(outcomes.find((o) => o.field === 'name')?.outcome).toBe('CONFIRMED');
    expect(JSON.stringify(outcomes)).not.toContain('RAJA');

    // B — the confirmed name differs from the customer's: the loan gate refuses until Compliance clears it.
    await updateSetting(t.db, w.md.actor, 'kyc.mismatchAction', { mode: 'BLOCK_UNTIL_CLEARED' });
    await expect(assertMismatchGate(t.db, w.customerId)).rejects.toBeInstanceOf(ConflictError);
    await clearDocumentMismatches(t.db, comp.actor, w.customerId, 'Known as Raja; checked the Aadhaar');
    await expect(assertMismatchGate(t.db, w.customerId)).resolves.toEqual({ warning: null });

    // B — signals flag only; a person dismisses with a reason.
    const other = (await seedCustomer(t.db, w.branchId, 'Selvi Murugan')).id;
    await t.db.insert(customerPhones).values([w.customerId, other].map((customerId) => ({ customerId, phone: '9876500001', phoneHash: lookupHash('PHONE', '9876500001') })));
    await updateSetting(t.db, w.md.actor, 'ai.riskSignals', { enabled: true });
    await scanRiskSignals(t.db);
    const sig = (await listRiskSignals(t.db, comp.actor)).find((s) => s.kind === 'SHARED_PHONE')!;
    await dismissRiskSignal(t.db, comp.actor, { id: sig.id, reason: 'Mother and daughter' });

    // F — the brief keeps only verified numbers; Ask answers from live data.
    await buildMorningBrief(t.db, new FakeAiProvider({ briefLines: ['{{liveLoans}} live.', 'Up 40% on last week.'] }));
    const [b] = await t.db.select().from(morningBriefs);
    expect(b!.lines).toEqual([`${b!.figures.find((f) => f.key === 'liveLoans')!.value} live.`]);
    expect((await latestBrief(t.db, w.md.actor)).brief?.dropped).toBe(1);
    const ans = await askMmgc(t.db, new FakeAiProvider({ route: { tool: 'OPEN_LOANS', args: {}, reason: '' } }), w.md.actor, 'live loans please');
    expect(ans.kind === 'ANSWER' && ans.answer.rows.length).toBe(1);

    // A — AI usage shows the read and its outcomes.
    const usage = await aiUsage(t.db, w.md.actor, new Date().toISOString().slice(0, 7));
    expect(usage.accuracy).toEqual([expect.objectContaining({ helper: 'READER', doc_type: 'PAN', reads: 1 })]);
    expect(usage.calls.map((c) => c.purpose)).toContain('DOCUMENT_EXTRACT');
  });
});
