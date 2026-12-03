// Stage 5 contracts: requireTakeoverSetting refuses with the setting's own message and raises one takeover.settingsMissing
// per key for MDs; buildSettingsSnapshot copies exactly the money rules (funded ones only for funded takeovers, refused
// while takeoverFunding.enabled is off).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { actionItems, and, eq, isNull } from '@mmgc/db';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { SETTINGS, SettingNotSetError, ValidationError } from '@mmgc/platform';
import { STAGE5_TEST_SETTINGS, makeStaff, saveStage5TestSettings } from '@mmgc/platform/testing';
import { TAKEOVER_FUNDING_OFF_MESSAGE, buildSettingsSnapshot, requireTakeoverSetting } from './settings';

let t: TestDb;
beforeAll(async () => { t = await createTestDb(); });
afterAll(async () => { await t.drop(); });

describe('requireTakeoverSetting', () => {
  it('refuses while unset with the setting\'s own message and raises one MD item per key', async () => {
    const err = await requireTakeoverSetting(t.db, 'takeover.estimate').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SettingNotSetError);
    expect((err as Error).message).toBe(SETTINGS['takeover.estimate'].notSetMessage);
    await requireTakeoverSetting(t.db, 'takeover.estimate').catch(() => undefined);
    const open = await t.db.select().from(actionItems)
      .where(and(eq(actionItems.dedupeKey, 'takeover.settingsMissing:takeover.estimate'), isNull(actionItems.doneAt)));
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({ kind: 'takeover.settingsMissing', assigneeRole: 'MD' });
  });
});

describe('buildSettingsSnapshot', () => {
  it('copies the money rules; funding rules only for a funded takeover', async () => {
    const md = await makeStaff(t.db, { roles: ['MD'] });
    await saveStage5TestSettings(t.db, md.id);
    const now = new Date('2026-12-03T05:00:00Z');
    const s = await buildSettingsSnapshot(t.db, { funded: false, now });
    expect(s).toMatchObject({ estimate: STAGE5_TEST_SETTINGS['takeover.estimate'], fee: STAGE5_TEST_SETTINGS['takeover.fee'], funding: null, copiedAt: now.toISOString() });
    const f = await buildSettingsSnapshot(t.db, { funded: true, now });
    expect(f.funding).toMatchObject({ charge: STAGE5_TEST_SETTINGS['takeoverFunding.charge'], chargePayer: { kind: 'CUSTOMER' } });
    await saveStage5TestSettings(t.db, md.id, { 'takeoverFunding.enabled': false });
    await expect(buildSettingsSnapshot(t.db, { funded: true })).rejects.toThrow(TAKEOVER_FUNDING_OFF_MESSAGE);
    await expect(buildSettingsSnapshot(t.db, { funded: true })).rejects.toThrow(ValidationError);
  });
});
