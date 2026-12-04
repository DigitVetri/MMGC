// Stage 10 · A — the reader v2: low-confidence and always-typed fields come back blank (the read is only compared); each
// confirmed field is recorded as CONFIRMED / CORRECTED / UNREAD with no value kept; a type over ai.accuracy pauses until an
// MD resumes it; a daily read limit per person.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { aiFieldOutcomes, customers, documents, eq } from '@mmgc/db';
import { FakeAiProvider } from '@mmgc/ai';
import { ForbiddenError, updateSetting } from '@mmgc/platform';
import { makeStaff, type TestStaff } from '@mmgc/platform/testing';
import { aiUsage, confirmDocumentFields, readDocumentWithAi, resumeAiType, uploadCustomerDocument } from './index';
import { memoryS3, SAMPLE } from './testing/memory-s3';

let t: TestDb; let ops: TestStaff; let md: TestStaff; let oh: TestStaff;
const { s3 } = memoryS3();
let n = 0;
const jpeg = () => ({ bytes: SAMPLE.jpeg(String(Math.random())), mime: 'image/jpeg', name: 'x.jpg' });
async function panDoc() {
  n += 1;
  const [c] = await t.db.insert(customers).values({ cid: `CID${9300 + n}`, branchId: ops.actor.branchId, fullName: 'Kumar Selvam', nameNormalised: 'kumar selvam' }).returning();
  return (await uploadCustomerDocument(t.db, s3, ops.actor, { customerId: c!.id, type: 'PAN', file: jpeg() })).documentId;
}
const ai = () => new FakeAiProvider({ db: t.db, documents: { PAN_CARD: {
  name: { value: 'KUMAR SELVAM', confidence: 0.97 }, fatherName: { value: 'SELVAM', confidence: 0.8 }, dob: { value: null, confidence: 0 }, pan: { value: 'ABCPE1234G', confidence: 0.55 },
} } });

beforeAll(async () => {
  process.env.S3_BUCKET_FILES ??= 'test-files';
  t = await createTestDb();
  [ops, md, oh] = await Promise.all([makeStaff(t.db, { roles: ['OPERATIONS'] }), makeStaff(t.db, { roles: ['MD'] }), makeStaff(t.db, { roles: ['OH'] })]);
});
afterAll(async () => { await t.drop(); });

describe('Stage 10 · A — reader v2', () => {
  it('blank below 60 %; hashes only; outcomes on confirm; a pause and an MD resume', async () => {
    await updateSetting(t.db, md.actor, 'ai.accuracy', { pauseAbovePct: 20, minFields: 3 });
    const id = await panDoc();
    const r = await readDocumentWithAi(t.db, s3, ai(), ops.actor, id);
    expect(r.fields.pan).toEqual({ value: null, confidence: 0.55 });
    expect(r.fields.name).toEqual({ value: 'KUMAR SELVAM', confidence: 0.97 });
    const [d] = await t.db.select().from(documents).where(eq(documents.id, id));
    expect(Object.values(d!.aiValueHashes!).every((h) => /^[0-9a-f]{64}$/.test(h))).toBe(true);
    expect(JSON.stringify(d!.aiValueHashes)).not.toContain('ABCPE');
    await confirmDocumentFields(t.db, ops.actor, id, { name: 'KUMAR SELVAM', fatherName: 'SELVAN', dob: '1980-05-01', pan: 'ABCPE1234G' });
    const out = Object.fromEntries((await t.db.select().from(aiFieldOutcomes).where(eq(aiFieldOutcomes.entityId, id))).map((o) => [o.field, o.outcome]));
    expect(out).toEqual({ name: 'CONFIRMED', fatherName: 'CORRECTED', dob: 'UNREAD', pan: 'CONFIRMED' });
    // 1 of 3 read fields corrected (33 %) > 20 % → PAN reading paused.
    await expect(readDocumentWithAi(t.db, s3, ai(), ops.actor, await panDoc())).rejects.toThrow(/paused/);
    const usage = await aiUsage(t.db, oh.actor, new Date().toISOString().slice(0, 7));
    expect(usage.accuracy).toEqual([expect.objectContaining({ helper: 'READER', doc_type: 'PAN', fields: 4, corrected: 1, unread: 1, reads: 1 })]);
    const pause = usage.pauses[0]!;
    await expect(resumeAiType(t.db, oh.actor, { pauseId: pause.id, reason: 'Checked the samples' })).rejects.toBeInstanceOf(ForbiddenError);
    await resumeAiType(t.db, md.actor, { pauseId: pause.id, reason: 'Checked the samples' });
    await expect(readDocumentWithAi(t.db, s3, ai(), ops.actor, await panDoc())).resolves.toBeTruthy();
  });

  it('a daily limit per person', async () => {
    await updateSetting(t.db, md.actor, 'ai.readLimits', { perDay: 2 });
    await expect(readDocumentWithAi(t.db, s3, ai(), ops.actor, await panDoc())).rejects.toThrow(/2 times today/);
  });
});
