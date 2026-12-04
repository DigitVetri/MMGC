// Stage 10 · B — document mismatches: the loan gate per kyc.mismatchAction (unset → refused), Compliance clears with a
// reason (not someone who uploaded one of the documents), and a clearance holds only for the same mismatch.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { customers } from '@mmgc/db';
import { ConflictError, TwoPersonViolation, ValidationError, updateSetting } from '@mmgc/platform';
import { makeStaff, type TestStaff } from '@mmgc/platform/testing';
import { assertMismatchGate, clearDocumentMismatches, confirmDocumentFields, listDocumentMismatches, mismatchQueue, uploadCustomerDocument } from './index';
import { memoryS3, SAMPLE } from './testing/memory-s3';

let t: TestDb; let ops: TestStaff; let comp: TestStaff; let comp2: TestStaff; let md: TestStaff;
const { s3 } = memoryS3();
const jpeg = () => ({ bytes: SAMPLE.jpeg(String(Math.random())), mime: 'image/jpeg', name: 'x.jpg' });

beforeAll(async () => {
  process.env.S3_BUCKET_FILES ??= 'test-files';
  t = await createTestDb();
  [ops, comp, comp2, md] = await Promise.all([makeStaff(t.db, { roles: ['OPERATIONS'] }), makeStaff(t.db, { roles: ['COMPLIANCE'] }), makeStaff(t.db, { roles: ['COMPLIANCE'] }), makeStaff(t.db, { roles: ['MD'] })]);
});
afterAll(async () => { await t.drop(); });

describe('Stage 10 · B — document mismatches', () => {
  it('gate unset / block / warn; clear by a non-uploader; a new mismatch comes back', async () => {
    const [c] = await t.db.insert(customers).values({ cid: 'CID9401', branchId: ops.actor.branchId, fullName: 'Kumar Selvam', nameNormalised: 'kumar selvam', dob: '1980-05-01' }).returning();
    await expect(assertMismatchGate(t.db, c!.id)).resolves.toEqual({ warning: null });
    const pan = await uploadCustomerDocument(t.db, s3, ops.actor, { customerId: c!.id, type: 'PAN', file: jpeg() });
    await confirmDocumentFields(t.db, ops.actor, pan.documentId, { name: 'RAJA MANI', fatherName: '', dob: '1980-05-01', pan: 'ABCPE1234G' });
    const codes = await listDocumentMismatches(t.db, comp.actor, c!.id);
    expect(codes.length).toBeGreaterThan(0);
    expect((await mismatchQueue(t.db, comp.actor)).map((m) => m.cid)).toEqual(['CID9401']);
    await expect(assertMismatchGate(t.db, c!.id)).rejects.toBeInstanceOf(ValidationError);
    await updateSetting(t.db, md.actor, 'kyc.mismatchAction', { mode: 'BLOCK_UNTIL_CLEARED' });
    await expect(assertMismatchGate(t.db, c!.id)).rejects.toBeInstanceOf(ConflictError);
    await updateSetting(t.db, md.actor, 'kyc.mismatchAction', { mode: 'WARN_ONLY' });
    await expect(assertMismatchGate(t.db, c!.id)).resolves.toEqual({ warning: codes });
    await updateSetting(t.db, md.actor, 'kyc.mismatchAction', { mode: 'BLOCK_UNTIL_CLEARED' });
    // A Compliance person who uploaded one of the documents cannot clear.
    await uploadCustomerDocument(t.db, s3, comp2.actor, { customerId: c!.id, type: 'PHOTO', file: jpeg() });
    await expect(clearDocumentMismatches(t.db, comp2.actor, c!.id, 'Same person, nickname')).rejects.toBeInstanceOf(TwoPersonViolation);
    await clearDocumentMismatches(t.db, comp.actor, c!.id, 'Same person, nickname on PAN');
    await expect(assertMismatchGate(t.db, c!.id)).resolves.toEqual({ warning: null });
    expect(await mismatchQueue(t.db, comp.actor)).toEqual([]);
    await expect(clearDocumentMismatches(t.db, comp.actor, c!.id, 'Again and again')).rejects.toBeInstanceOf(ConflictError);
    // A new document with another difference brings the mismatch back.
    const pan2 = await uploadCustomerDocument(t.db, s3, ops.actor, { customerId: c!.id, type: 'PAN', file: jpeg() });
    await confirmDocumentFields(t.db, ops.actor, pan2.documentId, { name: 'KUMAR SELVAM', fatherName: '', dob: '1979-01-01', pan: 'ABCPE1234G' });
    await expect(assertMismatchGate(t.db, c!.id)).rejects.toBeInstanceOf(ConflictError);
  });
});
