// Stage 9 · F — advances, expense claims, exit. On a real database: an advance within the limits, approved by an MD, paid by
// two Accounts people; a claim approved by the head; the next payroll pays the claim and recovers the advance, and its journal
// balances; an exit removes access in the same transaction; the settlement takes the advance left and waits for every desk.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { attendanceEvents, attendanceMonthLocks, eq, employeeExits, sql, staff } from '@mmgc/db';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { ADVANCE_PAYROLL_LABEL, CLAIMS_PAYROLL_LABEL, addDays, advanceInstalment, todayIST, type PayrollComponents, type PayrollStatutory } from '@mmgc/domain';
import { ensureAccount, post } from '@mmgc/ledger';
import { ForbiddenError, TwoPersonViolation, updateSetting } from '@mmgc/platform';
import { makeStaff, seedBranch, type TestStaff } from '@mmgc/platform/testing';
import {
  advanceBalance, approvePayrollRun, approveSettlement, clearExit, createEmployee, decideAdvance, decideClaim, decideSalary, exitDetail, linkEmployeeLogin, markExit, payAdvance,
  paySettlement, payrollRunDetail, preparePayrollRun, prepareSettlement, proposeSalary, requestAdvance, reviewPayrollRun, submitClaim,
} from './index';

const R = (n: number) => BigInt(Math.round(n * 100));
let t: TestDb;
let hr: TestStaff; let oh: TestStaff; let md: TestStaff; let acc: TestStaff; let acc2: TestStaff; let lk: TestStaff; let itAdmin: TestStaff; let ops: TestStaff;
let opsEmp: string; let branchId: string; let bankId: string; let advanceId: string;
const month = addDays(`${todayIST().slice(0, 7)}-01`, -1).slice(0, 7);

describe('Stage 9 · F — the instalment', () => {
  it('amount ÷ months rounded up to the rupee, never more than what is left', () => {
    expect(advanceInstalment(R(10000), 3, R(10000))).toBe(R(3334));
    expect(advanceInstalment(R(10000), 3, R(1500))).toBe(R(1500));
  });
});

beforeAll(async () => {
  t = await createTestDb();
  branchId = (await seedBranch(t.db)).id;
  [hr, oh, md, acc, acc2, lk, itAdmin, ops] = await Promise.all([
    makeStaff(t.db, { roles: ['HR_ADMIN'], name: 'HR One' }), makeStaff(t.db, { roles: ['OH'], name: 'OH One' }), makeStaff(t.db, { roles: ['MD'], name: 'MD One' }),
    makeStaff(t.db, { roles: ['ACCOUNTS'], name: 'Accounts One' }), makeStaff(t.db, { roles: ['ACCOUNTS'], name: 'Accounts Two' }), makeStaff(t.db, { roles: ['LOCKER'], name: 'Locker One' }),
    makeStaff(t.db, { roles: ['IT_ADMIN'], name: 'IT One' }), makeStaff(t.db, { roles: ['OPERATIONS'], name: 'Ops One' }),
  ]);
  opsEmp = (await createEmployee(t.db, hr.actor, { fullName: 'Ops One', mobile: '9876543210', branchId, department: 'OPERATIONS', designation: 'Staff', joinDate: '2025-01-01' })).employeeId;
  await linkEmployeeLogin(t.db, md.actor, { employeeId: opsEmp, staffId: ops.id });
  bankId = (await ensureAccount(t.db, { code: 'BANK:F9', name: 'Main account', type: 'ASSET', kind: 'BANK', bankName: 'Sample Bank', bankAccountLast4: '1111' })).id;
  await ensureAccount(t.db, { code: 'OPENING:F9', name: 'Opening', type: 'EQUITY', kind: 'OTHER' });
  await t.db.transaction((tx) => post(tx, md.actor, { kind: 'OPENING_BALANCE', businessDate: addDays(todayIST(), -60), branchId, source: { type: 'test', id: randomUUID() }, narration: 'Opening',
    entries: [{ accountCode: 'BANK:F9', side: 'DR', amountPaise: R(500000) }, { accountCode: 'OPENING:F9', side: 'CR', amountPaise: R(500000) }] }));
}, 180_000);
afterAll(async () => { await t?.drop(); });

describe('Stage 9 · F — on a real database', () => {
  it('advance: within the limits; an MD approves; two Accounts people pay', async () => {
    await expect(requestAdvance(t.db, ops.actor, { rupees: '9000', months: 3, reason: 'Family medical need' })).rejects.toThrow(/advance limits/);
    await updateSetting(t.db, md.actor, 'staffLoans.limits', { maxPaise: '2000000', maxMonths: 6, maxOpen: 1 });
    await expect(requestAdvance(t.db, ops.actor, { rupees: '25000', months: 3, reason: 'Family medical need' })).rejects.toThrow(/at most ₹20000/);
    advanceId = (await requestAdvance(t.db, ops.actor, { rupees: '9000', months: 3, reason: 'Family medical need' })).advanceId;
    await expect(requestAdvance(t.db, ops.actor, { rupees: '1000', months: 1, reason: 'Another one now' })).rejects.toThrow(/At most 1/);
    await expect(decideAdvance(t.db, hr.actor, { advanceId, approve: true })).rejects.toBeInstanceOf(ForbiddenError);
    await decideAdvance(t.db, md.actor, { advanceId, approve: true });
    await payAdvance(t.db, acc.actor, { advanceId, step: 'prepare', fromAccountId: bankId });
    await expect(payAdvance(t.db, acc.actor, { advanceId, step: 'check', reference: 'NEFT-778899' })).rejects.toBeInstanceOf(TwoPersonViolation);
    await payAdvance(t.db, acc2.actor, { advanceId, step: 'check', reference: 'NEFT-778899' });
    expect(await advanceBalance(t.db, opsEmp)).toBe(R(9000));
  });

  it('claim: within the rules, once per bill; the head approves', async () => {
    const day = `${month}-10`;
    await expect(submitClaim(t.db, ops.actor, { category: 'TRAVEL', spentOn: day, rupees: '350', billNo: 'B-1', note: 'Bus to the branch' })).rejects.toThrow(/claim categories/);
    await updateSetting(t.db, md.actor, 'expenses.claims', { categories: [{ code: 'TRAVEL', name: 'Travel', maxPaise: '200000' }], withinDays: 60 });
    const { claimId } = await submitClaim(t.db, ops.actor, { category: 'TRAVEL', spentOn: day, rupees: '350', billNo: 'B-1', note: 'Bus to the branch' });
    await expect(submitClaim(t.db, ops.actor, { category: 'TRAVEL', spentOn: day, rupees: '350', billNo: 'B-1', note: 'Bus to the branch' })).rejects.toThrow(/already claimed/);
    await expect(submitClaim(t.db, ops.actor, { category: 'TRAVEL', spentOn: addDays(todayIST(), -90), rupees: '50', note: 'Old bill' })).rejects.toThrow(/within 60 days/);
    await decideClaim(t.db, oh.actor, { claimId, approve: true });
  });

  it('payroll pays the claim and recovers the advance; the journal balances', async () => {
    await updateSetting(t.db, md.actor, 'payroll.components', { components: [{ code: 'BASIC', name: 'Basic', pfWage: false, esiWage: false }] } satisfies PayrollComponents);
    await updateSetting(t.db, md.actor, 'payroll.dayPay', { divisor: 'CALENDAR', unpaidLeaveTypes: [], roundNetTo: 'PAISA' });
    await updateSetting(t.db, md.actor, 'payroll.statutory', { pf: null, esi: null, pt: null, caNote: 'Test values' } satisfies PayrollStatutory);
    await updateSetting(t.db, md.actor, 'hr.workingTime', { shiftStart: '09:30', shiftEnd: '18:00', weeklyOff: [0] });
    const { structureId } = await proposeSalary(t.db, hr.actor, { employeeId: opsEmp, effectiveFrom: '2025-01-01', components: { BASIC: '20000' }, note: 'Joining salary' });
    await decideSalary(t.db, md.actor, { structureId, approve: true });
    for (let d = `${month}-01`; d.startsWith(month); d = addDays(d, 1)) {
      if (new Date(`${d}T00:00:00Z`).getUTCDay() === 0) continue;
      for (const [kind, hhmm] of [['IN', '09:25'], ['OUT', '18:05']] as const) {
        await t.db.insert(attendanceEvents).values({ employeeId: opsEmp, kind, at: new Date(`${d}T${hhmm}:00+05:30`), photoKey: `selfies/${randomUUID()}.jpg`, clientEventId: randomUUID(), createdBy: hr.id });
      }
    }
    await t.db.insert(attendanceMonthLocks).values({ month, lockedBy: hr.id });
    const { runId } = await preparePayrollRun(t.db, hr.actor, month);
    await preparePayrollRun(t.db, hr.actor, month); // re-prepare: the claim stays with this run, nothing doubles
    const [line] = (await payrollRunDetail(t.db, md.actor, month))!.lines;
    expect(line!.adjustments).toEqual(expect.arrayContaining([
      { kind: 'REIMBURSEMENT', label: CLAIMS_PAYROLL_LABEL, paise: R(350).toString() }, { kind: 'DEDUCTION', label: ADVANCE_PAYROLL_LABEL, paise: R(3000).toString() },
    ]));
    expect(line!.net).toBe((R(20000) + R(350) - R(3000)).toString());
    await reviewPayrollRun(t.db, oh.actor, { runId });
    await approvePayrollRun(t.db, md.actor, { runId });
    const bal = (await t.db.execute(sql`SELECT a.code, sum(CASE WHEN e.side = 'DR' THEN e.amount_paise ELSE -e.amount_paise END)::text AS b FROM ledger_entries e
      JOIN ledger_accounts a ON a.id = e.account_id GROUP BY a.code`)).rows as { code: string; b: string }[];
    const m = Object.fromEntries(bal.map((x) => [x.code, BigInt(x.b)]));
    expect(m.STAFF_ADVANCE).toBe(R(6000));
    expect(m.STAFF_CLAIMS_EXPENSE).toBe(R(350));
    expect(await advanceBalance(t.db, opsEmp)).toBe(R(6000));
  });

  it('exit: access goes at once; desks clear; the settlement takes the advance left and waits for every desk', async () => {
    await expect(markExit(t.db, ops.actor, { employeeId: opsEmp, kind: 'RESIGNATION', lastDay: addDays(todayIST(), 20), reason: 'Moving to another city' })).rejects.toBeInstanceOf(ForbiddenError);
    const { exitId } = await markExit(t.db, hr.actor, { employeeId: opsEmp, kind: 'RESIGNATION', lastDay: addDays(todayIST(), 20), reason: 'Moving to another city' });
    const [s] = await t.db.select().from(staff).where(eq(staff.id, ops.id));
    expect(s!.active).toBe(false);
    await expect(markExit(t.db, hr.actor, { employeeId: opsEmp, kind: 'TERMINATION', lastDay: todayIST(), reason: 'Second time' })).rejects.toThrow(/already marked/);
    const r = await prepareSettlement(t.db, hr.actor, { exitId, items: [{ kind: 'EARN', label: 'Salary for 12 days', rupees: '8000' }, { kind: 'EARN', label: 'Leave encashment', rupees: '1500' }] });
    expect(r.netPaise).toBe(R(3500)); // 8000 + 1500 − 6000 advance
    await expect(clearExit(t.db, acc.actor, { exitId, desk: 'IT' })).rejects.toBeInstanceOf(ForbiddenError);
    for (const [who, desk] of [[oh, 'HEAD'], [lk, 'LOCKER'], [acc, 'ACCOUNTS'], [itAdmin, 'IT']] as const) await clearExit(t.db, who.actor, { exitId, desk });
    await expect(approveSettlement(t.db, md.actor, { exitId })).rejects.toThrow(/Still to clear: HR/);
    await expect(t.db.update(employeeExits).set({ status: 'APPROVED', approvedBy: md.id }).where(eq(employeeExits.id, exitId))).rejects.toMatchObject({ cause: { message: expect.stringMatching(/every desk must clear/) } });
    await expect(clearExit(t.db, hr.actor, { exitId, desk: 'HR' })).resolves.toBeUndefined();
    await approveSettlement(t.db, md.actor, { exitId });
    await paySettlement(t.db, acc.actor, { exitId, step: 'prepare', fromAccountId: bankId });
    await expect(paySettlement(t.db, acc.actor, { exitId, step: 'check', reference: 'NEFT-445566' })).rejects.toBeInstanceOf(TwoPersonViolation);
    await paySettlement(t.db, acc2.actor, { exitId, step: 'check', reference: 'NEFT-445566' });
    expect((await exitDetail(t.db, md.actor, exitId))!.exit.status).toBe('PAID');
    expect(await advanceBalance(t.db, opsEmp)).toBe(0n);
  });
});
