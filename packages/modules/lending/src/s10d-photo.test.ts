// Stage 10 · D — the return photo check: PASS goes; unsure / no AI needs the giver's reason; a mismatch is held until an
// OH (not the checker) clears it (unset ai.jewelMismatchAction → held; WARN_ONLY → a reason); the check is used once.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FakeAiProvider } from '@mmgc/ai';
import { eq, goldLots, jewelPhotoChecks, jewels } from '@mmgc/db';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { photoOutcome } from '@mmgc/domain';
import { memoryS3 } from '@mmgc/kyc/testing';
import { ForbiddenError, newDeviceId, updateSetting, type Actor } from '@mmgc/platform';
import { startHandover } from '@mmgc/custody';
import { closeLoan } from './closing';
import { registerHandoverStarter, startHandback } from './handback';
import { checkReturnPhotos, reviewPhotoCheck } from './photo-match';
import { bookedLoan, setupClosingWorld, type ClosingWorld } from './test-support/closing-world';
import { TINY_PNG } from './test-support/part-release-photo';

let t: TestDb; let w: ClosingWorld; let giver: Actor & { deviceId: string };
const { s3, objects } = memoryS3();
const photo = () => ({ bytes: TINY_PNG, mime: 'image/png' });

beforeAll(async () => {
  process.env.S3_BUCKET_FILES ??= 'test-files';
  t = await createTestDb();
  w = await setupClosingWorld(t.db);
  giver = { ...w.locker.actor, deviceId: newDeviceId() };
  registerHandoverStarter(startHandover);
});
afterAll(async () => { await t?.drop(); });

async function closedLoan() {
  const l = await bookedLoan(t.db, w, 5);
  await closeLoan(t.db, w.ops.actor, { loanId: l.loanId, expectedTotalPaise: '9135000', mode: 'CASH' });
  const [lot] = await t.db.select({ refs: goldLots.referencePhotoKeys }).from(goldLots).where(eq(goldLots.id, l.lotId));
  const js = await t.db.select({ k: jewels.photoKeys }).from(jewels).where(eq(jewels.goldLotId, l.lotId));
  for (const k of [...lot!.refs, ...js.flatMap((j) => j.k)]) objects.set(`${process.env.S3_BUCKET_FILES}/${k}`, { body: TINY_PNG, contentType: 'image/png' });
  return l;
}
const start = (loanId: string, photoReason?: string) => startHandback(t.db, giver, { loanId, witnessStaffId: w.witness.id, photoReason });

describe('Stage 10 · D — return photo check', () => {
  it('match lines', () => {
    const cfg = { passFromPct: 85, warnFromPct: 70 };
    expect([0.85, 0.849, 0.70, 0.699].map((c) => photoOutcome({ verdict: 'SAME', confidence: c }, cfg).outcome)).toEqual(['PASS', 'WARN', 'WARN', 'MISMATCH']);
    expect(photoOutcome({ verdict: 'DIFFERENT', confidence: 0.9 }, cfg)).toEqual({ outcome: 'MISMATCH', matchPct: 10 });
    expect(photoOutcome({ verdict: 'UNSURE', confidence: 0.9 }, cfg).outcome).toBe('WARN');
    expect(photoOutcome(null, cfg).outcome).toBe('NOT_CHECKED');
  });

  it('PASS goes and is used once; AI down needs a reason', async () => {
    const l = await closedLoan();
    const c = await checkReturnPhotos(t.db, s3, new FakeAiProvider(), giver, { loanId: l.loanId, files: [photo()] });
    expect([c.outcome, c.status, c.matchPct]).toEqual(['PASS', 'PASS', 95]);
    const h = await start(l.loanId);
    expect((await t.db.select().from(jewelPhotoChecks).where(eq(jewelPhotoChecks.id, c.id)))[0]!.handoverId).toBe(h.handoverId);

    const l2 = await closedLoan();
    const d = await checkReturnPhotos(t.db, s3, new FakeAiProvider({ fail: true }), giver, { loanId: l2.loanId, files: [photo()] });
    expect([d.outcome, d.status]).toEqual(['NOT_CHECKED', 'NEEDS_REASON']);
    await expect(start(l2.loanId)).rejects.toThrow(/Say why this is the customer/);
    await start(l2.loanId, 'Customer identified, seal intact');
    expect((await t.db.select().from(jewelPhotoChecks).where(eq(jewelPhotoChecks.id, d.id)))[0]!.reason).toBe('Customer identified, seal intact');
  });

  it('a mismatch is held (setting unset) until an OH other than the checker clears it; WARN_ONLY needs a reason', async () => {
    const l = await closedLoan();
    const different = new FakeAiProvider({ photoMatch: { verdict: 'DIFFERENT', confidence: 0.9, note: 'Pendant shape differs' } });
    const c = await checkReturnPhotos(t.db, s3, different, giver, { loanId: l.loanId, files: [photo(), photo()] });
    expect([c.outcome, c.status]).toEqual(['MISMATCH', 'HELD']);
    await expect(start(l.loanId, 'It is theirs')).rejects.toThrow(/An OH must review/);
    await expect(reviewPhotoCheck(t.db, giver, { checkId: c.id, decision: 'CLEAR', reason: 'Looked at it' })).rejects.toBeInstanceOf(ForbiddenError);
    await reviewPhotoCheck(t.db, w.oh.actor, { checkId: c.id, decision: 'CLEAR', reason: 'Same pendant, photo angle' });
    await start(l.loanId);
    await expect(t.db.delete(jewelPhotoChecks).where(eq(jewelPhotoChecks.id, c.id))).rejects.toMatchObject({ cause: { message: expect.stringMatching(/never deleted/) } });

    await updateSetting(t.db, w.md.actor, 'ai.jewelMismatchAction', { mode: 'WARN_ONLY' });
    const l2 = await closedLoan();
    const d = await checkReturnPhotos(t.db, s3, different, giver, { loanId: l2.loanId, files: [photo()] });
    expect(d.status).toBe('NEEDS_REASON');
  });

  it('required: no check → refused', async () => {
    await updateSetting(t.db, w.md.actor, 'ai.photoMatch', { requiredAtReturn: true, passFromPct: 85, warnFromPct: 70 });
    const l = await closedLoan();
    await expect(start(l.loanId)).rejects.toThrow(/Photograph the gold/);
  });
});
