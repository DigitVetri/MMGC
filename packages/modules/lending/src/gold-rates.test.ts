import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { ConflictError, ForbiddenError, TwoPersonViolation, ValidationError } from '@mmgc/platform';
import { makeStaff } from '@mmgc/platform/testing';
import { currentGoldRates, decideGoldRate, listGoldRates, pendingGoldRatesFor, proposeGoldRate } from './index';

let t: TestDb;
let md1: Awaited<ReturnType<typeof makeStaff>>;
let md2: Awaited<ReturnType<typeof makeStaff>>;
let oh: Awaited<ReturnType<typeof makeStaff>>;
const now = new Date('2026-11-27T04:00:00Z'); // 09:30 IST
beforeAll(async () => {
  t = await createTestDb();
  md1 = await makeStaff(t.db, { roles: ['MD'], name: 'MD One' });
  md2 = await makeStaff(t.db, { roles: ['MD'], name: 'MD Two' });
  oh = await makeStaff(t.db, { roles: ['OH'], name: 'Ops Head' });
});
afterAll(async () => { await t.drop(); });

describe('gold rates', () => {
  it('OH proposes, MD approves, and it becomes the current rate', async () => {
    const p = await proposeGoldRate(t.db, oh.actor, { rateDate: '2026-11-27', purity: 916, ratePaisePerGram: '724000' }, now);
    expect(p.previousRatePaise).toBeNull();
    expect(await currentGoldRates(t.db, '2026-11-27')).toEqual([]);
    expect((await pendingGoldRatesFor(t.db, md1.actor)).map((r) => r.id)).toContain(p.id);
    await decideGoldRate(t.db, md1.actor, p.id, { decision: 'APPROVE' }, now);
    const cur = await currentGoldRates(t.db, '2026-11-27');
    expect(cur).toHaveLength(1);
    expect(cur[0]).toMatchObject({ purity: 916, ratePaisePerGram: 724000n, rateDate: '2026-11-27' });
  });

  it('the proposer can never approve their own rate', async () => {
    const p = await proposeGoldRate(t.db, md1.actor, { rateDate: '2026-11-27', purity: 999, ratePaisePerGram: '790000' }, now);
    expect((await pendingGoldRatesFor(t.db, md1.actor)).map((r) => r.id)).not.toContain(p.id);
    await expect(decideGoldRate(t.db, md1.actor, p.id, { decision: 'APPROVE' }, now)).rejects.toThrow(TwoPersonViolation);
    await decideGoldRate(t.db, md2.actor, p.id, { decision: 'APPROVE' }, now);
    await expect(decideGoldRate(t.db, md2.actor, p.id, { decision: 'REJECT' }, now)).rejects.toThrow(ConflictError);
  });

  it('shows the change from the previous rate and ignores rejected proposals', async () => {
    const p = await proposeGoldRate(t.db, oh.actor, { rateDate: '2026-11-28', purity: 916, ratePaisePerGram: '760200' }, now);
    expect(p.previousRatePaise).toBe(724000n);
    expect(p.changeBps).toBe(500);
    await decideGoldRate(t.db, md1.actor, p.id, { decision: 'REJECT', note: 'Typo' }, now);
    const cur = await currentGoldRates(t.db, '2026-11-28');
    expect(cur.find((r) => r.purity === 916)?.ratePaisePerGram).toBe(724000n);
    const list = await listGoldRates(t.db, { from: '2026-11-27', to: '2026-11-28' });
    expect(list.find((r) => r.id === p.id)).toMatchObject({ status: 'REJECTED', proposedByName: 'Ops Head', decidedByName: 'MD One' });
  });

  it('validates date window, purity and permissions', async () => {
    await expect(proposeGoldRate(t.db, oh.actor, { rateDate: '2026-12-05', purity: 916, ratePaisePerGram: '1' }, now)).rejects.toThrow(ValidationError);
    await expect(proposeGoldRate(t.db, oh.actor, { rateDate: '2026-11-27', purity: 585, ratePaisePerGram: '1' }, now)).rejects.toThrow(/purity/i);
    await expect(proposeGoldRate(t.db, oh.actor, { rateDate: '2026-11-27', purity: 916, ratePaisePerGram: '0' }, now)).rejects.toThrow(ValidationError);
    const c = await makeStaff(t.db, { roles: ['COLLECTION'] });
    await expect(proposeGoldRate(t.db, c.actor, { rateDate: '2026-11-27', purity: 916, ratePaisePerGram: '1' }, now)).rejects.toThrow(ForbiddenError);
    const p = await proposeGoldRate(t.db, oh.actor, { rateDate: '2026-11-27', purity: 750, ratePaisePerGram: '540000' }, now);
    await expect(decideGoldRate(t.db, oh.actor, p.id, { decision: 'APPROVE' }, now)).rejects.toThrow(ForbiddenError);
  });
});
