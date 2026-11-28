import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { settings } from '@mmgc/db';
import { SETTINGS, parseSettingValue } from './registry';
import { SettingUnreadableError, getSetting, getSettingStrict } from './service';
import { ValidationError } from '../errors';

describe('Stage 3a setting keys', () => {
  it('workflow.escalation: department head first, then the OH', () => {
    expect(parseSettingValue('workflow.escalation', SETTINGS['workflow.escalation'].default)).toEqual({ departmentHeadAfterHours: 2, ohAfterHours: 4 });
    expect(() => parseSettingValue('workflow.escalation', { departmentHeadAfterHours: 5, ohAfterHours: 4 })).toThrow(ValidationError);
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
    expect(await getSettingStrict(t.db, 'approval.limits')).toEqual({ ohMaxPaise: '20000000' });
    await t.db.insert(settings).values({ key: 'approval.limits', version: 1, value: { ohMaxPaise: '5000000' } });
    expect(await getSettingStrict(t.db, 'approval.limits')).toEqual({ ohMaxPaise: '5000000' });
  });
  it('throws when the stored value no longer passes the rules (getSetting would fall back to the default)', async () => {
    await t.db.insert(settings).values({ key: 'cash.limits', version: 1, value: { loanCashBlockAtPaise: 'lots' } });
    expect((await getSetting(t.db, 'cash.limits')).loanCashBlockAtPaise).toBe('2000000');
    await expect(getSettingStrict(t.db, 'cash.limits')).rejects.toThrow(SettingUnreadableError);
  });
});
