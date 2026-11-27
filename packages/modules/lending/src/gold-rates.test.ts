import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { goldRates, eq, sql } from '@mmgc/db';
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

  async function approvedRate(purity: number, rateDate: string, paise: bigint) {
    const [r] = await t.db.insert(goldRates).values({ rateDate, purity, ratePaisePerGram: paise, proposedBy: oh.actor.staffId, proposedAt: now }).returning({ id: goldRates.id });
    await decideGoldRate(t.db, md1.actor, r!.id, { decision: 'APPROVE' }, now);
    return r!.id;
  }

  it('current rate is the latest approved date on or before the day, never a future one', async () => {
    await approvedRate(800, '2026-11-20', 500000n);
    await approvedRate(800, '2026-11-22', 510000n);
    expect((await currentGoldRates(t.db, '2026-11-25')).find((r) => r.purity === 800)).toMatchObject({ rateDate: '2026-11-22', ratePaisePerGram: 510000n });
    await approvedRate(800, '2026-11-28', 999000n);
    expect((await currentGoldRates(t.db, '2026-11-27')).find((r) => r.purity === 800)?.rateDate).toBe('2026-11-22');
    expect((await currentGoldRates(t.db, '2026-11-28')).find((r) => r.purity === 800)?.rateDate).toBe('2026-11-28');
  });

  it('changeBps is negative for a fall and rounds half up', async () => {
    await approvedRate(750, '2026-11-20', 10000n);
    const fall = await proposeGoldRate(t.db, oh.actor, { rateDate: '2026-11-21', purity: 750, ratePaisePerGram: '9500' }, now);
    expect(fall.changeBps).toBe(-500);
    await approvedRate(750, '2026-11-22', 30000n);
    // 30001/30000: +0.003333..% = 3.33 bps -> 3; 30002 -> 6.67 -> 7; 30000.15 not possible, so use a 0.5 case below
    await approvedRate(750, '2026-11-23', 20000n);
    const half = await proposeGoldRate(t.db, oh.actor, { rateDate: '2026-11-24', purity: 750, ratePaisePerGram: '20001' }, now);
    expect(half.changeBps).toBe(1); // 0.5 bps rounds up to 1
  });

  it('date window: today-7 accepted, today-8 rejected', async () => {
    await expect(proposeGoldRate(t.db, oh.actor, { rateDate: '2026-11-20', purity: 999, ratePaisePerGram: '1' }, now)).resolves.toBeTruthy();
    await expect(proposeGoldRate(t.db, oh.actor, { rateDate: '2026-11-19', purity: 999, ratePaisePerGram: '1' }, now)).rejects.toThrow(ValidationError);
  });

  it('a system-proposed rate (no proposer) is pending for an MD', async () => {
    const [r] = await t.db.insert(goldRates).values({ rateDate: '2026-11-27', purity: 585, ratePaisePerGram: 1000n, proposedBy: null, proposedAt: now }).returning({ id: goldRates.id });
    expect((await pendingGoldRatesFor(t.db, md1.actor)).map((x) => x.id)).toContain(r!.id);
  });

  it('two concurrent decisions: exactly one wins, the other gets ConflictError', async () => {
    const p = await proposeGoldRate(t.db, oh.actor, { rateDate: '2026-11-27', purity: 750, ratePaisePerGram: '540001' }, now);
    const res = await Promise.allSettled([
      decideGoldRate(t.db, md1.actor, p.id, { decision: 'APPROVE' }, now),
      decideGoldRate(t.db, md2.actor, p.id, { decision: 'REJECT' }, now),
    ]);
    expect(res.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const lost = res.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect(lost.reason).toBeInstanceOf(ConflictError);
  });

  it('rejects an oversized rate with a plain-English validation error', async () => {
    const err = await proposeGoldRate(t.db, oh.actor, { rateDate: '2026-11-27', purity: 916, ratePaisePerGram: '1' + '0'.repeat(15) }, now).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ValidationError);
    expect((err as ValidationError).fieldErrors.ratePaisePerGram).toBe('The rate is too large');
  });

  it("keeps the proposer's note and records the approver's note only in the audit", async () => {
    const p = await proposeGoldRate(t.db, oh.actor, { rateDate: '2026-11-27', purity: 916, ratePaisePerGram: '725000', note: 'From the bullion desk' }, now);
    await decideGoldRate(t.db, md1.actor, p.id, { decision: 'APPROVE', note: 'Looks right' }, now);
    const row = (await listGoldRates(t.db, { from: '2026-11-27', to: '2026-11-27' })).find((r) => r.id === p.id);
    expect(row?.note).toBe('From the bullion desk');
    const audit = await t.db.execute(sql`SELECT after, reason FROM audit_log WHERE entity_id = ${p.id} AND action = 'goldRate.approved'`);
    expect(audit.rows[0]).toMatchObject({ reason: 'Looks right', after: { status: 'APPROVED', rateDate: '2026-11-27', purity: 916, ratePaisePerGram: '725000' } });
  });

  it('listGoldRates validates its dates', async () => {
    await expect(listGoldRates(t.db, { from: 'nope', to: '2026-11-27' })).rejects.toThrow(ValidationError);
    await expect(listGoldRates(t.db, { from: '2026-11-27', to: '2026-13-45' })).rejects.toThrow(ValidationError);
  });

  describe('database integrity', () => {
    it('forbids a decided status without decided_at, and decided_at while PROPOSED', async () => {
      const p = await proposeGoldRate(t.db, oh.actor, { rateDate: '2026-11-27', purity: 750, ratePaisePerGram: '540002' }, now);
      await expect(t.db.execute(sql`UPDATE gold_rates SET status = 'APPROVED' WHERE id = ${p.id}`)).rejects.toThrow();
      await expect(t.db.execute(sql`UPDATE gold_rates SET decided_at = now() WHERE id = ${p.id}`)).rejects.toThrow();
    });
    it('forbids changing the rate, date, purity or proposer after insert', async () => {
      const p = await proposeGoldRate(t.db, oh.actor, { rateDate: '2026-11-27', purity: 750, ratePaisePerGram: '540003' }, now);
      for (const set of [sql`rate_paise_per_gram = 1`, sql`rate_date = '2026-11-26'`, sql`purity = 916`, sql`proposed_by = NULL`]) {
        await expect(t.db.execute(sql`UPDATE gold_rates SET ${set} WHERE id = ${p.id}`)).rejects.toThrow();
      }
    });
    it('forbids changing a decided rate', async () => {
      const id = await approvedRate(750, '2026-11-26', 123000n);
      await expect(t.db.execute(sql`UPDATE gold_rates SET status = 'REJECTED' WHERE id = ${id}`)).rejects.toThrow();
      await expect(t.db.update(goldRates).set({ decidedAt: new Date() }).where(eq(goldRates.id, id))).rejects.toThrow();
    });
  });
});
