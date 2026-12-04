import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { settings } from '@mmgc/db';
import { REQUIRED_SETTING_KEYS, SETTINGS, parseSettingValue, STAGE3B_REQUIRED_SETTING_KEYS, STAGE5_REQUIRED_SETTING_KEYS, STAGE6_REQUIRED_SETTING_KEYS, STAGE7_REQUIRED_SETTING_KEYS, STAGE8_REQUIRED_SETTING_KEYS, STAGE9_REQUIRED_SETTING_KEYS } from './registry';
import { SettingNotSetError, SettingUnreadableError, getRequiredSetting, getSetting, getSettingStrict, listSettings } from './service';
import { ValidationError } from '../errors';

describe('Stage 3a setting keys', () => {
  it('workflow.escalation: hours after the deadline per level — person, then department head, then the OH', () => {
    expect(parseSettingValue('workflow.escalation', SETTINGS['workflow.escalation'].default)).toEqual({ personAfterHours: 0, departmentHeadAfterHours: 2, ohAfterHours: 4 });
    // Older saved values (no personAfterHours) still read.
    expect(parseSettingValue('workflow.escalation', { departmentHeadAfterHours: 2, ohAfterHours: 4 })).toEqual({ personAfterHours: 0, departmentHeadAfterHours: 2, ohAfterHours: 4 });
    expect(() => parseSettingValue('workflow.escalation', { personAfterHours: 0, departmentHeadAfterHours: 5, ohAfterHours: 4 })).toThrow(ValidationError);
    expect(() => parseSettingValue('workflow.escalation', { personAfterHours: 3, departmentHeadAfterHours: 2, ohAfterHours: 4 })).toThrow(ValidationError);
  });
  it('required settings have no default (one mechanism): approval limit, best-fit rule, gold-rate age, role departments, flagged-loan policy, uploader self-verify', () => {
    // approval.limits (integration): the Stage 1 ₹2,00,000 OH limit was an assumed MMGC number, so it has no default.
    expect([...REQUIRED_SETTING_KEYS].filter((k) => !k.startsWith('custody.') && !k.startsWith('insurance.')
      && !(STAGE3B_REQUIRED_SETTING_KEYS as readonly string[]).includes(k) && !(STAGE5_REQUIRED_SETTING_KEYS as readonly string[]).includes(k) && !(STAGE6_REQUIRED_SETTING_KEYS as readonly string[]).includes(k) && !(STAGE7_REQUIRED_SETTING_KEYS as readonly string[]).includes(k) && !(STAGE8_REQUIRED_SETTING_KEYS as readonly string[]).includes(k) && !(STAGE9_REQUIRED_SETTING_KEYS as readonly string[]).includes(k)).sort()).toEqual(['appraisal.bestFitRule', 'appraisal.maxRateAgeDays', 'approval.limits', 'customers.flaggedLoanPolicy', 'documents.uploaderMayVerify', 'org.roleDepartments']);
    for (const k of REQUIRED_SETTING_KEYS) expect(SETTINGS[k].default).toBeNull();
    expect(parseSettingValue('appraisal.bestFitRule', 'LOWEST_RATE')).toBe('LOWEST_RATE');
    expect(() => parseSettingValue('appraisal.bestFitRule', null)).toThrow(ValidationError);
    expect(() => parseSettingValue('appraisal.bestFitRule', 'HIGHEST')).toThrow(ValidationError);
    expect(parseSettingValue('appraisal.maxRateAgeDays', 0)).toBe(0);
    expect(() => parseSettingValue('appraisal.maxRateAgeDays', -1)).toThrow(ValidationError);
    // Bound 0–365 (integration: the 30-day cap was an assumption).
    expect(parseSettingValue('appraisal.maxRateAgeDays', 365)).toBe(365);
    expect(() => parseSettingValue('appraisal.maxRateAgeDays', 366)).toThrow(ValidationError);
    expect(() => parseSettingValue('appraisal.maxRateAgeDays', 1.5)).toThrow(ValidationError);
    expect(parseSettingValue('approval.limits', { ohMaxPaise: '5000000' })).toEqual({ ohMaxPaise: '5000000' });
    expect(() => parseSettingValue('approval.limits', null)).toThrow(ValidationError);
    expect(() => parseSettingValue('approval.limits', { ohMaxPaise: '0' })).toThrow(ValidationError);
    expect(parseSettingValue('org.roleDepartments', { APPRAISER: 'APPRAISAL', ACCOUNTS: 'ACCOUNTS' })).toEqual({ APPRAISER: 'APPRAISAL', ACCOUNTS: 'ACCOUNTS' });
    expect(() => parseSettingValue('org.roleDepartments', {})).toThrow(ValidationError);
    expect(() => parseSettingValue('org.roleDepartments', { NOBODY: 'APPRAISAL' })).toThrow(ValidationError);
  });
  it('sla.hours gains the appraisal check and payout steps; older saved values still read', () => {
    const old = { approvalOh: 24, approvalMd: 24, takeoverOpen: 48, goldInTransit: 4 };
    expect(parseSettingValue('sla.hours', old)).toEqual({ ...old, appraisalCheck: 4, payoutPrepare: 4, payoutCheck: 2 });
  });
  it('appraisal.jewelCategories: unique codes like CHAIN', () => {
    const v = parseSettingValue('appraisal.jewelCategories', SETTINGS['appraisal.jewelCategories'].default);
    expect(v.map((c) => c.code)).toContain('OTHER');
    expect(() => parseSettingValue('appraisal.jewelCategories', [{ code: 'A1', label: 'x' }, { code: 'A1', label: 'y' }])).toThrow(ValidationError);
    expect(() => parseSettingValue('appraisal.jewelCategories', [{ code: 'chain', label: 'x' }])).toThrow(ValidationError);
  });
  it('the cash limit default matches the DB trigger fallback (2000000 paise)', () => {
    expect(SETTINGS['cash.limits'].default.loanCashBlockAtPaise).toBe('2000000');
  });
});

describe('getSettingStrict (D6: limits fail closed)', () => {
  let t: TestDb;
  beforeAll(async () => { t = await createTestDb(); });
  afterAll(async () => { await t.drop(); });

  it('returns the default when never saved, and the stored value when valid', async () => {
    expect(await getSettingStrict(t.db, 'cash.limits')).toEqual({ receiptBlockAtPaise: '20000000', loanCashBlockAtPaise: '2000000' });
    expect(await getSettingStrict(t.db, 'approval.limits')).toBeNull(); // required: no default
    await t.db.insert(settings).values({ key: 'approval.limits', version: 1, value: { ohMaxPaise: '5000000' } });
    expect(await getSettingStrict(t.db, 'approval.limits')).toEqual({ ohMaxPaise: '5000000' });
  });
  it('throws when the stored value no longer passes the rules (getSetting would fall back to the default)', async () => {
    await t.db.insert(settings).values({ key: 'cash.limits', version: 1, value: { loanCashBlockAtPaise: 'lots' } });
    expect((await getSetting(t.db, 'cash.limits')).loanCashBlockAtPaise).toBe('2000000');
    await expect(getSettingStrict(t.db, 'cash.limits')).rejects.toThrow(SettingUnreadableError);
  });
});

describe('getRequiredSetting (no default until an MD chooses)', () => {
  let t: TestDb;
  beforeAll(async () => { t = await createTestDb(); });
  afterAll(async () => { await t.drop(); });

  it('reads null before an MD saves it, and getRequiredSetting refuses with a plain message', async () => {
    expect(await getSetting(t.db, 'appraisal.bestFitRule')).toBeNull();
    expect((await listSettings(t.db)).find((r) => r.key === 'appraisal.bestFitRule')!.value).toBeNull();
    const err = await getRequiredSetting(t.db, 'appraisal.bestFitRule').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SettingNotSetError);
    expect((err as SettingNotSetError).code).toBe('SETTING_NOT_SET');
    expect((err as Error).message).toMatch(/MD/);
  });
  it('names what waits in plain words (approval limit)', async () => {
    const err = await getRequiredSetting(t.db, 'approval.limits').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SettingNotSetError);
    expect((err as Error).message).toBe('An MD must set the OH approval limit in Settings before loan requests can be raised.');
  });
  it('returns the saved value, and fails closed on an unreadable one', async () => {
    await t.db.insert(settings).values({ key: 'appraisal.maxRateAgeDays', version: 1, value: 1 });
    expect(await getRequiredSetting(t.db, 'appraisal.maxRateAgeDays')).toBe(1);
    await t.db.insert(settings).values({ key: 'appraisal.maxRateAgeDays', version: 2, value: 'one' });
    await expect(getRequiredSetting(t.db, 'appraisal.maxRateAgeDays')).rejects.toThrow(SettingUnreadableError);
  });
});
