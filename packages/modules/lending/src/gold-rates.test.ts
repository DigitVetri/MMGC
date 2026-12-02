import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { actionItems, and, auditLog, goldRates, eq, isCheckViolation, isRaisedException, sql } from '@mmgc/db';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { ConflictError, ForbiddenError, ValidationError } from '@mmgc/platform';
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

  it('H (product owner 3 Dec): an MD sets a rate alone — approved at once, audited, every MD told; nothing waits', async () => {
    const p = await proposeGoldRate(t.db, md1.actor, { rateDate: '2026-11-27', purity: 999, ratePaisePerGram: '790000' }, now);
    expect(p.status).toBe('APPROVED');
    expect((await currentGoldRates(t.db, '2026-11-27')).find((r) => r.purity === 999)).toMatchObject({ ratePaisePerGram: 790000n });
    expect((await pendingGoldRatesFor(t.db, md2.actor)).map((r) => r.id)).not.toContain(p.id);
    await expect(decideGoldRate(t.db, md2.actor, p.id, { decision: 'REJECT' }, now)).rejects.toThrow(ConflictError);
    const [a] = await t.db.select().from(auditLog).where(and(eq(auditLog.entityId, p.id), eq(auditLog.action, 'goldRate.approved')));
    expect(a).toMatchObject({ actorStaffId: md1.id, after: expect.objectContaining({ setByMdAlone: true }) });
    const [note] = await t.db.select().from(actionItems).where(and(eq(actionItems.entityId, p.id), eq(actionItems.kind, 'settings.goldRateSet')));
    expect(note).toMatchObject({ assigneeRole: 'MD', doneAt: null });
  });

  it('anyone else’s proposal still needs an MD who is not the proposer (service and DB)', async () => {
    const acc = await makeStaff(t.db, { roles: ['ACCOUNTS', 'OH'], name: 'Proposer' });
    const p = await proposeGoldRate(t.db, acc.actor, { rateDate: '2026-11-27', purity: 750, ratePaisePerGram: '540000' }, now);
    expect(p.status).toBe('PROPOSED');
    await expect(decideGoldRate(t.db, acc.actor, p.id, { decision: 'APPROVE' }, now)).rejects.toThrow(ForbiddenError);
    // The DB refuses a self-decision by anyone who is not an MD.
    await expect(t.db.execute(sql`UPDATE gold_rates SET status = 'APPROVED', decided_by = proposed_by, decided_at = now() WHERE id = ${p.id}`))
      .rejects.toSatisfy(isRaisedException);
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
    expect((err as ValidationError).fieldErrors.ratePaisePerGram).toBe('The amount is too large');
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
    it('a decided rate must name who decided it, and a proposed one must not', async () => {
      const p = await proposeGoldRate(t.db, oh.actor, { rateDate: '2026-11-27', purity: 750, ratePaisePerGram: '540004' }, now);
      await expect(t.db.execute(sql`UPDATE gold_rates SET decided_by = ${md1.id} WHERE id = ${p.id}`)).rejects.toSatisfy(isCheckViolation);
      await expect(t.db.execute(sql`
        INSERT INTO gold_rates (rate_date, purity, rate_paise_per_gram, status, proposed_by, decided_at)
        VALUES ('2026-11-27', 750, 1, 'APPROVED', ${oh.id}, now())`)).rejects.toSatisfy(isCheckViolation);
    });
    it('only a still-proposed rate can be deleted', async () => {
      const p = await proposeGoldRate(t.db, oh.actor, { rateDate: '2026-11-27', purity: 750, ratePaisePerGram: '540005' }, now);
      const approved = await approvedRate(750, '2026-11-25', 123001n);
      const q = await proposeGoldRate(t.db, oh.actor, { rateDate: '2026-11-27', purity: 750, ratePaisePerGram: '540006' }, now);
      await decideGoldRate(t.db, md1.actor, q.id, { decision: 'REJECT' }, now);
      await expect(t.db.execute(sql`DELETE FROM gold_rates WHERE id = ${approved}`)).rejects.toSatisfy(isRaisedException);
      await expect(t.db.execute(sql`DELETE FROM gold_rates WHERE id = ${q.id}`)).rejects.toSatisfy(isRaisedException);
      await t.db.execute(sql`DELETE FROM gold_rates WHERE id = ${p.id}`);
      expect(await t.db.select().from(goldRates).where(eq(goldRates.id, p.id))).toHaveLength(0);
      expect(await t.db.select().from(goldRates).where(eq(goldRates.id, approved))).toHaveLength(1);
    });
    it('the guard function pins its search_path', async () => {
      const r = await t.db.execute(sql`SELECT array_to_string(proconfig, ',') AS cfg FROM pg_proc WHERE proname = 'gold_rates_guard'`);
      expect((r.rows[0] as { cfg: string | null }).cfg).toBe('search_path=public, pg_temp');
    });
    it('forbids TRUNCATE', async () => {
      // CASCADE: appraisal_gold_rates / loan_gold_rates reference gold_rates (Stage 3a), so a plain TRUNCATE fails on the FK first.
      const before = (await t.db.select().from(goldRates)).length;
      await expect(t.db.execute(sql`TRUNCATE gold_rates CASCADE`)).rejects.toSatisfy(isRaisedException);
      expect((await t.db.select().from(goldRates)).length).toBe(before);
    });
    it('forbids changing a decided rate', async () => {
      const id = await approvedRate(750, '2026-11-26', 123000n);
      await expect(t.db.execute(sql`UPDATE gold_rates SET status = 'REJECTED' WHERE id = ${id}`)).rejects.toThrow();
      await expect(t.db.update(goldRates).set({ decidedAt: new Date() }).where(eq(goldRates.id, id))).rejects.toThrow();
    });
  });

  it('records the actor IP on propose and decide audit rows', async () => {
    const p = await proposeGoldRate(t.db, { ...oh.actor, ip: '198.51.100.4' }, { rateDate: '2026-11-27', purity: 999, ratePaisePerGram: '790001' }, now);
    await decideGoldRate(t.db, { ...md1.actor, ip: '198.51.100.5' }, p.id, { decision: 'REJECT' }, now);
    const rows = await t.db.select({ action: auditLog.action, ip: auditLog.ip }).from(auditLog)
      .where(and(eq(auditLog.entityType, 'goldRate'), eq(auditLog.entityId, p.id)));
    expect(Object.fromEntries(rows.map((r) => [r.action, r.ip]))).toEqual({ 'goldRate.proposed': '198.51.100.4', 'goldRate.rejected': '198.51.100.5' });
  });

  it('the rate must be a canonical whole number of paise', async () => {
    for (const bad of ['0724000', '-1', '72.5']) {
      await expect(proposeGoldRate(t.db, oh.actor, { rateDate: '2026-11-27', purity: 916, ratePaisePerGram: bad }, now)).rejects.toThrow(ValidationError);
    }
  });
});

describe('pending list shows the change against the current rate', () => {
  it('each pending rate carries the current approved rate for its date and the change in bps', async () => {
    const t2 = await createTestDb();
    try {
      const a = await makeStaff(t2.db, { roles: ['OH'] });
      const m1 = await makeStaff(t2.db, { roles: ['MD'] });
      const first = await proposeGoldRate(t2.db, a.actor, { rateDate: '2026-11-26', purity: 916, ratePaisePerGram: '700000' }, now);
      let pending = await pendingGoldRatesFor(t2.db, m1.actor);
      expect(pending.find((r) => r.id === first.id)).toMatchObject({ previousRatePaise: null, changeBps: null });
      await decideGoldRate(t2.db, m1.actor, first.id, { decision: 'APPROVE' }, now);
      const up = await proposeGoldRate(t2.db, a.actor, { rateDate: '2026-11-27', purity: 916, ratePaisePerGram: '735000' }, now);
      const down = await proposeGoldRate(t2.db, a.actor, { rateDate: '2026-11-27', purity: 916, ratePaisePerGram: '696500' }, now);
      pending = await pendingGoldRatesFor(t2.db, m1.actor);
      expect(pending.find((r) => r.id === up.id)).toMatchObject({ previousRatePaise: 700000n, changeBps: 500 });
      expect(pending.find((r) => r.id === down.id)).toMatchObject({ previousRatePaise: 700000n, changeBps: -50 });
    } finally {
      await t2.drop();
    }
  });
});
