import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { auditLog } from '@mmgc/db';
import { listAudit, recordAudit, scrubText, toAuditJson, verifyAuditChain } from './audit';
import { isValidAadhaar } from '@mmgc/domain';
import { makeStaff } from './testing/fixtures';

let t: TestDb;
beforeAll(async () => { t = await createTestDb(); });
afterAll(async () => { await t.drop(); });

describe('audit service', () => {
  it('records bigint values as strings and lists newest first with actor name', async () => {
    const s = await makeStaff(t.db, { roles: ['MD'], name: 'Ravi MD' });
    await recordAudit(t.db, { actorStaffId: s.id, action: 'test.first', entityType: 'thing', entityId: '1', after: { amount: 12345n } });
    await recordAudit(t.db, { actorStaffId: s.id, action: 'test.second', entityType: 'thing', entityId: '1', before: { a: 1 }, after: { a: 2 }, reason: 'fix' });
    const rows = await listAudit(t.db, { entityType: 'thing', entityId: '1' });
    expect(rows.map((r) => r.action)).toEqual(['test.second', 'test.first']);
    expect(rows[1]!.after).toEqual({ amount: '12345' });
    expect(rows[0]!.actorName).toBe('Ravi MD');
    expect(await verifyAuditChain(t.db)).toBeNull();
  });
  it('filters by action prefix and pages with beforeSeq', async () => {
    const all = await listAudit(t.db, { actionPrefix: 'test.' });
    const older = await listAudit(t.db, { actionPrefix: 'test.', beforeSeq: all[0]!.seq });
    expect(older.map((r) => r.action)).toEqual(['test.first']);
  });
  it('masks values again when listing, so an old or hand-written row never shows a secret', async () => {
    await t.db.insert(auditLog).values({
      action: 'test.legacy', entityType: 'legacy', after: { aadharNo: '234123412346', note: 'id 2341 2341 2346', name: 'Kumar' }, reason: 'PAN ABCPE1234F',
    });
    const [row] = await listAudit(t.db, { entityType: 'legacy' });
    expect(row!.after).toEqual({ aadharNo: '***', note: 'id ***', name: 'Kumar' });
    expect(row!.reason).toBe('PAN ***');
  });
});

describe('H (3b integration): a UUID is never masked as an Aadhaar number', () => {
  // The first Verhoeff-valid 12-digit numbers from a start — what a UUID's last group (or three middle groups) can hold.
  const valid = (from: bigint, n: number) => {
    const out: string[] = [];
    for (let x = from; out.length < n; x++) if (isValidAadhaar(x.toString())) out.push(x.toString());
    return out;
  };
  it('a UUID whose last group is 12 Verhoeff-valid digits keeps its id (stored results / audit rows stay readable)', () => {
    for (const tail of valid(234_567_890_120n, 5)) {
      const id = `3f2b9c1e-7a4d-4b8e-9c21-${tail}`;
      expect(scrubText(`paymentId ${id}`)).toBe(`paymentId ${id}`);
      expect(toAuditJson({ requestedById: id })).toEqual({ requestedById: id });
    }
  });
  it('three all-digit middle groups of a UUID are kept too', () => {
    const [d] = valid(234_567_890_120n, 1);
    const id = `3f2b9c1e-${d!.slice(0, 4)}-${d!.slice(4, 8)}-${d!.slice(8)}-0123456789ab`;
    expect(scrubText(id)).toBe(id);
  });
  it('a real Aadhaar number in text is still masked (alone, grouped, after a word or a file-name separator)', () => {
    const [a] = valid(234_567_890_120n, 1);
    for (const s of [a!, `${a!.slice(0, 4)} ${a!.slice(4, 8)} ${a!.slice(8)}`, `Aadhaar ${a}`, `scan_${a}.jpg`, `aadhaar-${a}`]) {
      expect(scrubText(s), s).not.toContain(a!.slice(4, 8));
    }
  });
});

describe('H: scrub property — ids are never masked, Aadhaar numbers always are', () => {
  it('5,000 random UUIDs (half with an all-digit last group) pass through unchanged; a valid Aadhaar beside them is masked', () => {
    const aadhaar: string[] = [];
    for (let x = 234_567_890_120n; aadhaar.length < 20; x++) if (isValidAadhaar(x.toString())) aadhaar.push(x.toString());
    for (let i = 0; i < 5_000; i++) {
      let id: string = crypto.randomUUID();
      if (i % 2 === 0) id = `${id.slice(0, 24)}${aadhaar[i % aadhaar.length]}`;
      const a = aadhaar[(i * 7) % aadhaar.length]!;
      const out = scrubText(`id ${id} and Aadhaar ${a}`);
      expect(out.startsWith(`id ${id} and Aadhaar `), id).toBe(true);
      expect(out.slice(`id ${id} and Aadhaar `.length), id).not.toContain(a);
    }
  });
});
