// Stage 9 · C — leave.
//   balance  → Σ leave_ledger (half-day units) per type; append-only.
//   credit   → HR credits a year (Jan–Dec) once per person and type: hr.leaveTypes.yearlyDays, pro-rata for joiners.
//   opening  → HR enters a balance at go-live once per person and type.
//   request  → the person, from the phone: working days only (weekly offs and holidays not counted), half days, no overlap
//              (DB), the type's most days per request; decided by the reporting head, else an OH; an OH's own leave by an
//              MD; never by the person. Approval uses the balance (never below zero unless the type allows); cancelling
//              before the leave starts returns it.
import { z } from 'zod';
import { and, employees, eq, leaveLedger, leaveRequests, sql, staff, type DbOrTx } from '@mmgc/db';
import { leaveUnits, todayIST, yearCreditUnits, type LeaveType } from '@mmgc/domain';
import {
  ConflictError, ForbiddenError, NotFoundError, ValidationError, assertCan, completeActionItemsByDedupeKey, createActionItem, getSetting, parseInput, recordAudit,
  type Actor, type Role,
} from '@mmgc/platform';

async function types(db: DbOrTx): Promise<LeaveType[]> {
  const v = await getSetting(db, 'hr.leaveTypes');
  if (!v) throw new ValidationError('An MD must set the leave types (yearly days for each), in Settings.');
  return v.types;
}
async function typeOf(db: DbOrTx, code: string): Promise<LeaveType> {
  const t = (await types(db)).find((x) => x.code === code);
  if (!t) throw new ValidationError(`${code} is not a leave type in Settings.`);
  return t;
}

/** Balances (half-day units) by type for one employee. */
export async function leaveBalances(db: DbOrTx, employeeId: string): Promise<Record<string, number>> {
  const rows = (await db.execute(sql`SELECT type_code, sum(units)::int AS u FROM leave_ledger WHERE employee_id = ${employeeId} GROUP BY type_code`)).rows as { type_code: string; u: number }[];
  return Object.fromEntries(rows.map((r) => [r.type_code, r.u]));
}

/** leave.manage — credit every current employee their year (once per person, type and year). */
export async function creditLeaveYear(db: DbOrTx, actor: Actor, year: number): Promise<{ rows: number }> {
  assertCan(actor, 'leave.manage');
  if (!Number.isInteger(year) || year < 2020 || year > Number(todayIST().slice(0, 4)) + 1) throw new ValidationError('Choose a year.');
  const ts = await types(db);
  return db.transaction(async (tx) => {
    const people = await tx.select({ id: employees.id, joinDate: employees.joinDate }).from(employees).where(sql`${employees.status} <> 'EXITED'`);
    let rows = 0;
    for (const p of people) for (const t of ts) {
      const units = yearCreditUnits(t.yearlyDays, year, p.joinDate);
      if (units <= 0) continue;
      const r = await tx.insert(leaveLedger).values({ employeeId: p.id, typeCode: t.code, kind: 'CREDIT', units, ref: `year:${year}`, createdBy: actor.staffId }).onConflictDoNothing().returning({ id: leaveLedger.id });
      rows += r.length;
    }
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'leave.year_credited', entityType: 'leave_year', entityId: String(year), after: { rows }, ip: actor.ip });
    return { rows };
  });
}

/** leave.manage — a balance at go-live (HR's figure), once per person and type. */
export async function recordOpeningLeave(db: DbOrTx, actor: Actor, input: { employeeId: string; typeCode: string; days: number; note: string }) {
  assertCan(actor, 'leave.manage');
  const v = parseInput(z.object({ employeeId: z.string().uuid(), typeCode: z.string(), days: z.number().refine((n) => Number.isInteger(n * 2) && n !== 0, 'Use whole or half days.'), note: z.string().trim().min(3).max(300) }), input);
  await typeOf(db, v.typeCode);
  return db.transaction(async (tx) => {
    const r = await tx.insert(leaveLedger).values({ employeeId: v.employeeId, typeCode: v.typeCode, kind: 'OPENING', units: Math.round(v.days * 2), ref: 'opening', note: v.note, createdBy: actor.staffId }).onConflictDoNothing().returning();
    if (!r.length) throw new ConflictError('This opening balance is already recorded.');
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'leave.opening_recorded', entityType: 'employee', entityId: v.employeeId, after: { typeCode: v.typeCode, days: v.days }, ip: actor.ip });
  });
}

async function myEmployee(db: DbOrTx, actor: Actor) {
  const [e] = await db.select().from(employees).where(eq(employees.staffId, actor.staffId));
  if (!e) throw new NotFoundError('Your login is not linked to an employee record yet; ask HR.');
  return e;
}

/** attendance.self — ask for leave. */
export async function applyLeave(db: DbOrTx, actor: Actor, input: { typeCode: string; fromDate: string; toDate: string; halfDay?: boolean; reason: string }) {
  assertCan(actor, 'attendance.self');
  const v = parseInput(z.object({
    typeCode: z.string(), fromDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), toDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), halfDay: z.boolean().optional(), reason: z.string().trim().min(3).max(300),
  }), input);
  if (v.toDate < v.fromDate) throw new ValidationError('The leave must end on or after its first day.');
  const t = await typeOf(db, v.typeCode);
  const wt = await getSetting(db, 'hr.workingTime');
  if (!wt) throw new ValidationError('An MD must set the working hours and weekly off days, in Settings.');
  const hol = new Set(((await db.execute(sql`SELECT date::text AS d FROM holidays WHERE date BETWEEN ${v.fromDate} AND ${v.toDate}`)).rows as { d: string }[]).map((r) => r.d));
  const units = leaveUnits({ from: v.fromDate, to: v.toDate, halfDay: !!v.halfDay, weeklyOff: wt.weeklyOff, holidays: hol });
  if (units === 0) throw new ValidationError('These days are all weekly offs or holidays.');
  if (t.maxDaysPerRequest !== null && units > t.maxDaysPerRequest * 2) throw new ValidationError(`${t.name} is at most ${t.maxDaysPerRequest} days at a time.`);
  const e = await myEmployee(db, actor);
  if (e.status !== 'ACTIVE') throw new ConflictError('Leave cannot be taken while serving notice or after leaving.');
  return db.transaction(async (tx) => {
    await tx.select({ id: employees.id }).from(employees).where(eq(employees.id, e.id)).for('update');
    const bal = (await leaveBalances(tx, e.id))[t.code] ?? 0;
    if (!t.allowNegative && bal < units) throw new ValidationError(`Not enough ${t.name}: ${bal / 2} days left, ${units / 2} asked.`);
    // Who decides: an OH's own leave → an MD; else the reporting head's login; else an OH.
    let approverStaffId: string | null = null; let approverRole: Role | null = null;
    if (actor.roles.includes('OH') || actor.roles.includes('MD')) approverRole = 'MD';
    else {
      const [h] = e.reportingHeadId ? await tx.select({ staffId: employees.staffId, status: employees.status }).from(employees).where(eq(employees.id, e.reportingHeadId)) : [];
      const [hs] = h?.staffId && h.status !== 'EXITED' ? await tx.select({ active: staff.active }).from(staff).where(eq(staff.id, h.staffId)) : [];
      if (hs?.active) approverStaffId = h!.staffId; else approverRole = 'OH';
    }
    const [r] = await tx.insert(leaveRequests).values({
      employeeId: e.id, typeCode: t.code, fromDate: v.fromDate, toDate: v.toDate, halfDay: !!v.halfDay && v.fromDate === v.toDate, units, reason: v.reason,
      approverStaffId, approverRole, createdBy: actor.staffId,
    }).returning({ id: leaveRequests.id });
    await createActionItem(tx, {
      kind: 'hr.leaveToDecide', ...(approverStaffId ? { assigneeStaffId: approverStaffId } : { assigneeRole: approverRole! }), branchId: e.branchId,
      entityType: 'leave_request', entityId: r!.id, href: '/hr/leave', params: { name: e.fullName, days: String(units / 2), type: t.name, from: v.fromDate },
      dedupeKey: `hr.leaveToDecide:${r!.id}`,
    });
    return { requestId: r!.id, units };
  });
}

/** The head (or the role named on the request) approves or rejects; never their own. Approval uses the balance. */
export async function decideLeave(db: DbOrTx, actor: Actor, input: { requestId: string; approve: boolean; note?: string | null }) {
  const v = parseInput(z.object({ requestId: z.string().uuid(), approve: z.boolean(), note: z.string().trim().max(300).nullish() }), input);
  if (!v.approve && (v.note ?? '').length < 3) throw new ValidationError('Say why the leave is rejected.');
  return db.transaction(async (tx) => {
    const [r] = await tx.select().from(leaveRequests).where(eq(leaveRequests.id, v.requestId)).for('update');
    if (!r) throw new NotFoundError('This leave request was not found.');
    if (r.status !== 'PENDING') throw new ConflictError('This leave request is already decided.');
    if (r.createdBy === actor.staffId) throw new ForbiddenError('You cannot decide your own leave.');
    const allowed = r.approverStaffId ? r.approverStaffId === actor.staffId || actor.roles.includes('OH') : actor.roles.includes(r.approverRole as Role);
    if (!allowed) throw new ForbiddenError(r.approverRole === 'MD' ? 'An MD decides this leave.' : 'The reporting head (or an OH) decides this leave.');
    await tx.select({ id: employees.id }).from(employees).where(eq(employees.id, r.employeeId)).for('update');
    if (v.approve) {
      const t = await typeOf(tx, r.typeCode);
      const bal = (await leaveBalances(tx, r.employeeId))[r.typeCode] ?? 0;
      if (!t.allowNegative && bal < r.units) throw new ConflictError(`Not enough ${t.name} left (${bal / 2} days).`);
      await tx.insert(leaveLedger).values({ employeeId: r.employeeId, typeCode: r.typeCode, kind: 'USE', units: -r.units, ref: r.id, createdBy: actor.staffId });
    }
    await tx.update(leaveRequests).set({ status: v.approve ? 'APPROVED' : 'REJECTED', decidedBy: actor.staffId, decidedAt: new Date(), decisionNote: v.note || null }).where(eq(leaveRequests.id, r.id));
    await completeActionItemsByDedupeKey(tx, `hr.leaveToDecide:${r.id}`);
    await recordAudit(tx, { actorStaffId: actor.staffId, action: v.approve ? 'leave.approved' : 'leave.rejected', entityType: 'leave_request', entityId: r.id, after: { units: r.units, typeCode: r.typeCode }, ip: actor.ip });
  });
}

/** The person cancels their own request before it starts; an approved one returns the days. */
export async function cancelLeave(db: DbOrTx, actor: Actor, input: { requestId: string }) {
  const { requestId } = parseInput(z.object({ requestId: z.string().uuid() }), input);
  return db.transaction(async (tx) => {
    const [r] = await tx.select().from(leaveRequests).where(eq(leaveRequests.id, requestId)).for('update');
    if (!r || r.createdBy !== actor.staffId) throw new NotFoundError('This leave request was not found.');
    if (r.status !== 'PENDING' && r.status !== 'APPROVED') throw new ConflictError('This leave request is already closed.');
    if (r.fromDate <= todayIST()) throw new ConflictError('This leave has started; ask HR to correct it.');
    if (r.status === 'APPROVED') await tx.insert(leaveLedger).values({ employeeId: r.employeeId, typeCode: r.typeCode, kind: 'RETURN', units: r.units, ref: r.id, createdBy: actor.staffId });
    await tx.update(leaveRequests).set({ status: 'CANCELLED', decidedBy: actor.staffId, decidedAt: new Date() }).where(eq(leaveRequests.id, r.id));
    await completeActionItemsByDedupeKey(tx, `hr.leaveToDecide:${r.id}`);
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'leave.cancelled', entityType: 'leave_request', entityId: r.id, after: { wasApproved: r.status === 'APPROVED' }, ip: actor.ip });
  });
}

/** The signed-in person's balances and requests; null when no record is linked. */
export async function myLeave(db: DbOrTx, actor: Actor) {
  const [e] = await db.select().from(employees).where(eq(employees.staffId, actor.staffId));
  if (!e) return null;
  const requests = await db.select().from(leaveRequests).where(eq(leaveRequests.employeeId, e.id)).orderBy(sql`${leaveRequests.fromDate} DESC`).limit(50);
  return { employee: e, balances: await leaveBalances(db, e.id), requests, types: (await getSetting(db, 'hr.leaveTypes'))?.types ?? [] };
}

/** Requests waiting for this person (as the head, or by role). */
export async function leaveToDecide(db: DbOrTx, actor: Actor) {
  return (await db.execute(sql`SELECT r.id, r.type_code, r.from_date::text, r.to_date::text, r.units, r.reason, r.created_by, e.code, e.full_name, e.id AS employee_id
    FROM leave_requests r JOIN employees e ON e.id = r.employee_id
    WHERE r.status = 'PENDING' AND r.created_by <> ${actor.staffId}
      AND (r.approver_staff_id = ${actor.staffId} OR r.approver_role = ANY(${`{${actor.roles.join(',')}}`}::text[]) OR (r.approver_staff_id IS NOT NULL AND ${actor.roles.includes('OH')}))
    ORDER BY r.from_date`)).rows as { id: string; type_code: string; from_date: string; to_date: string; units: number; reason: string; created_by: string; code: string; full_name: string; employee_id: string }[];
}

/** leave.manage — every current employee's balances. */
export async function teamLeaveBalances(db: DbOrTx, actor: Actor) {
  assertCan(actor, 'leave.manage');
  const rows = (await db.execute(sql`SELECT e.id, e.code, e.full_name, l.type_code, coalesce(sum(l.units), 0)::int AS u FROM employees e
    LEFT JOIN leave_ledger l ON l.employee_id = e.id WHERE e.status <> 'EXITED' GROUP BY e.id, l.type_code ORDER BY e.code`)).rows as { id: string; code: string; full_name: string; type_code: string | null; u: number }[];
  const by = new Map<string, { id: string; code: string; name: string; balances: Record<string, number> }>();
  for (const r of rows) {
    const x = by.get(r.id) ?? { id: r.id, code: r.code, name: r.full_name, balances: {} };
    if (r.type_code) x.balances[r.type_code] = r.u;
    by.set(r.id, x);
  }
  return [...by.values()];
}

/** Approved leave days (date → half or full) for attendance and payroll. */
export async function approvedLeaveDays(db: DbOrTx, employeeIds: readonly string[], from: string, to: string): Promise<Map<string, Map<string, 'FULL' | 'HALF'>>> {
  const out = new Map<string, Map<string, 'FULL' | 'HALF'>>();
  if (!employeeIds.length) return out;
  const rows = await db.select().from(leaveRequests).where(and(
    eq(leaveRequests.status, 'APPROVED'), sql`${leaveRequests.employeeId} IN (${sql.join(employeeIds.map((i) => sql`${i}`), sql`, `)})`,
    sql`${leaveRequests.fromDate} <= ${to} AND ${leaveRequests.toDate} >= ${from}`,
  ));
  for (const r of rows) {
    const m = out.get(r.employeeId) ?? new Map<string, 'FULL' | 'HALF'>();
    for (let d = r.fromDate; d <= r.toDate; d = new Date(Date.parse(`${d}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10)) m.set(d, r.halfDay ? 'HALF' : 'FULL');
    out.set(r.employeeId, m);
  }
  return out;
}
