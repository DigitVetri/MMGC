// Stage 3b settings (plan §2 "Settings"; provisional answers of 1 Dec 2026): every money rule still to be confirmed (TBC) is a
// required MD setting with no default — while unset each refuses through getRequiredSetting with its own plain message.
// Rules answered provisionally (1.2–1.6, the product owner's answers waiting for MMGC) are not settings: the engine
// implements only that rule. The configuration
// answers (2.5, 2.7) are saved by the bootstrap (applyMmgcConfiguration), never by the registry. Operational
// placeholders keep a default.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { auditLog, eq, settings } from '@mmgc/db';
import { REQUIRED_SETTING_KEYS, SETTINGS, STAGE3B_PLACEHOLDER_SETTING_KEYS, STAGE3B_REQUIRED_SETTING_KEYS, parseSettingValue } from './registry';
import { MMGC_ANSWERED_SETTINGS, applyMmgcConfiguration } from './mmgc-configuration';
import { SettingNotSetError, getRequiredSetting, getSetting } from './service';
import { STAGE3B_TEST_SETTINGS, makeStaff, saveStage3bTestSettings } from '../testing/fixtures';
import { ValidationError } from '../errors';

describe('Stage 3b setting keys', () => {
  it('money rules are required with no default and a plain not-set message naming the MD', () => {
    for (const k of STAGE3B_REQUIRED_SETTING_KEYS) {
      expect(REQUIRED_SETTING_KEYS, k).toContain(k);
      expect(SETTINGS[k].default, k).toBeNull();
      expect(SETTINGS[k].notSetMessage, k).toMatch(/^An MD must .+ in Settings/);
    }
    expect([...STAGE3B_REQUIRED_SETTING_KEYS].sort()).toEqual([
      'closing.roundingTolerancePaise', 'ledger.interestRecognition', 'payments.backdate', 'payments.upiVpa', 'purchase.deductionAccounting', 'purchase.deductions',
      'purchase.rateBasis', 'purchase.shortfall', 'servicing.openingCorrection', 'servicing.renewal.oldLoanClosingRules', 'servicing.renewal.renewalDayInterest',
      'servicing.renewal.scheme', 'servicing.topUp',
    ]);
  });
  it('rules answered provisionally (1.2 overpayment, 1.3 interest clearing, 1.4 part release, 1.5 / 1.6 renewal) are not settings', () => {
    for (const k of ['payments.overpayment', 'servicing.interestClearing.topUp', 'servicing.interestClearing.partRelease', 'servicing.partRelease',
      'servicing.renewal.unpaidInterest', 'servicing.renewal.numbering']) expect(Object.keys(SETTINGS), k).not.toContain(k);
  });
  it("servicing.topUp is the engine's topUpRulesSchema; the renewal keys are the engine's choices", () => {
    expect(parseSettingValue('servicing.topUp', { tenure: 'KEEP_MATURITY', minimumDaysOnTopUp: 'APPLY' })).toEqual({ tenure: 'KEEP_MATURITY', minimumDaysOnTopUp: 'APPLY' });
    expect(() => parseSettingValue('servicing.topUp', { tenure: 'KEEP_MATURITY' })).toThrow(ValidationError);
    expect(parseSettingValue('servicing.renewal.oldLoanClosingRules', 'NOT_APPLY')).toBe('NOT_APPLY');
    expect(() => parseSettingValue('servicing.renewal.scheme', 'SAME_SCHEME')).toThrow(ValidationError);
    // Money review (2 Dec): the engine's own choices, no default — M-3 renewal day, I-3 opening correction.
    expect(parseSettingValue('servicing.renewal.renewalDayInterest', 'OLD_LOAN_ONLY')).toBe('OLD_LOAN_ONLY');
    expect(() => parseSettingValue('servicing.renewal.renewalDayInterest', 'NEW_LOAN_ONLY')).toThrow(ValidationError);
    expect(parseSettingValue('servicing.openingCorrection', 'REDERIVED_FROM_IMPORT')).toBe('REDERIVED_FROM_IMPORT');
    expect(() => parseSettingValue('servicing.openingCorrection', 'TYPED_BY_HAND')).toThrow(ValidationError);
    // D-5 (open, 2 Dec — controller): the purchase rate is the loan's approved gold rate or a separate buying rate; no default.
    expect(parseSettingValue('purchase.rateBasis', 'APPROVED_GOLD_RATE')).toBe('APPROVED_GOLD_RATE');
    expect(parseSettingValue('purchase.rateBasis', 'SEPARATE_BUYING_RATE')).toBe('SEPARATE_BUYING_RATE');
    expect(() => parseSettingValue('purchase.rateBasis', 'LOAN_RATE_LESS_5')).toThrow(ValidationError);
  });
  it('operational placeholders keep a default (listed in the contract report)', () => {
    expect(Object.fromEntries(STAGE3B_PLACEHOLDER_SETTING_KEYS.map((k) => [k, SETTINGS[k].default]))).toEqual({
      'servicing.renewalOfferDaysBeforeMaturity': 7, 'servicing.topUpListMinPaise': '100000', 'vehicles.insuranceReminderDays': 30,
      'policies.dailyReportTime': '08:00',
    });
  });
  it('accept the test values, never null; refuse what is not a rule', () => {
    for (const k of STAGE3B_REQUIRED_SETTING_KEYS) {
      expect(() => parseSettingValue(k, STAGE3B_TEST_SETTINGS[k]), k).not.toThrow();
      expect(() => parseSettingValue(k, null), k).toThrow(ValidationError);
    }
    expect(() => parseSettingValue('purchase.deductions', { STONE_WEIGHT: { kind: 'FIXED', paise: '0' } })).toThrow(ValidationError); // every line
    expect(() => parseSettingValue('payments.upiVpa', 'not a vpa')).toThrow(ValidationError);
  });
  it('the provisionally answered values (2.5, 2.7) are valid settings of their keys', () => {
    for (const [k, v] of Object.entries(MMGC_ANSWERED_SETTINGS)) expect(() => parseSettingValue(k as keyof typeof MMGC_ANSWERED_SETTINGS, v), k).not.toThrow();
    expect(Object.keys(MMGC_ANSWERED_SETTINGS).sort()).toEqual(['customers.flaggedLoanPolicy', 'org.roleDepartments']);
    // 2.6: Field Runner is not in MMGC's list, so it gets no department (never guessed).
    expect(Object.keys(MMGC_ANSWERED_SETTINGS['org.roleDepartments'])).not.toContain('FIELD_RUNNER');
  });
});

describe('Stage 3b settings in the database', () => {
  let t: TestDb;
  beforeAll(async () => { t = await createTestDb(); });
  afterAll(async () => { await t.drop(); });

  it('each money rule reads null while unset and getRequiredSetting refuses with its own message', async () => {
    for (const k of STAGE3B_REQUIRED_SETTING_KEYS) {
      expect(await getSetting(t.db, k), k).toBeNull();
      const err = await getRequiredSetting(t.db, k).catch((e: unknown) => e);
      expect(err, k).toBeInstanceOf(SettingNotSetError);
      expect((err as Error).message, k).toBe(SETTINGS[k].notSetMessage);
    }
  });
  it("the bootstrap saves the provisional answers once (audited) and never overwrites an MD's choice", async () => {
    const md = await makeStaff(t.db, { roles: ['MD'] });
    await t.db.insert(settings).values({ key: 'customers.flaggedLoanPolicy', version: 1, value: 'WARN', createdBy: md.id });
    const saved = await applyMmgcConfiguration(t.db, md.id);
    expect(saved).not.toContain('customers.flaggedLoanPolicy');
    expect(await getSetting(t.db, 'customers.flaggedLoanPolicy')).toBe('WARN');
    expect(await getSetting(t.db, 'customers.flaggedLoanPolicy')).toBe('WARN');
    expect(await getSetting(t.db, 'org.roleDepartments')).toMatchObject({ MD: 'LEADERSHIP', OH: 'OPERATIONS', IT_ADMIN: 'IT' });
    expect(await applyMmgcConfiguration(t.db, md.id)).toEqual([]);
    const audits = await t.db.select().from(auditLog).where(eq(auditLog.action, 'settings.mmgc_configuration'));
    expect(audits).toHaveLength(saved.length);
    // The rest are TBC: still unset until an MD (or a test) saves them.
    expect(await getSetting(t.db, 'servicing.renewal.scheme')).toBeNull();
    await saveStage3bTestSettings(t.db, md.id);
    for (const k of STAGE3B_REQUIRED_SETTING_KEYS) expect(await getSetting(t.db, k), k).not.toBeNull();
  });
});
