// Stage 4 (gold custody) settings: every rule the PDF does not state is a required MD setting with no default
// (plan §3.6). While unset, each refuses through getRequiredSetting with its own plain message; the weight tolerance
// alone reads 0 mg in the custody kernel (custodySettings, @mmgc/custody — decision 28 Nov 2026, tested there).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { actionItems, and, eq, isNull, settings } from '@mmgc/db';
import { CUSTODY_SETTING_KEYS, HIDDEN_SLA_FIELDS, REQUIRED_SETTING_KEYS, SETTINGS, parseSettingValue } from './registry';
import { SettingNotSetError, getRequiredSetting, getSetting, updateSetting } from './service';
import { createActionItem } from '../action-items';
import { makeStaff } from '../testing/fixtures';
import { ValidationError } from '../errors';

/** A valid value per key (test values — not MMGC rules). */
const SAMPLE: Record<(typeof CUSTODY_SETTING_KEYS)[number], unknown> = {
  'custody.weightToleranceMg': 10,
  'custody.handoverAlert': { receiverAfterMinutes: 10, ohAfterMinutes: 30 },
  'custody.counterToLocker': { mode: 'BY_TIME_OF_DAY', time: '18:30' },
  'custody.unfreeze': { excludeInvolvedStaff: true, allowReferenceCorrection: true },
  'custody.audit': {
    frequency: 'WEEKLY', sample: { kind: 'PERCENT_OF_LOTS', value: 5, minimumLots: 5 }, startWindow: { from: '10:00', to: '17:00' },
    completeWithinHours: 8, secondPersonRoles: ['OH', 'COMPLIANCE'],
  },
  'custody.openingLots': { sheetWeightDifference: 'FLAG_TO_OH' },
  'custody.transitAlert': { ohAfterMinutes: 60, mdAfterMinutes: 120 },
  'custody.runnerLocation': { whenUnavailable: 'ALLOW_WITH_REASON_AND_ALERT' },
  'custody.syncConflict': { freezeLot: true },
  'insurance.check': { valuationBasis: 'METAL_VALUE_LATEST_APPROVED_RATE', expiryWarningDays: 30, earlyWarningPercentOfCover: 90 },
};

describe('Stage 4 setting keys', () => {
  it('are all required with no default and a plain not-set message naming the MD', () => {
    for (const k of CUSTODY_SETTING_KEYS) {
      expect(REQUIRED_SETTING_KEYS, k).toContain(k);
      expect(SETTINGS[k].default, k).toBeNull();
      expect(SETTINGS[k].notSetMessage, k).toMatch(/^An MD must .+ in Settings/);
    }
    expect(CUSTODY_SETTING_KEYS).toHaveLength(10);
  });
  it('accept a valid value, never null', () => {
    for (const k of CUSTODY_SETTING_KEYS) {
      expect(() => parseSettingValue(k, SAMPLE[k]), k).not.toThrow();
      expect(() => parseSettingValue(k, null), k).toThrow(ValidationError);
    }
  });
  it('sla.hours.goldInTransit stays readable but is hidden (replaced by custody.transitAlert)', () => {
    expect(HIDDEN_SLA_FIELDS).toContain('goldInTransit'); // Stage 5 hides takeoverOpen too
    expect(parseSettingValue('sla.hours', SETTINGS['sla.hours'].default).goldInTransit).toBe(4);
  });
});

describe('Stage 4 settings while unset', () => {
  let t: TestDb;
  beforeAll(async () => { t = await createTestDb(); });
  afterAll(async () => { await t.drop(); });

  it('each reads null and getRequiredSetting refuses with its own message', async () => {
    for (const k of CUSTODY_SETTING_KEYS) {
      expect(await getSetting(t.db, k), k).toBeNull();
      const err = await getRequiredSetting(t.db, k).catch((e: unknown) => e);
      expect(err, k).toBeInstanceOf(SettingNotSetError);
      expect((err as Error).message, k).toBe(SETTINGS[k].notSetMessage);
    }
  });
  it('once an MD saves one, it reads back', async () => {
    await t.db.insert(settings).values({ key: 'custody.transitAlert', version: 1, value: SAMPLE['custody.transitAlert'] });
    expect(await getRequiredSetting(t.db, 'custody.transitAlert')).toEqual({ ohAfterMinutes: 60, mdAfterMinutes: 120 });
  });
});

describe('final review minor 1: the MD saving a custody setting closes its "set it in Settings" item at once', () => {
  let t: TestDb;
  beforeAll(async () => { t = await createTestDb(); });
  afterAll(async () => { await t.drop(); });
  const open = async (key: string) => t.db.select().from(actionItems).where(and(eq(actionItems.dedupeKey, key), isNull(actionItems.doneAt)));

  it('every custody key; insurance.check also clears its "cannot be read" item; other items stay', async () => {
    const md = await makeStaff(t.db, { roles: ['MD'] });
    for (const k of CUSTODY_SETTING_KEYS) {
      await createActionItem(t.db, { kind: 'custody.settingsMissing', assigneeRole: 'MD', href: '/admin/settings', params: { setting: k }, dedupeKey: `custody.settingsMissing:${k}` });
    }
    await createActionItem(t.db, { kind: 'insurance.checkBlocked', assigneeRole: 'MD', href: '/admin/settings', params: { reason: 'x' }, dedupeKey: 'insurance.checkBlocked:SETTING' });
    await createActionItem(t.db, { kind: 'insurance.checkBlocked', assigneeRole: 'MD', href: '/custody/insurance', params: { reason: 'x' }, dedupeKey: 'insurance.checkBlocked:TRANSIT' });
    for (const k of CUSTODY_SETTING_KEYS) {
      await updateSetting(t.db, md.actor, k, SAMPLE[k]);
      expect(await open(`custody.settingsMissing:${k}`), k).toEqual([]);
    }
    expect(await open('insurance.checkBlocked:SETTING')).toEqual([]);
    expect(await open('insurance.checkBlocked:TRANSIT')).toHaveLength(1);
  });
});
