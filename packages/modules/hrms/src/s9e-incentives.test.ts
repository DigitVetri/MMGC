// Stage 9 · E — incentives: worked examples (best rule per role, per case + share, minimum, cap); on a real database:
// credits from completed requests by the raiser in the month; HR → OH → MD (three people); an amount changed with a
// reason; the approved amount lands in payroll; staff see an estimate, then the final; performance measures.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { customers, incentiveLines, requests, sql } from '@mmgc/db';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { DEFAULT_GOLD_LOAN_CHAIN_VERSION, addDays, computeIncentive, todayIST, type IncentiveRules } from '@mmgc/domain';
import { ForbiddenError, TwoPersonViolation, updateSetting } from '@mmgc/platform';
import { makeStaff, seedBranch, type TestStaff } from '@mmgc/platform/testing';
import {
  advanceIncentiveList, changeIncentiveAmount, createEmployee, incentiveForMonth, incentiveListLines, linkEmployeeLogin, myIncentive, myPerformance, performanceForMonth, prepareIncentiveList,
} from './index';

const R = (n: number) => BigInt(Math.round(n * 100));
const RULES: IncentiveRules = {
  rules: [
    { role: 'OPERATIONS', source: 'GOLD_LOAN', perCasePaise: '20000', bps: 10 }, // ₹200 + 0.10 %
    { role: 'APPRAISER', source: 'GOLD_LOAN', perCasePaise: '30000', bps: 0 },
    { role: 'OPERATIONS', source: 'TOP_UP', perCasePaise: '5000', bps: 0 },
  ],
  minimumPaise: '30000', capPaise: '500000',
};

describe('Stage 9 · E — the calculation', () => {
  it('best rule among the person\'s roles; per case plus share; minimum; cap', () => {
    const c = [{ source: 'GOLD_LOAN' as const, amountPaise: R(100000), ref: 'L1' }, { source: 'TOP_UP' as const, amountPaise: R(20000), ref: 'T1' }];
    expect(computeIncentive(['OPERATIONS'], c, RULES)).toMatchObject({ raw: R(350), total: R(350), note: null });
    expect(computeIncentive(['OPERATIONS', 'APPRAISER'], c.slice(0, 1), RULES).total).toBe(R(300)); // ₹300 > ₹200 + ₹100
    expect(computeIncentive(['OPERATIONS'], c.slice(1), RULES)).toMatchObject({ raw: R(50), total: 0n, note: 'BELOW_MINIMUM' });
    const many = Array.from({ length: 30 }, (_, i) => ({ source: 'GOLD_LOAN' as const, amountPaise: R(100000), ref: `L${i}` }));
    expect(computeIncentive(['OPERATIONS'], many, RULES)).toMatchObject({ raw: R(9000), total: R(5000), note: 'CAPPED' });
    expect(computeIncentive(['COLLECTION'], c, RULES).total).toBe(0n);
  });
});

let t: TestDb;
let hr: TestStaff; let oh: TestStaff; let md: TestStaff; let ops: TestStaff;
let opsEmp: string; let branchId: string;
const month = addDays(`${todayIST().slice(0, 7)}-01`, -1).slice(0, 7);
let refNo = 0;

beforeAll(async () => {
  t = await createTestDb();
  branchId = (await seedBranch(t.db)).id;
  [hr, oh, md, ops] = await Promise.all([
    makeStaff(t.db, { roles: ['HR_ADMIN'], name: 'HR One' }), makeStaff(t.db, { roles: ['OH'], name: 'OH One' }),
    makeStaff(t.db, { roles: ['MD'], name: 'MD One' }), makeStaff(t.db, { roles: ['OPERATIONS'], name: 'Ops One' }),
  ]);
  opsEmp = (await createEmployee(t.db, hr.actor, { fullName: 'Ops One', mobile: '9876543210', branchId, department: 'OPERATIONS', designation: 'Staff', joinDate: '2025-01-01' })).employeeId;
  await linkEmployeeLogin(t.db, md.actor, { employeeId: opsEmp, staffId: ops.id });
  const customerId = (await t.db.insert(customers).values({ cid: 'CID0901', branchId, fullName: 'Kumar', nameNormalised: 'kumar' }).returning())[0]!.id;
  const done = async (type: string, amount: bigint, closedAt: Date, created = closedAt) => t.db.insert(requests).values({
    ref: `REQ${String(900000 + ++refNo)}`, type, chainVersion: DEFAULT_GOLD_LOAN_CHAIN_VERSION, customerId, branchId, amountPaise: amount, raisedBy: ops.id,
    status: 'COMPLETED', closedAt, raisedAt: created,
  });
  const mid = new Date(`${month}-15T12:00:00+05:30`);
  await done('GOLD_LOAN', R(100000), mid, new Date(mid.getTime() - 5 * 3_600_000));
  await done('GOLD_LOAN', R(50000), mid, new Date(mid.getTime() - 3 * 3_600_000));
  await done('GOLD_LOAN', R(80000), new Date(`${addDays(`${month}-01`, -1)}T12:00:00+05:30`)); // the month before: not counted
}, 180_000);
afterAll(async () => { await t?.drop(); });

describe('Stage 9 · E — the month on a real database', () => {
  it('staff see an estimate; the list needs the rules; HR → OH → MD; a changed amount; payroll gets it', async () => {
    expect(await myIncentive(t.db, ops.actor, month)).toBeNull();
    await expect(prepareIncentiveList(t.db, hr.actor, month)).rejects.toThrow(/incentive rules/);
    await updateSetting(t.db, md.actor, 'incentives.rules', RULES);
    const est = (await myIncentive(t.db, ops.actor, month))!;
    expect(est).toMatchObject({ final: false, totalPaise: R(550) }); // (200 + 100) + (200 + 50)
    await expect(prepareIncentiveList(t.db, hr.actor, todayIST().slice(0, 7))).rejects.toThrow(/finished month/);
    const { listId, people, totalPaise } = await prepareIncentiveList(t.db, hr.actor, month);
    expect({ people, totalPaise }).toEqual({ people: 1, totalPaise: R(550) });
    expect((await prepareIncentiveList(t.db, hr.actor, month)).people).toBe(1); // re-prepare: no duplicate
    await expect(advanceIncentiveList(t.db, md.actor, { listId, step: 'approve' })).rejects.toThrow(/not waiting for an MD/);
    await advanceIncentiveList(t.db, oh.actor, { listId, step: 'review' });
    const [line] = await incentiveListLines(t.db, md.actor, listId);
    await expect(changeIncentiveAmount(t.db, oh.actor, { lineId: line!.id, rupees: '600', reason: 'Extra effort' })).rejects.toBeInstanceOf(ForbiddenError);
    await changeIncentiveAmount(t.db, md.actor, { lineId: line!.id, rupees: '600', reason: 'Brought a large repeat customer' });
    expect(await incentiveForMonth(t.db, opsEmp, month)).toBeNull();
    await advanceIncentiveList(t.db, md.actor, { listId, step: 'approve' });
    expect(await incentiveForMonth(t.db, opsEmp, month)).toBe(R(600));
    expect(await myIncentive(t.db, ops.actor, month)).toMatchObject({ final: true, totalPaise: R(600), changeReason: 'Brought a large repeat customer' });
    await expect(t.db.update(incentiveLines).set({ amountPaise: R(1) }).where(sql`true`)).rejects.toMatchObject({ cause: { message: expect.stringMatching(/approved list never changes/) } });
  });

  it('three different people', async () => {
    const md2 = await makeStaff(t.db, { roles: ['MD', 'HR_ADMIN'], name: 'MD HR' });
    const prev = addDays(`${month}-01`, -1).slice(0, 7);
    const { listId } = await prepareIncentiveList(t.db, md2.actor, prev);
    await advanceIncentiveList(t.db, oh.actor, { listId, step: 'review' });
    await expect(advanceIncentiveList(t.db, md2.actor, { listId, step: 'approve' })).rejects.toBeInstanceOf(TwoPersonViolation);
  });

  it('performance: raised, completed, average hours; own only', async () => {
    const mine = (await myPerformance(t.db, ops.actor, month))!;
    expect(mine).toMatchObject({ raised: 2, completed: 2, sentBack: 0, avgHours: 4 });
    const all = await performanceForMonth(t.db, md.actor, month);
    expect(all.find((r) => r.staffId === ops.id)?.completed).toBe(2);
    await expect(performanceForMonth(t.db, ops.actor, month)).rejects.toBeInstanceOf(ForbiddenError);
  });
});
