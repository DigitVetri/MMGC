import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { isRaisedException, settings, sql } from '@mmgc/db';
import { makeStaff } from '../testing/fixtures';
import {
  ConflictError, ForbiddenError, ValidationError, getSetting, listAudit, listSettings, settingHistory, updateSetting,
} from '../index';

let t: TestDb;
let md: Awaited<ReturnType<typeof makeStaff>>;
beforeAll(async () => {
  t = await createTestDb();
  md = await makeStaff(t.db, { roles: ['MD'], name: 'Senthil MD' });
});
afterAll(async () => { await t.drop(); });

describe('settings', () => {
  it('returns defaults before anything is saved', async () => {
    expect(await getSetting(t.db, 'ltv.bands')).toEqual({ safeBelowBps: 9000, watchBelowBps: 10000, highBelowBps: 12000 });
    expect((await getSetting(t.db, 'gold.purities')).map((p) => p.ppt)).toEqual([999, 916, 750]);
  });

  it('saves a new version, audits before/after and keeps history', async () => {
    const r = await updateSetting(t.db, md.actor, 'ltv.bands', { safeBelowBps: 8500, watchBelowBps: 9000, highBelowBps: 9500 }, 'Proposal bands');
    expect(r.version).toBe(1);
    await updateSetting(t.db, md.actor, 'ltv.bands', { safeBelowBps: 9000, watchBelowBps: 10000, highBelowBps: 12000 });
    expect((await getSetting(t.db, 'ltv.bands')).safeBelowBps).toBe(9000);
    const hist = await settingHistory(t.db, 'ltv.bands');
    expect(hist.map((h) => h.version)).toEqual([2, 1]);
    expect(hist[0]!.createdByName).toBe('Senthil MD');
    const audit = await listAudit(t.db, { entityType: 'setting', entityId: 'ltv.bands' });
    expect(audit[1]!.reason).toBe('Proposal bands');
    expect(audit[1]!.before).toEqual({ safeBelowBps: 9000, watchBelowBps: 10000, highBelowBps: 12000 });
    expect((await listSettings(t.db)).find((s) => s.key === 'ltv.bands')?.version).toBe(2);
  });

  it('validates values', async () => {
    await expect(updateSetting(t.db, md.actor, 'ltv.bands', { safeBelowBps: 9000, watchBelowBps: 8000, highBelowBps: 12000 })).rejects.toThrow(ValidationError);
    await expect(updateSetting(t.db, md.actor, 'whatsapp.templates', { reminder: 'Dear {name}, pay {amount} now please' })).rejects.toThrow(ValidationError);
    await expect(updateSetting(t.db, md.actor, 'cash.limits', { receiptBlockAtPaise: '-5', loanCashBlockAtPaise: '2000000' })).rejects.toThrow(ValidationError);
    await expect(
      updateSetting(t.db, md.actor, 'loan.series', [
        { concernCode: 'GRC', loanType: 'GOLD', prefix: 'GRC ', nextNumber: 5971, padding: 0 },
        { concernCode: 'GRC', loanType: 'GOLD', prefix: 'G', nextNumber: 1, padding: 0 },
      ]),
    ).rejects.toThrow(ValidationError);
  });

  it('only MDs can change settings', async () => {
    const it_ = await makeStaff(t.db, { roles: ['IT_ADMIN'] });
    await expect(updateSetting(t.db, it_.actor, 'company', { name: 'x', legalName: 'y', address: '', phone: '', gstin: '' })).rejects.toThrow(ForbiddenError);
  });

  it('settings rows cannot be edited or deleted', async () => {
    await expect(t.db.execute(sql`UPDATE settings SET version = 99`)).rejects.toSatisfy(isRaisedException);
    await expect(t.db.delete(settings)).rejects.toSatisfy(isRaisedException);
  });

  it('reports a concurrent edit as a conflict', async () => {
    const value = { name: 'MMGC', legalName: 'Max O Max Gold Consulting Pvt. Ltd.', address: 'Coimbatore', phone: '', gstin: '' };
    const results = await Promise.allSettled([
      updateSetting(t.db, md.actor, 'company', value),
      updateSetting(t.db, md.actor, 'company', value),
    ]);
    const rejected = results.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
    for (const r of rejected) expect(r.reason).toBeInstanceOf(ConflictError);
  });
});
