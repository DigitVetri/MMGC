// Stage 9 · C — leave: worked examples (working days only, half days, pro-rata credit), then on a real database: types
// needed; the year credited once; a request from the phone decided by the head (never the person), the balance used and
// returned on cancel; overlap refused (DB); an OH's own leave goes to an MD; approved leave shows in attendance.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq, leaveLedger, leaveRequests } from '@mmgc/db';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { addDays, leaveUnits, todayIST, yearCreditUnits } from '@mmgc/domain';
import { ForbiddenError, updateSetting } from '@mmgc/platform';
import { makeStaff, seedBranch, type TestStaff } from '@mmgc/platform/testing';
import {
  applyLeave, attendanceForMonth, cancelLeave, createEmployee, creditLeaveYear, decideLeave, leaveBalances, leaveToDecide, linkEmployeeLogin, myLeave, recordOpeningLeave,
} from './index';

describe('Stage 9 · C — the rules', () => {
  it('working days only; a half day; pro-rata credit rounded down to half days', () => {
    // 2026-12-04 is a Friday; Sat 5 working, Sun 6 off, Mon 7 a holiday.
    expect(leaveUnits({ from: '2026-12-04', to: '2026-12-08', halfDay: false, weeklyOff: [0], holidays: new Set(['2026-12-07']) })).toBe(6);
    expect(leaveUnits({ from: '2026-12-04', to: '2026-12-04', halfDay: true, weeklyOff: [0], holidays: new Set() })).toBe(1);
    expect([yearCreditUnits(12, 2026, '2025-06-01'), yearCreditUnits(12, 2026, '2026-07-01'), yearCreditUnits(12, 2026, '2026-07-15'), yearCreditUnits(7, 2026, '2026-04-01'), yearCreditUnits(12, 2026, '2027-01-01')])
      .toEqual([24, 12, 10, 10, 0]); // 7 days × 9/12 = 5.25 → 5
  });
});

let t: TestDb;
let hr: TestStaff; let md: TestStaff; let oh: TestStaff; let headS: TestStaff; let staffS: TestStaff; let other: TestStaff;
let staffEmp: string;
const today = todayIST();
const year = Number(today.slice(0, 4));
// A future Monday–Wednesday (no Sunday inside) at least 14 days ahead.
const mon = (() => { let d = addDays(today, 14); while (new Date(`${d}T00:00:00Z`).getUTCDay() !== 1) d = addDays(d, 1); return d; })();

beforeAll(async () => {
  t = await createTestDb();
  const branchId = (await seedBranch(t.db)).id;
  [hr, md, oh, headS, staffS, other] = await Promise.all([
    makeStaff(t.db, { roles: ['HR_ADMIN'], name: 'HR One' }), makeStaff(t.db, { roles: ['MD'], name: 'MD One' }), makeStaff(t.db, { roles: ['OH'], name: 'OH One' }),
    makeStaff(t.db, { roles: ['OPERATIONS'], name: 'Head One' }), makeStaff(t.db, { roles: ['OPERATIONS'], name: 'Staff One' }), makeStaff(t.db, { roles: ['OPERATIONS'], name: 'Other One' }),
  ]);
  const base = { mobile: '9876543210', branchId, department: 'OPERATIONS', designation: 'Staff', joinDate: `${year - 1}-01-01` } as const;
  const h = await createEmployee(t.db, hr.actor, { ...base, fullName: 'Head One' });
  await linkEmployeeLogin(t.db, md.actor, { employeeId: h.employeeId, staffId: headS.id });
  const s = await createEmployee(t.db, hr.actor, { ...base, fullName: 'Staff One', reportingHeadId: h.employeeId });
  staffEmp = s.employeeId;
  await linkEmployeeLogin(t.db, md.actor, { employeeId: s.employeeId, staffId: staffS.id });
  const o = await createEmployee(t.db, hr.actor, { ...base, fullName: 'OH One', department: 'LEADERSHIP' });
  await linkEmployeeLogin(t.db, md.actor, { employeeId: o.employeeId, staffId: oh.id });
  await updateSetting(t.db, md.actor, 'hr.workingTime', { shiftStart: '09:30', shiftEnd: '18:00', weeklyOff: [0] });
}, 120_000);
afterAll(async () => { await t?.drop(); });

describe('Stage 9 · C — leave on a real database', () => {
  it('types are needed; HR credits the year once; opening balances once', async () => {
    await expect(applyLeave(t.db, staffS.actor, { typeCode: 'CL', fromDate: mon, toDate: mon, reason: 'Family function' })).rejects.toThrow(/leave types/);
    await updateSetting(t.db, md.actor, 'hr.leaveTypes', { types: [
      { code: 'CL', name: 'Casual leave', yearlyDays: 12, allowNegative: false, maxDaysPerRequest: 3 },
      { code: 'LOP', name: 'Leave without pay', yearlyDays: 0, allowNegative: true, maxDaysPerRequest: null },
    ] });
    await expect(creditLeaveYear(t.db, staffS.actor, year)).rejects.toBeInstanceOf(ForbiddenError);
    expect((await creditLeaveYear(t.db, hr.actor, year)).rows).toBe(3);
    expect((await creditLeaveYear(t.db, hr.actor, year)).rows).toBe(0);
    await recordOpeningLeave(t.db, hr.actor, { employeeId: staffEmp, typeCode: 'CL', days: 1.5, note: 'Carried from the old register' });
    await expect(recordOpeningLeave(t.db, hr.actor, { employeeId: staffEmp, typeCode: 'CL', days: 1, note: 'again' })).rejects.toThrow(/already recorded/);
    expect(await leaveBalances(t.db, staffEmp)).toEqual({ CL: 27 });
  });

  it('apply → the head decides (not the person, not a stranger) → balance used; overlap refused; cancel returns it', async () => {
    await expect(applyLeave(t.db, staffS.actor, { typeCode: 'CL', fromDate: mon, toDate: addDays(mon, 3), reason: 'Trip' })).rejects.toThrow(/at most 3 days/);
    const { requestId, units } = await applyLeave(t.db, staffS.actor, { typeCode: 'CL', fromDate: mon, toDate: addDays(mon, 2), reason: 'Family function' });
    expect(units).toBe(6);
    await expect(applyLeave(t.db, staffS.actor, { typeCode: 'LOP', fromDate: addDays(mon, 1), toDate: addDays(mon, 1), reason: 'overlap' })).rejects.toMatchObject({ cause: { message: expect.stringMatching(/already covers/) } });
    expect((await leaveToDecide(t.db, headS.actor)).map((r) => r.id)).toEqual([requestId]);
    await expect(decideLeave(t.db, other.actor, { requestId, approve: true })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(decideLeave(t.db, headS.actor, { requestId, approve: false })).rejects.toThrow(/Say why/);
    await decideLeave(t.db, headS.actor, { requestId, approve: true });
    expect((await leaveBalances(t.db, staffEmp)).CL).toBe(21);
    await cancelLeave(t.db, staffS.actor, { requestId });
    expect((await leaveBalances(t.db, staffEmp)).CL).toBe(27);
    await expect(t.db.delete(leaveLedger).where(eq(leaveLedger.employeeId, staffEmp))).rejects.toMatchObject({ cause: { message: expect.stringMatching(/never changed/) } });
    await expect(t.db.update(leaveRequests).set({ status: 'PENDING' }).where(eq(leaveRequests.id, requestId))).rejects.toMatchObject({ cause: { message: expect.stringMatching(/moves forward/) } });
  });

  it('not more than the balance; an OH\'s own leave goes to an MD; approved leave shows in attendance', async () => {
    const big = await applyLeave(t.db, staffS.actor, { typeCode: 'LOP', fromDate: mon, toDate: mon, reason: 'Personal' });
    await decideLeave(t.db, headS.actor, { requestId: big.requestId, approve: true });
    expect((await leaveBalances(t.db, staffEmp)).LOP).toBe(-2);
    const own = await applyLeave(t.db, oh.actor, { typeCode: 'CL', fromDate: mon, toDate: mon, reason: 'Hospital visit' });
    await expect(decideLeave(t.db, oh.actor, { requestId: own.requestId, approve: true })).rejects.toBeInstanceOf(ForbiddenError);
    expect(await leaveToDecide(t.db, headS.actor)).toEqual([]);
    await decideLeave(t.db, md.actor, { requestId: own.requestId, approve: true });
    const days = await attendanceForMonth(t.db, staffEmp, mon.slice(0, 7));
    expect(days.find((d) => d.date === mon)!.status).toBe('LEAVE');
    expect((await myLeave(t.db, staffS.actor))!.requests.map((r) => r.status).sort()).toEqual(['APPROVED', 'CANCELLED']);
  });
});
