// Stage 8 · C on a real database — a branch day worked to the rupee:
//   opening cash ₹50,000 (d-1); cash collected ₹12,340 today → books ₹62,340.
//   Blind count: 120 × ₹500 + 10 × ₹200 + 3 × ₹100 + 3 × ₹10 = 60,000 + 2,000 + 300 + 30 = ₹62,330 → ₹10 short.
// The books' figure is withheld until the count is saved; the counter cannot witness; the ₹10 must be explained and fit
// cash.differences; the Accounts Head signs, then the OH (not the same person); a locked day refuses back-dated postings;
// an MD reopens with a reason, the correction posts, the day is re-prepared and re-signed.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dayCloses, eq, staff as staffT } from '@mmgc/db';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { addDays, todayIST, type CloseCheck, type Denominations } from '@mmgc/domain';
import { ForbiddenError, TwoPersonViolation, updateSetting } from '@mmgc/platform';
import { makeStaff, seedBranch, type TestStaff } from '@mmgc/platform/testing';
import {
  dayCloseDetail, ensureAccount, explainCloseDifference, post, prepareDayClose, recordCashCount, reopenDayClose, runDayClosePrepare, signDayClose, witnessCashCount,
} from './index';

let t: TestDb;
let head: TestStaff; let acc2: TestStaff; let ops: TestStaff; let oh: TestStaff; let md: TestStaff;
let branchId: string; let cashId: string; let closeId = '';
const today = todayIST();
const rupees = (r: number) => BigInt(r) * 100n;
const ZERO: Denominations = { n500: 0, n200: 0, n100: 0, n50: 0, n20: 0, n10: 0, c20: 0, c10: 0, c5: 0, c2: 0, c1: 0 };
const move = (date: string, amount: bigint, narration: string) => t.db.transaction((tx) => post(tx, head.actor, {
  kind: 'OPENING_BALANCE', businessDate: date, branchId, source: { type: 'test', id: randomUUID() }, narration,
  entries: [{ accountCode: 'CASH:C', side: 'DR', amountPaise: amount }, { accountCode: 'OPENING:C', side: 'CR', amountPaise: amount }],
}));

beforeAll(async () => {
  t = await createTestDb();
  branchId = (await seedBranch(t.db)).id;
  [head, acc2, ops, oh, md] = await Promise.all([
    makeStaff(t.db, { roles: ['ACCOUNTS'], name: 'Accounts Head' }), makeStaff(t.db, { roles: ['ACCOUNTS'], name: 'Accounts Two' }),
    makeStaff(t.db, { roles: ['OPERATIONS'], name: 'Operations One' }), makeStaff(t.db, { roles: ['OH', 'ACCOUNTS'], name: 'OH One' }), makeStaff(t.db, { roles: ['MD'], name: 'MD One' }),
  ]);
  await t.db.update(staffT).set({ isDepartmentHead: true }).where(eq(staffT.id, head.id));
  cashId = (await ensureAccount(t.db, { code: 'CASH:C', name: 'Branch cash box', type: 'ASSET', kind: 'CASH', branchId })).id;
  await ensureAccount(t.db, { code: 'OPENING:C', name: 'Opening', type: 'EQUITY', kind: 'OTHER' });
  await move(addDays(today, -1), rupees(50000), 'Opening cash');
  await move(today, rupees(12340), 'Cash collected');
}, 120_000);
afterAll(async () => { await t?.drop(); });

describe('Stage 8 · C — the daily close', () => {
  it('prepares the day; the books\' cash figure is withheld until counted; signing is refused while not counted', async () => {
    await expect(prepareDayClose(t.db, md.actor, { branchId, businessDate: today })).rejects.toBeInstanceOf(ForbiddenError);
    expect(await runDayClosePrepare(t.db, today)).toEqual({ prepared: 1 });
    const [c] = await t.db.select().from(dayCloses).where(eq(dayCloses.branchId, branchId));
    closeId = c!.id;
    const d = await dayCloseDetail(t.db, oh.actor, closeId);
    const cash = d.checks.find((k) => k.kind === 'CASH')!;
    expect(cash).toMatchObject({ state: 'PENDING', bookPaise: null, foundPaise: null });
    expect(d.blockers.join(' ')).toMatch(/not counted yet/);
    await expect(signDayClose(t.db, head.actor, { closeId })).rejects.toThrow(/not counted yet/);
  });

  it('a blind count ₹10 short; the counter cannot witness; the difference must be explained and within the MD\'s limit', async () => {
    const { countId, totalPaise } = await recordCashCount(t.db, ops.actor, { closeId, accountId: cashId, denominations: { ...ZERO, n500: 120, n200: 10, n100: 3, n10: 3 } });
    expect(totalPaise).toBe(rupees(62330));
    await expect(witnessCashCount(t.db, ops.actor, { countId })).rejects.toBeInstanceOf(TwoPersonViolation);
    await witnessCashCount(t.db, acc2.actor, { countId });
    const d = await dayCloseDetail(t.db, head.actor, closeId);
    const cash = d.checks.find((k) => k.kind === 'CASH')! as CloseCheck;
    expect(cash).toMatchObject({ state: 'DIFFERENCE', bookPaise: rupees(62340).toString(), foundPaise: rupees(62330).toString(), differencePaise: '-1000' });
    expect(d.blockers.join(' ')).toMatch(/explain the difference first.*An MD must set/);
    await explainCloseDifference(t.db, ops.actor, { closeId, code: cash.code, note: 'Change given short to a customer; recovered tomorrow', clearsBy: addDays(today, 1) });
    await updateSetting(t.db, md.actor, 'cash.differences', { acceptUpToPaise: '500' });
    await expect(signDayClose(t.db, head.actor, { closeId })).rejects.toThrow(/₹10 is above ₹5/);
    await updateSetting(t.db, md.actor, 'cash.differences', { acceptUpToPaise: '10000' });
    expect((await dayCloseDetail(t.db, head.actor, closeId)).blockers).toEqual([]);
  });

  it('only the Accounts Head signs first; the OH second and not the same person; the locked day refuses back-dated postings', async () => {
    await expect(signDayClose(t.db, acc2.actor, { closeId })).rejects.toThrow(/Accounts Head signs the day first/);
    await expect(signDayClose(t.db, oh.actor, { closeId })).rejects.toThrow(/Accounts Head signs the day first/);
    expect(await signDayClose(t.db, head.actor, { closeId })).toEqual({ status: 'ACCOUNTS_SIGNED' });
    await expect(move(today, rupees(1), 'Late cash')).rejects.toMatchObject({ cause: { message: expect.stringMatching(/day_closed/) } });
    await expect(signDayClose(t.db, head.actor, { closeId })).rejects.toThrow(/OH signs after/);
    expect(await signDayClose(t.db, oh.actor, { closeId })).toEqual({ status: 'LOCKED' });
    await expect(move(addDays(today, -1), rupees(1), 'Back-dated')).rejects.toMatchObject({ cause: { message: expect.stringMatching(/day_closed/) } });
    await move(addDays(today, 1), rupees(1), 'Tomorrow is open'); // the next day is not closed
    await expect(t.db.update(dayCloses).set({ status: 'PREPARED' }).where(eq(dayCloses.id, closeId))).rejects.toMatchObject({ cause: { message: expect.stringMatching(/cannot become/) } });
  });

  it('an MD reopens with a reason; the correction posts; the day is re-prepared and must be counted and signed again', async () => {
    await expect(reopenDayClose(t.db, oh.actor, { closeId, reason: 'Missed receipt' })).rejects.toBeInstanceOf(ForbiddenError);
    await reopenDayClose(t.db, md.actor, { closeId, reason: 'A ₹10 receipt was missed' });
    await move(today, 1000n, 'Correction'); // books +₹10 → ₹62,350
    const c = await prepareDayClose(t.db, acc2.actor, { branchId, businessDate: today });
    expect(c).toMatchObject({ status: 'PREPARED', accountsSignedBy: null, ohSignedBy: null, version: expect.any(Number) });
    const cash = (c.checks as CloseCheck[]).find((k) => k.kind === 'CASH')!;
    expect(cash).toMatchObject({ bookPaise: rupees(62350).toString(), differencePaise: '-2000' }); // the old count against the new books
  });
});
