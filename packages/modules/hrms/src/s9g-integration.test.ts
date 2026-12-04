// Stage 9 · G — one month end to end: locked attendance with an approved unpaid day, an approved incentive list, an
// advance and an approved claim all reach one payroll line computed by computePayrollLine; HR → OH → MD; balanced journals;
// two Accounts people pay; the payslip shows it; marking the exit removes access at once.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { attendanceEvents, customers, eq, payrollRuns, requests, sql, staff } from '@mmgc/db';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import {
  ADVANCE_PAYROLL_LABEL, CLAIMS_PAYROLL_LABEL, DEFAULT_GOLD_LOAN_CHAIN_VERSION, INCENTIVE_PAYROLL_LABEL, addDays, computePayrollLine, todayIST, type PayrollComponents, type PayrollDayPay, type PayrollStatutory,
} from '@mmgc/domain';
import { ensureAccount, post } from '@mmgc/ledger';
import { updateSetting } from '@mmgc/platform';
import { makeStaff, seedBranch, type TestStaff } from '@mmgc/platform/testing';
import {
  advanceIncentiveList, applyLeave, approvePayrollRun, checkSalaryPayment, createEmployee, decideAdvance, decideClaim, decideLeave, decideSalary, linkEmployeeLogin, lockAttendanceMonth,
  markExit, myPayslips, payAdvance, payrollRunDetail, prepareIncentiveList, preparePayrollRun, prepareSalaryPayment, proposeSalary, requestAdvance, reviewPayrollRun, storeEmployeeSecret,
  submitClaim, verifyEmployeeBank,
} from './index';

const R = (n: number) => BigInt(Math.round(n * 100));
const DEFS: PayrollComponents = { components: [{ code: 'BASIC', name: 'Basic', pfWage: true, esiWage: false }, { code: 'HRA', name: 'HRA', pfWage: false, esiWage: false }] };
const DAY: PayrollDayPay = { divisor: 'CALENDAR', unpaidLeaveTypes: ['LOP'], roundNetTo: 'RUPEE' };
const STAT: PayrollStatutory = { pf: { employeeBps: 1200, employerBps: 1200, wageCeilingPaise: '1500000', rounding: 'NEAREST_RUPEE' }, esi: null, pt: null, caNote: 'Test values' };
let t: TestDb;
let hr: TestStaff; let oh: TestStaff; let md: TestStaff; let md2: TestStaff; let acc: TestStaff; let acc2: TestStaff; let ops: TestStaff;
let emp: string; let branchId: string; let bankId: string;
const month = addDays(`${todayIST().slice(0, 7)}-01`, -1).slice(0, 7);
const days: string[] = []; for (let d = `${month}-01`; d.startsWith(month); d = addDays(d, 1)) days.push(d);
const working = days.filter((d) => new Date(`${d}T00:00:00Z`).getUTCDay() !== 0);
const lopDay = working[5]!;

beforeAll(async () => {
  t = await createTestDb();
  branchId = (await seedBranch(t.db)).id;
  [hr, oh, md, md2, acc, acc2, ops] = await Promise.all([
    makeStaff(t.db, { roles: ['HR_ADMIN'], name: 'HR One' }), makeStaff(t.db, { roles: ['OH'], name: 'OH One' }), makeStaff(t.db, { roles: ['MD'], name: 'MD One' }),
    makeStaff(t.db, { roles: ['MD'], name: 'MD Two' }), makeStaff(t.db, { roles: ['ACCOUNTS'], name: 'Accounts One' }), makeStaff(t.db, { roles: ['ACCOUNTS'], name: 'Accounts Two' }),
    makeStaff(t.db, { roles: ['OPERATIONS'], name: 'Ops One' }),
  ]);
  emp = (await createEmployee(t.db, hr.actor, { fullName: 'Ops One', mobile: '9876543210', branchId, department: 'OPERATIONS', designation: 'Staff', joinDate: '2025-01-01' })).employeeId;
  await linkEmployeeLogin(t.db, md.actor, { employeeId: emp, staffId: ops.id });
  for (const [k, v] of [
    ['hr.workingTime', { shiftStart: '09:30', shiftEnd: '18:00', weeklyOff: [0] }],
    ['hr.leaveTypes', { types: [{ code: 'LOP', name: 'Leave without pay', yearlyDays: 0, allowNegative: true, maxDaysPerRequest: null }] }],
    ['payroll.components', DEFS], ['payroll.dayPay', DAY], ['payroll.statutory', STAT],
    ['incentives.rules', { rules: [{ role: 'OPERATIONS', source: 'GOLD_LOAN', perCasePaise: '20000', bps: 0 }], minimumPaise: '0', capPaise: null }],
    ['staffLoans.limits', { maxPaise: '2000000', maxMonths: 6, maxOpen: 1 }],
    ['expenses.claims', { categories: [{ code: 'TRAVEL', name: 'Travel', maxPaise: null }], withinDays: 90 }],
  ] as const) await updateSetting(t.db, md.actor, k as never, v as never);
  bankId = (await ensureAccount(t.db, { code: 'BANK:G9', name: 'Main account', type: 'ASSET', kind: 'BANK', bankName: 'Sample Bank', bankAccountLast4: '2222' })).id;
  await ensureAccount(t.db, { code: 'OPENING:G9', name: 'Opening', type: 'EQUITY', kind: 'OTHER' });
  await t.db.transaction((tx) => post(tx, md.actor, { kind: 'OPENING_BALANCE', businessDate: addDays(todayIST(), -70), branchId, source: { type: 'test', id: randomUUID() }, narration: 'Opening',
    entries: [{ accountCode: 'BANK:G9', side: 'DR', amountPaise: R(500000) }, { accountCode: 'OPENING:G9', side: 'CR', amountPaise: R(500000) }] }));
  for (const d of working) {
    if (d === lopDay) continue;
    for (const [kind, hhmm] of [['IN', '09:25'], ['OUT', '18:05']] as const) {
      await t.db.insert(attendanceEvents).values({ employeeId: emp, kind, at: new Date(`${d}T${hhmm}:00+05:30`), photoKey: `selfies/${randomUUID()}.jpg`, clientEventId: randomUUID(), createdBy: hr.id });
    }
  }
  const customerId = (await t.db.insert(customers).values({ cid: 'CID0902', branchId, fullName: 'Kumar', nameNormalised: 'kumar' }).returning())[0]!.id;
  const at = new Date(`${working[3]}T12:00:00+05:30`);
  await t.db.insert(requests).values({ ref: 'REQ900101', type: 'GOLD_LOAN', chainVersion: DEFAULT_GOLD_LOAN_CHAIN_VERSION, customerId, branchId, amountPaise: R(100000), raisedBy: ops.id, status: 'COMPLETED', closedAt: at, raisedAt: at });
}, 240_000);
afterAll(async () => { await t?.drop(); });

describe('Stage 9 · G — one month end to end', () => {
  it('every source reaches the line; HR → OH → MD; balanced; two people pay; payslip; exit', async () => {
    const { requestId: leaveId } = await applyLeave(t.db, ops.actor, { typeCode: 'LOP', fromDate: lopDay, toDate: lopDay, reason: 'Personal work' });
    await decideLeave(t.db, oh.actor, { requestId: leaveId, approve: true });
    await lockAttendanceMonth(t.db, hr.actor, month);

    const { listId } = await prepareIncentiveList(t.db, hr.actor, month);
    await advanceIncentiveList(t.db, oh.actor, { listId, step: 'review' });
    await advanceIncentiveList(t.db, md.actor, { listId, step: 'approve' });

    const { advanceId } = await requestAdvance(t.db, ops.actor, { rupees: '6000', months: 3, reason: 'House repair' });
    await decideAdvance(t.db, md.actor, { advanceId, approve: true });
    await payAdvance(t.db, acc.actor, { advanceId, step: 'prepare', fromAccountId: bankId });
    await payAdvance(t.db, acc2.actor, { advanceId, step: 'check', reference: 'NEFT-100200' });
    const { claimId } = await submitClaim(t.db, ops.actor, { category: 'TRAVEL', spentOn: working[2]!, rupees: '300', billNo: 'T-9', note: 'Bus to a customer' });
    await decideClaim(t.db, oh.actor, { claimId, approve: true });

    const { structureId } = await proposeSalary(t.db, hr.actor, { employeeId: emp, effectiveFrom: '2025-01-01', components: { BASIC: '15000', HRA: '6000' }, note: 'Joining salary' });
    await decideSalary(t.db, md.actor, { structureId, approve: true });
    const { runId } = await preparePayrollRun(t.db, hr.actor, month);
    const [line] = (await payrollRunDetail(t.db, md.actor, month))!.lines;
    expect(line!.unpaid_units).toBe(2);
    const expected = computePayrollLine({
      components: { BASIC: R(15000), HRA: R(6000) }, defs: DEFS, daysInMonth: days.length, unpaidUnits: 2, dayPay: DAY, statutory: STAT,
      adjustments: [{ kind: 'EARNING', label: INCENTIVE_PAYROLL_LABEL, paise: R(200) }, { kind: 'REIMBURSEMENT', label: CLAIMS_PAYROLL_LABEL, paise: R(300) }, { kind: 'DEDUCTION', label: ADVANCE_PAYROLL_LABEL, paise: R(2000) }],
    });
    expect(line!.net).toBe(expected.net.toString());

    await reviewPayrollRun(t.db, oh.actor, { runId });
    await approvePayrollRun(t.db, md2.actor, { runId });
    const { secretId } = await storeEmployeeSecret(t.db, hr.actor, { employeeId: emp, kind: 'BANK_ACCOUNT', value: '123412341234', ifsc: 'SBIN0001234' });
    await verifyEmployeeBank(t.db, md.actor, { secretId });
    await prepareSalaryPayment(t.db, acc.actor, { runId, fromAccountId: bankId });
    await checkSalaryPayment(t.db, acc2.actor, { runId, reference: 'NEFT-SAL-11' });
    expect((await t.db.select().from(payrollRuns).where(eq(payrollRuns.id, runId)))[0]!.status).toBe('PAID');

    const bal = (await t.db.execute(sql`SELECT a.code, sum(CASE WHEN e.side = 'DR' THEN e.amount_paise ELSE -e.amount_paise END)::text AS b FROM ledger_entries e
      JOIN ledger_accounts a ON a.id = e.account_id GROUP BY a.code`)).rows as { code: string; b: string }[];
    const m = Object.fromEntries(bal.map((x) => [x.code, BigInt(x.b)]));
    expect(Object.values(m).reduce((s, x) => s + x, 0n)).toBe(0n);
    expect(m.SALARY_PAYABLE ?? 0n).toBe(0n);
    expect(m.STAFF_ADVANCE).toBe(R(4000));
    expect(m['BANK:G9']).toBe(R(500000) - R(6000) - expected.net);

    const slips = (await myPayslips(t.db, ops.actor))!;
    expect(slips.rows[0]!.adjustments.map((a) => a.label).sort()).toEqual([ADVANCE_PAYROLL_LABEL, CLAIMS_PAYROLL_LABEL, INCENTIVE_PAYROLL_LABEL].sort());

    await markExit(t.db, hr.actor, { employeeId: emp, kind: 'TERMINATION', lastDay: todayIST(), reason: 'Policy breach (test)' });
    expect((await t.db.select().from(staff).where(eq(staff.id, ops.id)))[0]!.active).toBe(false);
  });
});
