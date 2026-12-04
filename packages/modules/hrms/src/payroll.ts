// Stage 9 · D — payroll.
//   salary     → HR proposes a structure (monthly amount per component, effective from a date); an MD approves (not the
//                proposer). The month uses the structure in force on its last day.
//   run        → HR prepares a month once attendance is locked: unpaid half days = absent days + unpaid leave + days before
//                joining; computePayrollLine for each person; HR may re-prepare or add adjustments (e.g. TDS from the CA,
//                an advance recovery) while PREPARED. OH reviews, an MD approves (three different people — DB) and the
//                month posts one PAYROLL journal per branch.
//   pay        → Accounts prepares the bank payment (every person needs a checked bank account), a second Accounts person
//                checks it with the bank's reference → SALARY_PAYMENT posting; the run is PAID.
//   payslip    → each person sees their own lines of approved months.
import { z } from 'zod';
import { and, attendanceMonthLocks, employees, eq, payrollLines, payrollRuns, salaryStructures, sql, type DbOrTx } from '@mmgc/db';
import { ADVANCE_PAYROLL_LABEL, CLAIMS_PAYROLL_LABEL, INCENTIVE_PAYROLL_LABEL, addDays, computePayrollLine, todayIST, type PayrollAdjustment, type PayrollLineResult } from '@mmgc/domain';
import { ensureAccount, post } from '@mmgc/ledger';
import {
  ConflictError, NotFoundError, ValidationError, assertCan, assertDifferentPeople, completeActionItemsByDedupeKey, createActionItem, decryptSecret,
  getSetting, parseInput, recordAudit, type Actor,
} from '@mmgc/platform';
import { attendanceForMonth } from './attendance';
import { employeeVaultAad } from './employees';
import { incentiveForMonth } from './incentives';
import { advanceRecoveryFor, claimsForRun } from './exits';

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const lastDay = (month: string) => addDays(`${addDays(`${month}-01`, 32).slice(0, 7)}-01`, -1);
const toPaise = (rupees: string) => {
  const m = /^(\d{1,11})(?:\.(\d{1,2}))?$/.exec(rupees.trim().replace(/,/g, ''));
  if (!m) throw new ValidationError(`"${rupees}" is not an amount in rupees.`);
  return BigInt(m[1]!) * 100n + BigInt((m[2] ?? '').padEnd(2, '0') || '0');
};

async function settingsOrRefuse(db: DbOrTx) {
  const [defs, dayPay, statutory] = await Promise.all([getSetting(db, 'payroll.components'), getSetting(db, 'payroll.dayPay'), getSetting(db, 'payroll.statutory')]);
  if (!defs) throw new ValidationError('An MD must set the salary components (and which count for PF and ESI), in Settings.');
  if (!dayPay) throw new ValidationError('An MD must set how pay is cut for unpaid days and how net pay is rounded, in Settings.');
  if (!statutory) throw new ValidationError('The CA must give the PF, ESI and professional tax rates, entered in Settings.');
  return { defs, dayPay, statutory };
}

/** payroll.prepare — HR proposes a salary (rupees per component per month) from a date. */
export async function proposeSalary(db: DbOrTx, actor: Actor, input: { employeeId: string; effectiveFrom: string; components: Record<string, string>; note: string }) {
  assertCan(actor, 'payroll.prepare');
  const v = parseInput(z.object({ employeeId: z.string().uuid(), effectiveFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), components: z.record(z.string(), z.string()), note: z.string().trim().min(3).max(300) }), input);
  const defs = await getSetting(db, 'payroll.components');
  if (!defs) throw new ValidationError('An MD must set the salary components (and which count for PF and ESI), in Settings.');
  const known = new Set(defs.components.map((c) => c.code));
  const comps: Record<string, string> = {};
  for (const [code, r] of Object.entries(v.components)) {
    if (!r.trim()) continue;
    if (!known.has(code)) throw new ValidationError(`${code} is not a salary component in Settings.`);
    const p = toPaise(r);
    if (p > 0n) comps[code] = p.toString();
  }
  if (!Object.keys(comps).length) throw new ValidationError('Enter at least one component.');
  return db.transaction(async (tx) => {
    const [e] = await tx.select().from(employees).where(eq(employees.id, v.employeeId));
    if (!e || e.status === 'EXITED') throw new NotFoundError('This employee was not found.');
    const [s] = await tx.insert(salaryStructures).values({ employeeId: e.id, effectiveFrom: v.effectiveFrom, components: comps, note: v.note, proposedBy: actor.staffId })
      .onConflictDoNothing().returning({ id: salaryStructures.id });
    if (!s) throw new ConflictError('A salary from this date is already proposed or approved.');
    await createActionItem(tx, {
      kind: 'hr.salaryToApprove', assigneeRole: 'MD', branchId: e.branchId, entityType: 'salary_structure', entityId: s.id, href: `/hr/payroll`,
      params: { name: e.fullName, code: e.code, from: v.effectiveFrom }, dedupeKey: `hr.salaryToApprove:${s.id}`,
    });
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'salary.proposed', entityType: 'employee', entityId: e.id, after: { effectiveFrom: v.effectiveFrom, components: comps }, ip: actor.ip });
    return { structureId: s.id };
  });
}

/** payroll.approve — an MD (not the proposer) approves or rejects a salary. */
export async function decideSalary(db: DbOrTx, actor: Actor, input: { structureId: string; approve: boolean }) {
  assertCan(actor, 'payroll.approve');
  const v = parseInput(z.object({ structureId: z.string().uuid(), approve: z.boolean() }), input);
  return db.transaction(async (tx) => {
    const [s] = await tx.select().from(salaryStructures).where(eq(salaryStructures.id, v.structureId)).for('update');
    if (!s) throw new NotFoundError('This salary was not found.');
    if (s.status !== 'PROPOSED') throw new ConflictError('This salary is already decided.');
    assertDifferentPeople(s.proposedBy, actor.staffId, 'propose and approve the same salary');
    await tx.update(salaryStructures).set({ status: v.approve ? 'APPROVED' : 'REJECTED', decidedBy: actor.staffId, decidedAt: new Date() }).where(eq(salaryStructures.id, s.id));
    await completeActionItemsByDedupeKey(tx, `hr.salaryToApprove:${s.id}`);
    await recordAudit(tx, { actorStaffId: actor.staffId, action: v.approve ? 'salary.approved' : 'salary.rejected', entityType: 'employee', entityId: s.employeeId, after: { structureId: s.id }, ip: actor.ip });
  });
}

const serial = (r: PayrollLineResult) => JSON.parse(JSON.stringify(r, (_k, x) => (typeof x === 'bigint' ? x.toString() : x))) as Record<string, unknown>;

async function computeFor(db: DbOrTx, month: string, e: { id: string; joinDate: string }, structure: { components: Record<string, string> }, adjustments: PayrollAdjustment[]) {
  const { defs, dayPay, statutory } = await settingsOrRefuse(db);
  const days = await attendanceForMonth(db, e.id, month);
  const unpaidTypes = new Set(dayPay.unpaidLeaveTypes);
  const unpaidLeave = unpaidTypes.size
    ? ((await db.execute(sql`SELECT d::date::text AS d, r.half_day FROM leave_requests r, generate_series(r.from_date, r.to_date, interval '1 day') d
        WHERE r.employee_id = ${e.id} AND r.status = 'APPROVED' AND r.type_code IN (${sql.join([...unpaidTypes].map((x) => sql`${x}`), sql`, `)})
          AND d::date BETWEEN ${`${month}-01`} AND ${lastDay(month)}`)).rows as { d: string; half_day: boolean }[])
    : [];
  const unpaidLeaveDay = new Map(unpaidLeave.map((x) => [x.d, x.half_day ? 1 : 2]));
  let units = 0;
  for (const d of days) {
    if (d.date < e.joinDate) units += 2;
    else if (d.status === 'ABSENT') units += 2;
    else if (d.status === 'LEAVE' && unpaidLeaveDay.has(d.date)) units += unpaidLeaveDay.get(d.date)!;
  }
  const r = computePayrollLine({
    components: Object.fromEntries(Object.entries(structure.components).map(([k, x]) => [k, BigInt(x)])), defs, daysInMonth: days.length, unpaidUnits: units, dayPay, statutory, adjustments,
  });
  if (r.net < 0n) throw new ValidationError('Deductions are more than the pay for this person; reduce the adjustments.');
  return { units, r };
}

/** payroll.prepare — prepare (or, while PREPARED, re-prepare) a locked month. Returns people paid and people skipped. */
export async function preparePayrollRun(db: DbOrTx, actor: Actor, month: string): Promise<{ runId: string; lines: number; missing: string[] }> {
  assertCan(actor, 'payroll.prepare');
  if (!MONTH.test(month)) throw new ValidationError('Choose a month.');
  const [locked] = await db.select().from(attendanceMonthLocks).where(eq(attendanceMonthLocks.month, month));
  if (!locked) throw new ConflictError(`Lock ${month}'s attendance first (Attendance → Lock month).`);
  await settingsOrRefuse(db);
  return db.transaction(async (tx) => {
    let [run] = await tx.select().from(payrollRuns).where(eq(payrollRuns.month, month)).for('update');
    if (run && run.status !== 'PREPARED') throw new ConflictError(`${month}'s payroll is already ${run.status.toLowerCase()}.`);
    const kept = new Map<string, PayrollAdjustment[]>();
    if (run) {
      for (const l of await tx.select().from(payrollLines).where(eq(payrollLines.runId, run.id))) kept.set(l.employeeId, l.adjustments.map((a) => ({ ...a, paise: BigInt(a.paise) })));
      await tx.delete(payrollLines).where(eq(payrollLines.runId, run.id));
      await tx.execute(sql`UPDATE expense_claims SET payroll_run_id = NULL WHERE payroll_run_id = ${run.id}`);
    } else {
      [run] = await tx.insert(payrollRuns).values({ month, preparedBy: actor.staffId }).returning();
    }
    const end = lastDay(month);
    const people = await tx.select().from(employees).where(sql`${employees.joinDate} <= ${end} AND ${employees.status} <> 'EXITED'`);
    const missing: string[] = [];
    let n = 0;
    for (const e of people) {
      const [s] = await tx.select().from(salaryStructures)
        .where(and(eq(salaryStructures.employeeId, e.id), eq(salaryStructures.status, 'APPROVED'), sql`${salaryStructures.effectiveFrom} <= ${end}`))
        .orderBy(sql`${salaryStructures.effectiveFrom} DESC`).limit(1);
      if (!s) { missing.push(`${e.fullName} (${e.code})`); continue; }
      const auto = new Set([INCENTIVE_PAYROLL_LABEL, ADVANCE_PAYROLL_LABEL, CLAIMS_PAYROLL_LABEL]);
      const adj = (kept.get(e.id) ?? []).filter((x) => !auto.has(x.label));
      const inc = await incentiveForMonth(tx, e.id, month);
      if (inc && inc > 0n) adj.push({ kind: 'EARNING', label: INCENTIVE_PAYROLL_LABEL, paise: inc });
      const claims = await claimsForRun(tx, e.id, run!.id, end);
      if (claims > 0n) adj.push({ kind: 'REIMBURSEMENT', label: CLAIMS_PAYROLL_LABEL, paise: claims });
      const rec = await advanceRecoveryFor(tx, e.id, run!.id);
      if (rec > 0n) adj.push({ kind: 'DEDUCTION', label: ADVANCE_PAYROLL_LABEL, paise: rec });
      const { units, r } = await computeFor(tx, month, e, s, adj);
      await tx.insert(payrollLines).values({
        runId: run!.id, employeeId: e.id, structureId: s.id, unpaidUnits: units, adjustments: adj.map((a) => ({ ...a, paise: a.paise.toString() })),
        result: serial(r), grossPaise: r.earnedGross, deductionsPaise: r.totalDeductions, netPaise: r.net,
      });
      n += 1;
    }
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'payroll.prepared', entityType: 'payroll_run', entityId: run!.id, after: { month, lines: n, missing: missing.length }, ip: actor.ip });
    return { runId: run!.id, lines: n, missing };
  });
}

/** payroll.prepare — add an earning or a deduction to one line (while PREPARED), with its label. */
export async function adjustPayrollLine(db: DbOrTx, actor: Actor, input: { lineId: string; kind: 'EARNING' | 'DEDUCTION'; label: string; rupees: string }) {
  assertCan(actor, 'payroll.prepare');
  const v = parseInput(z.object({ lineId: z.string().uuid(), kind: z.enum(['EARNING', 'DEDUCTION']), label: z.string().trim().min(2).max(60), rupees: z.string() }), input);
  const paise = toPaise(v.rupees);
  if (paise <= 0n) throw new ValidationError('Enter an amount.');
  return db.transaction(async (tx) => {
    const [l] = await tx.select().from(payrollLines).where(eq(payrollLines.id, v.lineId)).for('update');
    if (!l) throw new NotFoundError('This line was not found.');
    const [run] = await tx.select().from(payrollRuns).where(eq(payrollRuns.id, l.runId));
    const [e] = await tx.select().from(employees).where(eq(employees.id, l.employeeId));
    const [s] = await tx.select().from(salaryStructures).where(eq(salaryStructures.id, l.structureId));
    const adj = [...l.adjustments.map((a) => ({ ...a, paise: BigInt(a.paise) })), { kind: v.kind, label: v.label, paise }];
    const { units, r } = await computeFor(tx, run!.month, e!, s!, adj);
    await tx.update(payrollLines).set({ unpaidUnits: units, adjustments: adj.map((a) => ({ ...a, paise: a.paise.toString() })), result: serial(r), grossPaise: r.earnedGross, deductionsPaise: r.totalDeductions, netPaise: r.net })
      .where(eq(payrollLines.id, l.id));
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'payroll.line_adjusted', entityType: 'payroll_run', entityId: l.runId, after: { employeeId: l.employeeId, kind: v.kind, label: v.label, paise: paise.toString() }, ip: actor.ip });
  });
}

/** payroll.review — an OH (not the preparer) reviews. */
export async function reviewPayrollRun(db: DbOrTx, actor: Actor, input: { runId: string }) {
  assertCan(actor, 'payroll.review');
  return db.transaction(async (tx) => {
    const [run] = await tx.select().from(payrollRuns).where(eq(payrollRuns.id, input.runId)).for('update');
    if (!run) throw new NotFoundError('This payroll was not found.');
    if (run.status !== 'PREPARED') throw new ConflictError('This payroll is not waiting for review.');
    assertDifferentPeople(run.preparedBy, actor.staffId, 'prepare and review the same payroll');
    await tx.update(payrollRuns).set({ status: 'REVIEWED', reviewedBy: actor.staffId, version: sql`${payrollRuns.version} + 1` }).where(eq(payrollRuns.id, run.id));
    await createActionItem(tx, { kind: 'hr.payrollStep', assigneeRole: 'MD', entityType: 'payroll_run', entityId: run.id, href: `/hr/payroll/${run.month}`, params: { month: run.month, step: 'approve' }, dedupeKey: `hr.payrollStep:${run.id}:approve` });
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'payroll.reviewed', entityType: 'payroll_run', entityId: run.id, after: { month: run.month }, ip: actor.ip });
  });
}

/** payroll.approve — an MD (neither the preparer nor the reviewer) approves; the month posts one journal per branch. */
export async function approvePayrollRun(db: DbOrTx, actor: Actor, input: { runId: string }) {
  assertCan(actor, 'payroll.approve');
  return db.transaction(async (tx) => {
    const [run] = await tx.select().from(payrollRuns).where(eq(payrollRuns.id, input.runId)).for('update');
    if (!run) throw new NotFoundError('This payroll was not found.');
    if (run.status !== 'REVIEWED') throw new ConflictError('This payroll is not waiting for an MD.');
    assertDifferentPeople(run.preparedBy, actor.staffId, 'prepare and approve the same payroll');
    assertDifferentPeople(run.reviewedBy, actor.staffId, 'review and approve the same payroll');
    const lines = (await tx.execute(sql`SELECT l.result, l.adjustments, e.branch_id, b.code FROM payroll_lines l JOIN employees e ON e.id = l.employee_id JOIN branches b ON b.id = e.branch_id WHERE l.run_id = ${run.id}`)).rows as { result: Record<string, string>; adjustments: { kind: string; label: string; paise: string }[]; branch_id: string; code: string }[];
    if (!lines.length) throw new ConflictError('This payroll has no lines.');
    for (const [code, name, type, kind] of [
      ['SALARY_EXPENSE', 'Salaries and wages', 'EXPENSE', 'OTHER'], ['SALARY_EMPLOYER_STATUTORY', 'Employer PF and ESI', 'EXPENSE', 'OTHER'], ['SALARY_ROUNDING', 'Salary rounding', 'EXPENSE', 'OTHER'],
      ['SALARY_PAYABLE', 'Salaries payable', 'LIABILITY', 'OTHER'], ['PF_PAYABLE', 'PF payable', 'LIABILITY', 'OTHER'], ['ESI_PAYABLE', 'ESI payable', 'LIABILITY', 'OTHER'],
      ['PT_PAYABLE', 'Professional tax payable', 'LIABILITY', 'OTHER'], ['PAYROLL_DEDUCTIONS', 'Other salary deductions (TDS, recoveries) to clear', 'LIABILITY', 'OTHER'],
      ['STAFF_ADVANCE', 'Advances to staff', 'ASSET', 'OTHER'], ['STAFF_CLAIMS_EXPENSE', 'Staff expense claims', 'EXPENSE', 'OTHER'],
    ] as const) await ensureAccount(tx, { code, name, type, kind });
    const byBranch = new Map<string, { code: string; t: Record<string, bigint> }>();
    for (const l of lines) {
      const b = byBranch.get(l.branch_id) ?? { code: l.code, t: { gross: 0n, er: 0n, net: 0n, pf: 0n, esi: 0n, pt: 0n, other: 0n, round: 0n, adv: 0n, claims: 0n } };
      const r = l.result;
      const n = (k: string) => BigInt(r[k] as string);
      b.t.gross! += n('earnedGross'); b.t.er! += n('pfEmployer') + n('esiEmployer'); b.t.net! += n('net'); b.t.pf! += n('pfEmployee') + n('pfEmployer');
      b.t.esi! += n('esiEmployee') + n('esiEmployer'); b.t.pt! += n('pt'); b.t.round! += n('roundOff');
      const adv = l.adjustments.filter((a) => a.label === ADVANCE_PAYROLL_LABEL && a.kind === 'DEDUCTION').reduce((s, a) => s + BigInt(a.paise), 0n);
      b.t.adv! += adv; b.t.other! += n('otherDeductions') - adv; b.t.claims! += BigInt((r.reimbursements as string | undefined) ?? '0');
      byBranch.set(l.branch_id, b);
    }
    let lastTxn: string | null = null;
    for (const [branchId, { code, t }] of byBranch) {
      const e: { accountCode: string; side: 'DR' | 'CR'; amountPaise: bigint }[] = [];
      const add = (accountCode: string, side: 'DR' | 'CR', p: bigint) => { if (p > 0n) e.push({ accountCode, side, amountPaise: p }); else if (p < 0n) e.push({ accountCode, side: side === 'DR' ? 'CR' : 'DR', amountPaise: -p }); };
      add('SALARY_EXPENSE', 'DR', t.gross!); add('SALARY_EMPLOYER_STATUTORY', 'DR', t.er!); add('SALARY_ROUNDING', 'DR', t.round!);
      add('SALARY_PAYABLE', 'CR', t.net!); add('PF_PAYABLE', 'CR', t.pf!); add('ESI_PAYABLE', 'CR', t.esi!); add('PT_PAYABLE', 'CR', t.pt!); add('PAYROLL_DEDUCTIONS', 'CR', t.other!);
      add('STAFF_ADVANCE', 'CR', t.adv!); add('STAFF_CLAIMS_EXPENSE', 'DR', t.claims!);
      const { transactionId } = await post(tx, actor, { kind: 'PAYROLL', businessDate: todayIST(), branchId, source: { type: `payroll_run:${code}`, id: run.id }, narration: `Payroll ${run.month}`, entries: e });
      lastTxn = transactionId;
    }
    await tx.update(payrollRuns).set({ status: 'APPROVED', approvedBy: actor.staffId, transactionId: lastTxn, version: sql`${payrollRuns.version} + 1` }).where(eq(payrollRuns.id, run.id));
    await completeActionItemsByDedupeKey(tx, `hr.payrollStep:${run.id}:approve`);
    await createActionItem(tx, { kind: 'hr.payrollStep', assigneeRole: 'ACCOUNTS', entityType: 'payroll_run', entityId: run.id, href: `/hr/payroll/${run.month}`, params: { month: run.month, step: 'pay' }, dedupeKey: `hr.payrollStep:${run.id}:pay` });
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'payroll.approved', entityType: 'payroll_run', entityId: run.id, after: { month: run.month, branches: byBranch.size }, ip: actor.ip });
  });
}

async function bankRows(db: DbOrTx, runId: string) {
  return (await db.execute(sql`SELECT l.net_paise::text AS net, e.full_name, e.code, s.id AS secret_id, s.ciphertext, s.ifsc, s.verified_by, e.id AS employee_id
    FROM payroll_lines l JOIN employees e ON e.id = l.employee_id
    LEFT JOIN employee_secrets s ON s.employee_id = e.id AND s.kind = 'BANK_ACCOUNT' AND s.superseded_at IS NULL
    WHERE l.run_id = ${runId} AND l.net_paise > 0 ORDER BY e.code`)).rows as { net: string; full_name: string; code: string; secret_id: string | null; ciphertext: string | null; ifsc: string | null; verified_by: string | null; employee_id: string }[];
}

/** payroll.pay — Accounts prepares the bank payment from one of MMGC's bank accounts. Every person needs a checked bank account. */
export async function prepareSalaryPayment(db: DbOrTx, actor: Actor, input: { runId: string; fromAccountId: string }) {
  assertCan(actor, 'payroll.pay');
  const v = parseInput(z.object({ runId: z.string().uuid(), fromAccountId: z.string().uuid() }), input);
  return db.transaction(async (tx) => {
    const [run] = await tx.select().from(payrollRuns).where(eq(payrollRuns.id, v.runId)).for('update');
    if (!run || run.status !== 'APPROVED') throw new ConflictError('Only an approved payroll can be paid.');
    if (run.paymentPreparedBy) throw new ConflictError('The payment is already prepared; a second person checks it.');
    const [acc] = (await tx.execute(sql`SELECT id FROM ledger_accounts WHERE id = ${v.fromAccountId} AND kind = 'BANK' AND active`)).rows as { id: string }[];
    if (!acc) throw new ValidationError('Choose one of MMGC\'s bank accounts.');
    const bad = (await bankRows(tx, run.id)).filter((r) => !r.secret_id || !r.verified_by).map((r) => `${r.full_name} (${r.code})`);
    if (bad.length) throw new ValidationError(`No checked bank account for: ${bad.join(', ')}. HR adds it and a second person checks it.`);
    await tx.update(payrollRuns).set({ paymentAccountId: acc.id, paymentPreparedBy: actor.staffId, version: sql`${payrollRuns.version} + 1` }).where(eq(payrollRuns.id, run.id));
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'payroll.payment_prepared', entityType: 'payroll_run', entityId: run.id, after: { fromAccountId: acc.id }, ip: actor.ip });
  });
}

/** payroll.pay — the bank list for net banking (full account numbers; the download is recorded). */
export async function salaryBankList(db: DbOrTx, actor: Actor, runId: string) {
  assertCan(actor, 'payroll.pay');
  const [run] = await db.select().from(payrollRuns).where(eq(payrollRuns.id, runId));
  if (!run || (run.status !== 'APPROVED' && run.status !== 'PAID')) throw new ConflictError('Only an approved payroll has a bank list.');
  const rows = (await bankRows(db, run.id)).map((r) => ({
    code: r.code, name: r.full_name, account: r.ciphertext ? decryptSecret(r.ciphertext, employeeVaultAad(r.employee_id, 'BANK_ACCOUNT')) : '', ifsc: r.ifsc ?? '', amountPaise: BigInt(r.net), checked: !!r.verified_by,
  }));
  await recordAudit(db, { actorStaffId: actor.staffId, action: 'payroll.bank_list_downloaded', entityType: 'payroll_run', entityId: run.id, after: { month: run.month, rows: rows.length }, ip: actor.ip });
  return { month: run.month, rows };
}

/** payroll.pay — a second Accounts person checks the payment with the bank's reference; salaries paid are posted. */
export async function checkSalaryPayment(db: DbOrTx, actor: Actor, input: { runId: string; reference: string }) {
  assertCan(actor, 'payroll.pay');
  const v = parseInput(z.object({ runId: z.string().uuid(), reference: z.string().trim().min(4).max(60) }), input);
  return db.transaction(async (tx) => {
    const [run] = await tx.select().from(payrollRuns).where(eq(payrollRuns.id, v.runId)).for('update');
    if (!run || run.status !== 'APPROVED' || !run.paymentPreparedBy || !run.paymentAccountId) throw new ConflictError('This payment is not waiting for a check.');
    assertDifferentPeople(run.paymentPreparedBy, actor.staffId, 'prepare and check the same salary payment');
    const [{ total }] = (await tx.execute(sql`SELECT coalesce(sum(net_paise), 0)::text AS total FROM payroll_lines WHERE run_id = ${run.id}`)).rows as [{ total: string }];
    const [acc] = (await tx.execute(sql`SELECT code FROM ledger_accounts WHERE id = ${run.paymentAccountId}`)).rows as { code: string }[];
    const { transactionId } = await post(tx, actor, {
      kind: 'SALARY_PAYMENT', businessDate: todayIST(), branchId: actor.branchId, source: { type: 'payroll_run', id: run.id }, narration: `Salaries ${run.month} · ${v.reference}`,
      entries: [{ accountCode: 'SALARY_PAYABLE', side: 'DR', amountPaise: BigInt(total) }, { accountCode: acc!.code, side: 'CR', amountPaise: BigInt(total) }],
    });
    await tx.update(payrollRuns).set({ status: 'PAID', paymentCheckedBy: actor.staffId, paymentRef: v.reference, paymentTransactionId: transactionId, version: sql`${payrollRuns.version} + 1` }).where(eq(payrollRuns.id, run.id));
    await completeActionItemsByDedupeKey(tx, `hr.payrollStep:${run.id}:pay`);
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'payroll.paid', entityType: 'payroll_run', entityId: run.id, after: { reference: v.reference, totalPaise: total }, ip: actor.ip });
  });
}

/** payroll.view — every run, newest first. */
export async function listPayrollRuns(db: DbOrTx, actor: Actor) {
  assertCan(actor, 'payroll.view');
  return (await db.execute(sql`SELECT r.id, r.month, r.status, count(l.id)::int AS lines, coalesce(sum(l.net_paise), 0)::text AS net
    FROM payroll_runs r LEFT JOIN payroll_lines l ON l.run_id = r.id GROUP BY r.id ORDER BY r.month DESC`)).rows as { id: string; month: string; status: string; lines: number; net: string }[];
}

/** payroll.view — one month: the run and each person's line. */
export async function payrollRunDetail(db: DbOrTx, actor: Actor, month: string) {
  assertCan(actor, 'payroll.view');
  const [run] = await db.select().from(payrollRuns).where(eq(payrollRuns.month, month));
  if (!run) return null;
  const lines = (await db.execute(sql`SELECT l.id, l.unpaid_units, l.adjustments, l.result, l.gross_paise::text AS gross, l.deductions_paise::text AS deductions, l.net_paise::text AS net,
      e.code, e.full_name, b.name AS branch FROM payroll_lines l JOIN employees e ON e.id = l.employee_id JOIN branches b ON b.id = e.branch_id WHERE l.run_id = ${run.id} ORDER BY e.code`)).rows as {
    id: string; unpaid_units: number; adjustments: { kind: string; label: string; paise: string }[]; result: Record<string, unknown>; gross: string; deductions: string; net: string; code: string; full_name: string; branch: string;
  }[];
  return { run, lines };
}

/** payroll.approve — salaries waiting for an MD. */
export async function salariesToApprove(db: DbOrTx, actor: Actor) {
  assertCan(actor, 'payroll.view');
  return (await db.execute(sql`SELECT s.id, s.effective_from::text, s.components, s.note, s.proposed_by, e.code, e.full_name FROM salary_structures s JOIN employees e ON e.id = s.employee_id
    WHERE s.status = 'PROPOSED' ORDER BY s.created_at`)).rows as { id: string; effective_from: string; components: Record<string, string>; note: string; proposed_by: string; code: string; full_name: string }[];
}

/** The signed-in person's payslips (approved or paid months). */
export async function myPayslips(db: DbOrTx, actor: Actor) {
  const [e] = await db.select().from(employees).where(eq(employees.staffId, actor.staffId));
  if (!e) return null;
  const rows = (await db.execute(sql`SELECT r.month, r.status, l.result, l.adjustments FROM payroll_lines l JOIN payroll_runs r ON r.id = l.run_id
    WHERE l.employee_id = ${e.id} AND r.status IN ('APPROVED', 'PAID') ORDER BY r.month DESC`)).rows as { month: string; status: string; result: Record<string, unknown>; adjustments: { kind: string; label: string; paise: string }[] }[];
  return { employee: e, rows };
}

