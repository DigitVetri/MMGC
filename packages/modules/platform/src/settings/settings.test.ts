import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { auditLog, eq, isRaisedException, settings, sql } from '@mmgc/db';
import { makeStaff } from '../testing/fixtures';
import {
  ConflictError, ForbiddenError, NotFoundError, ValidationError, getSetting, listAudit, listSettings, settingHistory, updateSetting,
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
    expect(await getSetting(t.db, 'ltv.bands')).toEqual({ safeBelowBps: 9000, watchBelowBps: 10000, highBelowBps: 10500, criticalBelowBps: 11000 });
    expect((await getSetting(t.db, 'gold.purities')).map((p) => p.ppt)).toEqual([999, 916, 750]);
  });

  it('saves a new version, audits before/after and keeps history', async () => {
    const r = await updateSetting(t.db, md.actor, 'ltv.bands', { safeBelowBps: 8500, watchBelowBps: 9000, highBelowBps: 9500, criticalBelowBps: 9800 }, 'Proposal bands');
    expect(r.version).toBe(1);
    await updateSetting(t.db, md.actor, 'ltv.bands', { safeBelowBps: 9000, watchBelowBps: 10000, highBelowBps: 10500, criticalBelowBps: 11000 });
    expect((await getSetting(t.db, 'ltv.bands')).safeBelowBps).toBe(9000);
    const hist = await settingHistory(t.db, 'ltv.bands');
    expect(hist.map((h) => h.version)).toEqual([2, 1]);
    expect(hist[0]!.createdByName).toBe('Senthil MD');
    const audit = await listAudit(t.db, { entityType: 'setting', entityId: 'ltv.bands' });
    expect(audit[1]!.reason).toBe('Proposal bands');
    expect(audit[1]!.before).toEqual({ safeBelowBps: 9000, watchBelowBps: 10000, highBelowBps: 10500, criticalBelowBps: 11000 });
    expect((await listSettings(t.db)).find((s) => s.key === 'ltv.bands')?.version).toBe(2);
  });

  it('validates values', async () => {
    await expect(updateSetting(t.db, md.actor, 'ltv.bands', { safeBelowBps: 9000, watchBelowBps: 8000, highBelowBps: 10500, criticalBelowBps: 11000 })).rejects.toThrow(ValidationError);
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

  it('settings rows cannot be edited, deleted or truncated', async () => {
    await t.db.insert(settings).values({ key: 'sla.hours', version: 1, value: { approvalOh: 24, approvalMd: 24, takeoverOpen: 48, goldInTransit: 4 }, createdBy: md.actor.staffId });
    await expect(t.db.execute(sql`UPDATE settings SET version = 99`)).rejects.toSatisfy(isRaisedException);
    await expect(t.db.delete(settings)).rejects.toSatisfy(isRaisedException);
    await expect(t.db.execute(sql`TRUNCATE settings`)).rejects.toSatisfy(isRaisedException);
  });

  it('reports a concurrent edit as a conflict (deterministic)', async () => {
    // Both transactions read the same current version, then wait until the other has also read
    // before inserting, so they always collide on the same (key, version).
    let arrived = 0;
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const barrier = async () => { if (++arrived === 2) release(); if (arrived <= 2) await gate; };
    const racing = {
      transaction: (fn: (tx: unknown) => Promise<unknown>) =>
        t.db.transaction((tx) =>
          fn(new Proxy(tx, {
            get(target, prop, recv) {
              if (prop !== 'insert') return Reflect.get(target, prop, recv);
              return (...a: unknown[]) => {
                const b = (target.insert as (...x: unknown[]) => { values: (v: unknown) => unknown })(...a);
                return { values: async (v: unknown) => { await barrier(); return b.values(v); } };
              };
            },
          })),
        ),
    } as unknown as typeof t.db;
    const value = { name: 'MMGC', legalName: 'Max O Max Gold Consulting Pvt. Ltd.', address: 'Coimbatore', phone: '', gstin: '' };
    const results = await Promise.allSettled([
      updateSetting(racing, md.actor, 'company', value),
      updateSetting(racing, md.actor, 'company', value),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
    expect(rejected).toHaveLength(1);
    expect(rejected[0]!.reason).toBeInstanceOf(ConflictError);
    const versions = (await settingHistory(t.db, 'company')).map((h) => h.version);
    expect(new Set(versions).size).toBe(versions.length);
  });

  it('treats prototype property names as unknown settings', async () => {
    for (const key of ['toString', 'constructor']) {
      await expect(updateSetting(t.db, md.actor, key as never, {})).rejects.toThrow(NotFoundError);
      await expect(getSetting(t.db, key as never)).rejects.toThrow(NotFoundError);
      await expect(settingHistory(t.db, key as never)).rejects.toThrow(NotFoundError);
    }
  });

  it('validates paise strings, limits, purity labels and templates', async () => {
    const bad = (key: never, v: unknown) => expect(updateSetting(t.db, md.actor, key, v)).rejects.toThrow(ValidationError);
    await bad('approval.limits' as never, { ohMaxPaise: '007' });
    await bad('approval.limits' as never, { ohMaxPaise: '0' });
    await bad('cash.limits' as never, { receiptBlockAtPaise: '0', loanCashBlockAtPaise: '100' });
    await bad('cash.limits' as never, { receiptBlockAtPaise: '100', loanCashBlockAtPaise: '0' });
    await bad('gold.purities' as never, [{ ppt: 999, label: 'Fine' }, { ppt: 916, label: 'fine ' }]);
    for (const reminder of [
      'Dear {}, please pay soon', 'Dear {na me}, please pay', 'Dear {name, please pay soon',
      'Dear name}, please pay soon', 'Dear {{name}}, please pay', 'Dear { name }, please pay',
    ]) await bad('whatsapp.templates' as never, { reminder });
    await expect(updateSetting(t.db, md.actor, 'whatsapp.templates', { reminder: 'Dear {name}, from {staff}{company}, pay ₹{due}' })).resolves.toBeTruthy();
  });

  it('falls back to the default when a stored value is invalid', async () => {
    await t.db.insert(settings).values({ key: 'ltv.bands', version: 50, value: { nonsense: true }, createdBy: md.actor.staffId });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      expect(await getSetting(t.db, 'ltv.bands')).toEqual({ safeBelowBps: 9000, watchBelowBps: 10000, highBelowBps: 10500, criticalBelowBps: 11000 });
      const l = (await listSettings(t.db)).find((s) => s.key === 'ltv.bands')!;
      expect(l.value).toEqual({ safeBelowBps: 9000, watchBelowBps: 10000, highBelowBps: 10500, criticalBelowBps: 11000 });
      expect(l.version).toBe(50);
      expect(warn).toHaveBeenCalled();
      expect(JSON.stringify(warn.mock.calls)).not.toContain('nonsense');
    } finally { warn.mockRestore(); }
  });

  it('refuses a save based on a stale version (optimistic concurrency)', async () => {
    const v = (await listSettings(t.db)).find((x) => x.key === 'sla.hours')!.version;
    const value = { approvalOh: 12, approvalMd: 24, takeoverOpen: 48, goldInTransit: 4 };
    await expect(updateSetting(t.db, md.actor, 'sla.hours', value, 'first', v)).resolves.toEqual({ version: v + 1 });
    const stale = await updateSetting(t.db, md.actor, 'sla.hours', { ...value, approvalOh: 6 }, 'second', v).catch((e: unknown) => e);
    expect(stale).toBeInstanceOf(ConflictError);
    expect((stale as Error).message).toBe('Someone else changed this since you opened it. Reload to see the latest, then try again.');
    expect((await getSetting(t.db, 'sla.hours')).approvalOh).toBe(12);
    // A never-saved key is at version 0.
    await expect(updateSetting(t.db, md.actor, 'approval.limits', { ohMaxPaise: '100' }, undefined, 1)).rejects.toThrow(ConflictError);
    await expect(updateSetting(t.db, md.actor, 'approval.limits', { ohMaxPaise: '100' }, undefined, 0)).resolves.toEqual({ version: 1 });
  });

  it('records the actor IP on the audit row', async () => {
    await updateSetting(t.db, { ...md.actor, ip: '192.0.2.30' }, 'company', { name: 'MMGC', legalName: 'L', address: '', phone: '', gstin: '' });
    const [row] = await t.db.select({ ip: auditLog.ip }).from(auditLog).where(eq(auditLog.entityId, 'company')).orderBy(sql`seq DESC`).limit(1);
    expect(row!.ip).toBe('192.0.2.30');
  });

  it('paise settings refuse amounts over 15 digits', async () => {
    await expect(updateSetting(t.db, md.actor, 'approval.limits', { ohMaxPaise: '1' + '0'.repeat(15) })).rejects.toThrow(ValidationError);
  });
});

describe('Stage 2 settings (decisions 30 Nov)', () => {
  it('limits start at today\'s values: 20 reveals a day, 60 duplicate checks an hour, 5 numbers, 30 AI reads an hour; Tamil', async () => {
    const db = (await createTestDb());
    try {
      expect(await getSetting(db.db, 'customers.limits')).toEqual({ revealsPerDay: 20, dedupeChecksPerHour: 60, phonesPerCustomer: 5, aiReadsPerHour: 30 });
      expect(await getSetting(db.db, 'customers.defaultLanguage')).toBe('ta');
      expect(await getSetting(db.db, 'imports.rowDataRetentionDays')).toBe(90);
    } finally { await db.drop(); }
  });
  it('the flagged-customer loan policy and the uploader self-verify switch have no default (unset until the MD chooses)', async () => {
    const db = (await createTestDb());
    try {
      expect(await getSetting(db.db, 'customers.flaggedLoanPolicy')).toBeNull();
      expect(await getSetting(db.db, 'documents.uploaderMayVerify')).toBeNull();
      const mdx = await makeStaff(db.db, { roles: ['MD'] });
      await updateSetting(db.db, mdx.actor, 'customers.flaggedLoanPolicy', 'WARN', 'Board decision');
      expect(await getSetting(db.db, 'customers.flaggedLoanPolicy')).toBe('WARN');
      await updateSetting(db.db, mdx.actor, 'documents.uploaderMayVerify', true);
      expect(await getSetting(db.db, 'documents.uploaderMayVerify')).toBe(true);
    } finally { await db.drop(); }
  });
  it('bounds are validated', async () => {
    const ok = { revealsPerDay: 20, dedupeChecksPerHour: 60, phonesPerCustomer: 5, aiReadsPerHour: 30 };
    for (const bad of [{ revealsPerDay: 0 }, { revealsPerDay: 201 }, { dedupeChecksPerHour: 0 }, { phonesPerCustomer: 0 }, { phonesPerCustomer: 11 }, { aiReadsPerHour: 501 }, { revealsPerDay: 1.5 }]) {
      await expect(updateSetting(t.db, md.actor, 'customers.limits', { ...ok, ...bad })).rejects.toThrow(ValidationError);
    }
    await expect(updateSetting(t.db, md.actor, 'customers.flaggedLoanPolicy', 'ALLOW')).rejects.toThrow(ValidationError);
    await expect(updateSetting(t.db, md.actor, 'customers.defaultLanguage', 'hi')).rejects.toThrow(ValidationError);
    await expect(updateSetting(t.db, md.actor, 'imports.rowDataRetentionDays', 0)).rejects.toThrow(ValidationError);
    await expect(updateSetting(t.db, md.actor, 'documents.uploaderMayVerify', 'yes')).rejects.toThrow(ValidationError);
  });
});
