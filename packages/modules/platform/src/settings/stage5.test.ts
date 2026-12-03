// Stage 5 (takeovers & takeover funding) settings: every SL 5#n rule is a required MD setting with no default (spec §7)
// and refuses with its own plain message until an MD saves it; the DigitalVetri defaults (DV 5.nnn) read their cited
// values; sla.hours.takeoverOpen stays readable but is hidden (replaced by takeover.escalation).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { TAKEOVER_FUNDING_ALERTS_DV, TAKEOVER_LISTS_DV, TAKEOVER_OPERATIONS_DV } from '@mmgc/domain';
import {
  HIDDEN_SLA_FIELDS, REQUIRED_SETTING_KEYS, SETTINGS, STAGE5_DV_SETTING_KEYS, STAGE5_REQUIRED_CHECKLISTS, STAGE5_REQUIRED_SETTING_KEYS, parseSettingValue,
} from './registry';
import { SettingNotSetError, getRequiredSetting, getSetting } from './service';
import { STAGE5_TEST_SETTINGS, makeStaff, saveStage5TestSettings } from '../testing/fixtures';
import { ValidationError } from '../errors';

describe('Stage 5 setting keys', () => {
  it('are all required with no default and their own plain message naming the MD and Settings', () => {
    const messages = new Set<string>();
    for (const k of STAGE5_REQUIRED_SETTING_KEYS) {
      expect(REQUIRED_SETTING_KEYS, k).toContain(k);
      expect(SETTINGS[k].default, k).toBeNull();
      expect(SETTINGS[k].notSetMessage, k).toMatch(/^An MD must .+ in Settings/);
      messages.add(SETTINGS[k].notSetMessage!);
    }
    expect(STAGE5_REQUIRED_SETTING_KEYS).toHaveLength(26);
    expect(messages.size).toBe(26);
  });
  it('accept their TEST value (not an MMGC rule), never null', () => {
    for (const k of STAGE5_REQUIRED_SETTING_KEYS) {
      expect(() => parseSettingValue(k, STAGE5_TEST_SETTINGS[k]), k).not.toThrow();
      expect(() => parseSettingValue(k, null), k).toThrow(ValidationError);
    }
  });
  it('refuse a cheque or DD as a way to pay a lender (PO: bank, UPI, cash only), and cash without its cap', () => {
    expect(() => parseSettingValue('takeover.paymentModes', { modes: ['CHEQUE'], cashMaxPaise: null })).toThrow(ValidationError);
    expect(() => parseSettingValue('takeover.paymentModes', { modes: ['DD'], cashMaxPaise: null })).toThrow(ValidationError);
    expect(() => parseSettingValue('takeover.paymentModes', { modes: ['CASH'], cashMaxPaise: null })).toThrow(ValidationError);
    expect(() => parseSettingValue('takeover.paymentModes', { modes: ['BANK', 'CASH'], cashMaxPaise: '5000000' })).not.toThrow();
  });
  it('refuse an escalation ladder out of order and approval limits where one MD is below the OH', () => {
    expect(() => parseSettingValue('takeover.escalation', { completeWithinHours: 48, ownerAfterHours: 8, departmentHeadAfterHours: 4, ohAfterHours: 24, mdsAfterHours: 48 }))
      .toThrow(ValidationError);
    expect(() => parseSettingValue('takeover.approvalLimits', {
      takeover: { ohMaxPaise: '200', oneMdMaxPaise: '100' }, funded: { kind: 'SAME' }, paymentCorrection: { accountsHeadAndOhMaxPaise: '1' },
    })).toThrow(ValidationError);
  });
  it('DigitalVetri defaults read their cited values (DV 5.072 … 5.161) and are editable defaults, not required', () => {
    expect(STAGE5_DV_SETTING_KEYS).toEqual(['takeover.operations', 'takeover.lists', 'takeoverFunding.alerts']);
    for (const k of STAGE5_DV_SETTING_KEYS) expect(SETTINGS[k].required, k).toBe(false);
    expect(SETTINGS['takeover.operations'].default).toEqual(TAKEOVER_OPERATIONS_DV);
    expect(TAKEOVER_OPERATIONS_DV).toMatchObject({ approvalValidityDays: 1, paymentCutoff: '14:00', mdRepeatHours: 6, ageGroupHours: [6, 24, 72] });
    expect(SETTINGS['takeover.lists'].default).toEqual(TAKEOVER_LISTS_DV);
    expect(SETTINGS['takeoverFunding.alerts'].default).toEqual(TAKEOVER_FUNDING_ALERTS_DV);
    expect(TAKEOVER_FUNDING_ALERTS_DV).toEqual({ ohAfterHoursLate: 4, mdsAfterHoursLate: 24, repeatEveryHours: 6 });
  });
  it('sla.hours.takeoverOpen stays readable but is hidden (replaced by takeover.escalation)', () => {
    expect(HIDDEN_SLA_FIELDS).toContain('takeoverOpen');
    expect(parseSettingValue('sla.hours', SETTINGS['sla.hours'].default).takeoverOpen).toBe(48);
  });
  it('the takeover checklists are named (SL 5#6)', () => expect(STAGE5_REQUIRED_CHECKLISTS).toEqual(['TAKEOVER', 'TAKEOVER_FUNDING']));
});

describe('Stage 5 settings while unset, then saved', () => {
  let t: TestDb;
  beforeAll(async () => { t = await createTestDb(); });
  afterAll(async () => { await t.drop(); });

  it('each reads null and getRequiredSetting refuses with its own message', async () => {
    for (const k of STAGE5_REQUIRED_SETTING_KEYS) {
      expect(await getSetting(t.db, k), k).toBeNull();
      const err = await getRequiredSetting(t.db, k).catch((e: unknown) => e);
      expect(err, k).toBeInstanceOf(SettingNotSetError);
      expect((err as Error).message, k).toBe(SETTINGS[k].notSetMessage);
    }
  });
  it('saveStage5TestSettings saves each TEST value and the takeover checklists (idempotent)', async () => {
    const md = await makeStaff(t.db, { roles: ['MD'] });
    await saveStage5TestSettings(t.db, md.id);
    await saveStage5TestSettings(t.db, md.id);
    for (const k of STAGE5_REQUIRED_SETTING_KEYS) expect(await getRequiredSetting(t.db, k), k).toEqual(STAGE5_TEST_SETTINGS[k]);
    const lists = await getSetting(t.db, 'documents.checklists');
    expect(lists.map((c) => c.requestType)).toEqual(expect.arrayContaining(['TAKEOVER', 'TAKEOVER_FUNDING']));
  });
});
