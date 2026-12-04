// Stage 9 · D — payroll: worked examples of the one line calculation (unpaid days, PF to the ceiling, ESI only within its
// ceiling, PT slab, net rounding), then on a real database: salaries approved by an MD; a month prepared only once its
// attendance is locked (absent days unpaid); an adjustment; HR → OH → MD (three people); one balanced journal; Accounts
// pays with a second person after every bank account is checked; payslips.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { attendanceEvents, attendanceMonthLocks, eq, payrollRuns, sql } from '@mmgc/db';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { addDays, computePayrollLine, todayIST, type PayrollComponents, type PayrollDayPay, type PayrollStatutory } from '@mmgc/domain';
import { ensureAccount, post } from '@mmgc/ledger';
import { ForbiddenError, TwoPersonViolation, updateSetting } from '@mmgc/platform';
import { makeStaff, seedBranch, type TestStaff } from '@mmgc/platform/testing';
import {
  adjustPayrollLine, approvePayrollRun, checkSalaryPayment, createEmployee, decideSalary, linkEmployeeLogin, myPayslips, payrollRunDetail, preparePayrollRun, prepareSalaryPayment,
  proposeSalary, reviewPayrollRun, salaryBankList, storeEmployeeSecret, verifyEmployeeBank,
} from './index';

const R = (n: number) => BigInt(Math.round(n * 100));
const DEFS: PayrollComponents = { components: [{ code: 'BASIC', name: 'Basic', pfWage: true, esiWage: true }, { code: 'HRA', name: 'HRA', pfWage: false, esiWage: true }, { code: 'CONV', name: 'Conveyance', pfWage: false, esiWage: true }] };
const DAY: PayrollDayPay = { divisor: 'CALENDAR', unpaidLeaveTypes: ['LOP'], roundNetTo: 'RUPEE' };
const STAT: PayrollStatutory = {
  pf: { employeeBps: 1200, employerBps: 1200, wageCeilingPaise: '1500000', rounding: 'NEAREST_RUPEE' },
  esi: { employeeBps: 75, employerBps: 325, grossCeilingPaise: '2100000', rounding: 'UP_RUPEE' },
  pt: { slabs: [{ grossAbovePaise: '1200000', monthlyPaise: '17100' }, { grossAbovePaise: '2000000', monthlyPaise: '20800' }] }, caNote: 'Test values, not MMGC rates',
};

describe('Stage 9 · D — the line', () => {
  it('2 unpaid days of 30; PF on basic; no ESI above its ceiling; PT slab', () => {
    const r = computePayrollLine({ components: { BASIC: R(15000), HRA: R(6000), CONV: R(1500) }, defs: DEFS, daysInMonth: 30, unpaidUnits: 4, dayPay: DAY, statutory: STAT });
    expect(r).toMatchObject({ monthlyGross: R(22500), earnedGross: R(21000), pfEmployee: R(1680), pfEmployer: R(1680), esiEmployee: 0n, pt: R(208), net: R(19112), roundOff: 0n });
    expect(r.earned).toEqual({ BASIC: R(14000), HRA: R(5600), CONV: R(1400) });
  });
  it('ESI within its ceiling (rounded up); a TDS deduction; net rounded to the rupee', () => {
    const r = computePayrollLine({ components: { BASIC: R(10000), HRA: R(4000) }, defs: DEFS, daysInMonth: 31, unpaidUnits: 0, dayPay: DAY, statutory: STAT, adjustments: [{ kind: 'DEDUCTION', label: 'TDS', paise: R(333.33) }] });
    expect(r).toMatchObject({ pfEmployee: R(1200), esiEmployee: R(105), esiEmployer: R(455), pt: R(171), otherDeductions: R(333.33), net: R(12191), roundOff: R(0.33) });
    const big = computePayrollLine({ components: { BASIC: R(30000) }, defs: DEFS, daysInMonth: 30, unpaidUnits: 0, dayPay: { ...DAY, divisor: 'FIXED_26' }, statutory: STAT });
    expect(big.pfEmployee).toBe(R(1800)); // PF wages capped at ₹15,000
  });
});

let t: TestDb;
let hr: TestStaff; let oh: TestStaff; let md: TestStaff; let md2: TestStaff; let acc: TestStaff; let acc2: TestStaff; let aS: TestStaff;
let a: string; let b: string; let branchId: string; let bankId: string;
const month = addDays(`${todayIST().slice(0, 7)}-01`, -1).slice(0, 7);
const days = (() => { const out: string[] = []; for (let d = `${month}-01`; d.startsWith(month); d = addDays(d, 1)) out.push(d); return out; })();
const working = days.filter((d) => new Date(`${d}T00:00:00Z`).getUTCDay() !== 0);

beforeAll(async () => {
  t = await createTestDb();
  branchId = (await seedBranch(t.db)).id;
  [hr, oh, md, md2, acc, acc2, aS] = await Promise.all([
    makeStaff(t.db, { roles: ['HR_ADMIN'], name: 'HR One' }), makeStaff(t.db, { roles: ['OH'], name: 'OH One' }), makeStaff(t.db, { roles: ['MD'], name: 'MD One' }),
    makeStaff(t.db, { roles: ['MD'], name: 'MD Two' }), makeStaff(t.db, { roles: ['ACCOUNTS'], name: 'Accounts One' }), makeStaff(t.db, { roles: ['ACCOUNTS'], name: 'Accounts Two' }),
    makeStaff(t.db, { roles: ['OPERATIONS'], name: 'Staff A' }),
  ]);
  const base = { mobile: '9876543210', branchId, department: 'OPERATIONS', designation: 'Staff', joinDate: '2025-01-01' } as const;
  a = (await createEmployee(t.db, hr.actor, { ...base, fullName: 'Staff A' })).employeeId;
  b = (await createEmployee(t.db, hr.actor, { ...base, fullName: 'Staff B' })).employeeId;
  await linkEmployeeLogin(t.db, md.actor, { employeeId: a, staffId: aS.id });
  await updateSetting(t.db, md.actor, 'hr.workingTime', { shiftStart: '09:30', shiftEnd: '18:00', weeklyOff: [0] });
  // Full attendance for both, except A misses the first two working days.
  for (const [emp, skip] of [[a, 2], [b, 0]] as const) {
    for (const d of working.slice(skip)) {
      for (const [kind, hhmm] of [['IN', '09:25'], ['OUT', '18:05']] as const) {
        await t.db.insert(attendanceEvents).values({ employeeId: emp, kind, at: new Date(`${d}T${hhmm}:00+05:30`), photoKey: `selfies/${randomUUID()}.jpg`, clientEventId: randomUUID(), createdBy: hr.id });
      }
    }
  }
  bankId = (await ensureAccount(t.db, { code: 'BANK:P9', name: 'Salary account', type: 'ASSET', kind: 'BANK', bankName: 'Sample Bank', bankAccountLast4: '9999' })).id;
  await ensureAccount(t.db, { code: 'OPENING:P9', name: 'Opening', type: 'EQUITY', kind: 'OTHER' });
  await t.db.transaction((tx) => post(tx, md.actor, { kind: 'OPENING_BALANCE', businessDate: addDays(todayIST(), -40), branchId, source: { type: 'test', id: randomUUID() }, narration: 'Opening',
    entries: [{ accountCode: 'BANK:P9', side: 'DR', amountPaise: R(500000) }, { accountCode: 'OPENING:P9', side: 'CR', amountPaise: R(500000) }] }));
}, 180_000);
afterAll(async () => { await t?.drop(); });

describe('Stage 9 · D — the month on a real database', () => {
  it('salaries: HR proposes, an MD (not HR) approves', async () => {
    await expect(proposeSalary(t.db, hr.actor, { employeeId: a, effectiveFrom: '2025-01-01', components: { BASIC: '15000' }, note: 'Joining salary' })).rejects.toThrow(/salary components/);
    await updateSetting(t.db, md.actor, 'payroll.components', DEFS);
    const sa = await proposeSalary(t.db, hr.actor, { employeeId: a, effectiveFrom: '2025-01-01', components: { BASIC: '15,000', HRA: '6000', CONV: '1500' }, note: 'Joining salary' });
    const sb = await proposeSalary(t.db, hr.actor, { employeeId: b, effectiveFrom: '2025-01-01', components: { BASIC: '10000', HRA: '4000' }, note: 'Joining salary' });
    await expect(decideSalary(t.db, hr.actor, { structureId: sa.structureId, approve: true })).rejects.toBeInstanceOf(ForbiddenError);
    for (const s of [sa, sb]) await decideSalary(t.db, md.actor, { structureId: s.structureId, approve: true });
  });

  it('prepared only after the lock and the settings; absent days unpaid; adjust; OH then MD; one balanced journal', async () => {
    await expect(preparePayrollRun(t.db, hr.actor, month)).rejects.toThrow(/Lock/);
    await t.db.insert(attendanceMonthLocks).values({ month, lockedBy: hr.id });
    await expect(preparePayrollRun(t.db, hr.actor, month)).rejects.toThrow(/unpaid days/);
    await updateSetting(t.db, md.actor, 'payroll.dayPay', DAY);
    await updateSetting(t.db, md.actor, 'payroll.statutory', STAT);
    const r = await preparePayrollRun(t.db, hr.actor, month);
    expect(r).toMatchObject({ lines: 2, missing: [] });
    const d1 = (await payrollRunDetail(t.db, md.actor, month))!;
    const la = d1.lines.find((l) => l.full_name === 'Staff A')!;
    expect(la.unpaid_units).toBe(4);
    const exp = computePayrollLine({ components: { BASIC: R(15000), HRA: R(6000), CONV: R(1500) }, defs: DEFS, daysInMonth: days.length, unpaidUnits: 4, dayPay: DAY, statutory: STAT });
    expect(la.net).toBe(exp.net.toString());
    await adjustPayrollLine(t.db, hr.actor, { lineId: d1.lines.find((l) => l.full_name === 'Staff B')!.id, kind: 'DEDUCTION', label: 'TDS (CA)', rupees: '333.33' });
    expect((await preparePayrollRun(t.db, hr.actor, month)).lines).toBe(2); // re-prepare keeps the adjustment
    const d2 = (await payrollRunDetail(t.db, md.actor, month))!;
    expect(d2.lines.find((l) => l.full_name === 'Staff B')!.net).toBe(R(12191).toString());
    await expect(approvePayrollRun(t.db, md.actor, { runId: r.runId })).rejects.toThrow(/not waiting for an MD/);
    await reviewPayrollRun(t.db, oh.actor, { runId: r.runId });
    await expect(adjustPayrollLine(t.db, hr.actor, { lineId: d2.lines.find((l) => l.full_name === 'Staff A')!.id, kind: 'EARNING', label: 'Bonus', rupees: '100' })).rejects.toMatchObject({ cause: { message: expect.stringMatching(/never change/) } });
    await approvePayrollRun(t.db, md.actor, { runId: r.runId });
    const bal = (await t.db.execute(sql`SELECT a.code, sum(CASE WHEN e.side = 'DR' THEN e.amount_paise ELSE -e.amount_paise END)::text AS b FROM ledger_entries e
      JOIN ledger_accounts a ON a.id = e.account_id JOIN ledger_transactions x ON x.id = e.transaction_id WHERE x.kind = 'PAYROLL' GROUP BY a.code`)).rows as { code: string; b: string }[];
    const m = Object.fromEntries(bal.map((x) => [x.code, BigInt(x.b)]));
    expect(m.SALARY_PAYABLE).toBe(-(exp.net + R(12191)));
    expect(Object.values(m).reduce((s, x) => s + x, 0n)).toBe(0n);
  });

  it('pay: every bank account checked; Accounts prepares, a second Accounts person checks; payslips', async () => {
    const [run] = await t.db.select().from(payrollRuns).where(eq(payrollRuns.month, month));
    await expect(prepareSalaryPayment(t.db, acc.actor, { runId: run!.id, fromAccountId: bankId })).rejects.toThrow(/No checked bank account for: Staff A .*Staff B/);
    for (const [emp, no] of [[a, '111122223333'], [b, '444455556666']] as const) {
      const { secretId } = await storeEmployeeSecret(t.db, hr.actor, { employeeId: emp, kind: 'BANK_ACCOUNT', value: no, ifsc: 'SBIN0001234' });
      await verifyEmployeeBank(t.db, md2.actor, { secretId });
    }
    await prepareSalaryPayment(t.db, acc.actor, { runId: run!.id, fromAccountId: bankId });
    const list = await salaryBankList(t.db, acc.actor, run!.id);
    expect(list.rows.map((x) => x.account)).toEqual(['111122223333', '444455556666']);
    await expect(checkSalaryPayment(t.db, acc.actor, { runId: run!.id, reference: 'NEFT-123456' })).rejects.toBeInstanceOf(TwoPersonViolation);
    await checkSalaryPayment(t.db, acc2.actor, { runId: run!.id, reference: 'NEFT-123456' });
    const [paid] = await t.db.select().from(payrollRuns).where(eq(payrollRuns.id, run!.id));
    expect(paid!.status).toBe('PAID');
    const slips = await myPayslips(t.db, aS.actor);
    expect(slips!.rows).toHaveLength(1);
    expect(slips!.rows[0]!.month).toBe(month);
  });
});
