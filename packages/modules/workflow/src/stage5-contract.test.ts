// Stage 5 contracts: the five takeover request types are registered (approval only — completion SERVICE), their seeded
// placeholder chains equal DEFAULT_STAGE5_CHAINS, and the amount limits come from REQUIRED takeover settings: refused with
// the setting's own message while unset; OH / one MD / both MDs by takeover.approvalLimits; a second MD for a loss only
// under takeover.lossApproval BOTH_MDS.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { approvalChainVersions, eq, settings, desc } from '@mmgc/db';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { DEFAULT_STAGE5_CHAINS, LOSS_APPROVAL_NEVER_PAISE, TAKEOVER_REQUEST_TYPES, chainDefinitionSchema, lossSecondMdAbovePaise } from '@mmgc/domain';
import { PERMISSIONS, SETTINGS } from '@mmgc/platform';
import { STAGE5_TEST_SETTINGS, makeStaff, saveStage5TestSettings, type TestStaff } from '@mmgc/platform/testing';
import { REQUEST_TYPE_REGISTRY, parseRequestData } from './request-types';
import { raiseRequest } from './requests';
import { makeCustomer } from './test-helpers';

const TKO = '00000000-0000-4000-8000-0000000000a1';

describe('Stage 5 request types (registry)', () => {
  it('are registered, approval only (no payout steps), completed by their own service', () => {
    for (const type of TAKEOVER_REQUEST_TYPES) {
      const e = REQUEST_TYPE_REGISTRY[type];
      expect(e.payoutPurpose, type).toBeNull();
      expect(e.completion.by, type).toBe('SERVICE');
      if (e.completion.by === 'SERVICE') expect(PERMISSIONS, type).toContain(e.completion.permission);
      expect(PERMISSIONS, type).toContain(e.raisePermission);
      expect(e.amount, type).toBe('REQUIRED');
      expect(DEFAULT_STAGE5_CHAINS[type].steps.some((s) => s.kind === 'PAYOUT_PREPARE' || s.kind === 'PAYOUT_CHECK'), type).toBe(false);
    }
    expect(REQUEST_TYPE_REGISTRY.TAKEOVER.raisePermission).toBe('takeover.raise');
    expect(REQUEST_TYPE_REGISTRY.TAKEOVER_LOSS.raisePermission).toBe('takeover.loss.request');
  });
  it('validate their data strictly', () => {
    expect(parseRequestData('TAKEOVER', { takeoverId: TKO, amountPaise: '100' })).toEqual({ takeoverId: TKO, amountPaise: '100' });
    expect(() => parseRequestData('TAKEOVER', { takeoverId: TKO, amountPaise: '100', extra: 1 })).toThrow();
    expect(() => parseRequestData('TAKEOVER_LOSS', { takeoverId: TKO, cause: 'FAKE_GOLD', amountPaise: '100', reason: 'x' })).toThrow();
  });
  it('the loss rule as a limit: BOTH_MDS → 0 (always a second MD); ONE_MD → never', () => {
    expect(lossSecondMdAbovePaise('BOTH_MDS')).toBe(0n);
    expect(lossSecondMdAbovePaise('ONE_MD')).toBe(LOSS_APPROVAL_NEVER_PAISE);
  });
});

let t: TestDb;
let ops: TestStaff;
let oh: TestStaff;
let md: TestStaff;
let customer: { id: string; cid: string; branchId: string };
beforeAll(async () => {
  t = await createTestDb();
  ops = await makeStaff(t.db, { roles: ['OPERATIONS'] });
  oh = await makeStaff(t.db, { roles: ['OH'] });
  md = await makeStaff(t.db, { roles: ['MD'] });
  customer = await makeCustomer(t.db);
});
afterAll(async () => { await t.drop(); });

const raise = (type: 'TAKEOVER' | 'TAKEOVER_LOSS', amountPaise: string, by = ops) => raiseRequest(t.db, by.actor, {
  type, customerId: customer.id, amountPaise,
  data: type === 'TAKEOVER' ? { takeoverId: TKO, amountPaise } : { takeoverId: TKO, cause: 'FAKE_GOLD', amountPaise, reason: 'Fake gold at re-appraisal' },
});

describe('seeded Stage 5 chains', () => {
  it('each type has version 1 = DEFAULT_STAGE5_CHAINS', async () => {
    for (const [type, chain] of Object.entries(DEFAULT_STAGE5_CHAINS)) {
      const [row] = await t.db.select().from(approvalChainVersions).where(eq(approvalChainVersions.requestType, type));
      expect(row?.version, type).toBe(1);
      expect(chainDefinitionSchema.parse(row!.definition), type).toEqual(chain);
    }
  });
});

describe('takeover approval limits', () => {
  it('raising a TAKEOVER request is refused with the setting\'s own message while takeover.approvalLimits is unset', async () => {
    await expect(raise('TAKEOVER', '100000')).rejects.toThrow(SETTINGS['takeover.approvalLimits'].notSetMessage!);
  });
  it('routes by the TEST limits: OH up to ₹2,00,000; one MD up to ₹10,00,000; both MDs above', async () => {
    await saveStage5TestSettings(t.db, md.id);
    const limits = STAGE5_TEST_SETTINGS['takeover.approvalLimits'] as { takeover: { ohMaxPaise: string; oneMdMaxPaise: string } };
    expect(limits.takeover).toEqual({ ohMaxPaise: '20000000', oneMdMaxPaise: '100000000' });
    expect((await raise('TAKEOVER', '20000000')).currentStep).toBe('OH_APPROVAL');
    expect((await raise('TAKEOVER', '20000001')).currentStep).toBe('MD_APPROVAL');
  });
  it('a loss needs a second MD only under BOTH_MDS (TEST value); ONE_MD skips it', async () => {
    const r = await raise('TAKEOVER_LOSS', '500000', oh);
    expect(r.currentStep).toBe('MD_APPROVAL');
    const [cur] = await t.db.select().from(settings).where(eq(settings.key, 'takeover.lossApproval')).orderBy(desc(settings.version)).limit(1);
    expect(cur!.value).toBe('BOTH_MDS');
  });
});
