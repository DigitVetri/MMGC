// Stage 9 · B — attendance (PDF §14; decision 28 Nov: location + selfie).
//   punch      → the person's own phone: a camera selfie (stored first through /hr/files) and the location. Within
//                attendance.rules.radiusM of the branch counts; poor accuracy is flagged; outside needs a reason and the
//                reporting head (or the OH) approves or rejects it; field roles punch from anywhere. Offline punches keep
//                the phone's time and are flagged when they arrive more than lateSyncHours later; the same punch sent twice
//                is stored once. Nothing enters a locked month (DB).
//   days       → deriveDay per date from the punches (rejected outside punches left out), hr.workingTime, hr.lateRules
//                (unset → nobody marked late) and the holidays list.
//   lock       → HR locks a finished month; later fixes go to the next month.
import { z } from 'zod';
import { and, attendanceEvents, attendanceMonthLocks, branches, employees, eq, sql, type DbOrTx } from '@mmgc/db';
import { addDays, deriveDay, distanceM, todayIST, type AttendanceFlag, type DerivedDay } from '@mmgc/domain';
import {
  ConflictError, ForbiddenError, NotFoundError, ValidationError, assertCan, completeActionItemsByDedupeKey, createActionItem, getSetting,
  parseInput, recordAudit, type Actor,
} from '@mmgc/platform';
import { approvedLeaveDays } from './leave';

const IST_MS = 330 * 60_000;
const istDate = (d: Date) => new Date(d.getTime() + IST_MS).toISOString().slice(0, 10);
const istMinutes = (d: Date) => { const x = new Date(d.getTime() + IST_MS); return x.getUTCHours() * 60 + x.getUTCMinutes(); };
const weekday = (iso: string) => new Date(`${iso}T00:00:00Z`).getUTCDay();

/** attendance.branchLocation — the office's location, for the attendance area. */
export async function setBranchLocation(db: DbOrTx, actor: Actor, input: { branchId: string; latitude: number; longitude: number }) {
  assertCan(actor, 'attendance.branchLocation');
  const v = parseInput(z.object({ branchId: z.string().uuid(), latitude: z.number().min(6).max(37), longitude: z.number().min(68).max(98) }), input);
  return db.transaction(async (tx) => {
    const [b] = await tx.update(branches).set({ latitude: v.latitude, longitude: v.longitude }).where(eq(branches.id, v.branchId)).returning({ id: branches.id });
    if (!b) throw new NotFoundError('This branch was not found.');
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'branch.location_set', entityType: 'branch', entityId: b.id, after: { latitude: v.latitude, longitude: v.longitude }, ip: actor.ip });
  });
}

export interface PunchInput {
  kind: 'IN' | 'OUT'; deviceAt: string; latitude: number; longitude: number; accuracyM: number; photoKey: string; clientEventId: string; outsideReason?: string | null;
}

/** attendance.self — the signed-in person's punch. Returns the stored punch (the first one when sent again). */
export async function punch(db: DbOrTx, actor: Actor, input: PunchInput, now = new Date()): Promise<{ eventId: string; flags: AttendanceFlag[]; distanceM: number | null }> {
  assertCan(actor, 'attendance.self');
  const v = parseInput(z.object({
    kind: z.enum(['IN', 'OUT']), deviceAt: z.string().datetime({ offset: true }), latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180),
    accuracyM: z.number().min(0).max(100_000), photoKey: z.string().regex(/^selfies\/[0-9a-f-]{36}\.(jpg|png|webp)$/, 'Take a selfie first.'),
    clientEventId: z.string().min(8).max(80), outsideReason: z.string().trim().max(300).nullish(),
  }), input);
  const at = new Date(v.deviceAt);
  if (at.getTime() > now.getTime() + 5 * 60_000) throw new ValidationError('The phone\'s clock is ahead; set the right time and try again.');
  const [e] = await db.select().from(employees).where(eq(employees.staffId, actor.staffId));
  if (!e) throw new NotFoundError('Your login is not linked to an employee record yet; ask HR.');
  if (e.status === 'EXITED') throw new ForbiddenError('You are no longer employed here.');
  const [same] = await db.select().from(attendanceEvents).where(and(eq(attendanceEvents.employeeId, e.id), eq(attendanceEvents.clientEventId, v.clientEventId)));
  if (same) return { eventId: same.id, flags: same.flags as AttendanceFlag[], distanceM: same.distanceM };
  const month = istDate(at).slice(0, 7);
  const [locked] = await db.select().from(attendanceMonthLocks).where(eq(attendanceMonthLocks.month, month));
  if (locked) throw new ConflictError(`${month} is locked; ask HR to correct it in the next month.`);
  const rules = (await getSetting(db, 'attendance.rules'))!;
  const flags: AttendanceFlag[] = [];
  let dist: number | null = null;
  const field = actor.roles.some((r) => rules.fieldRoles.includes(r));
  if (!field) {
    const [b] = await db.select({ lat: branches.latitude, lng: branches.longitude }).from(branches).where(eq(branches.id, e.branchId));
    if (b?.lat == null || b.lng == null) flags.push('NO_BRANCH_LOCATION');
    else {
      dist = distanceM(v.latitude, v.longitude, b.lat, b.lng);
      if (dist > rules.radiusM) {
        if ((v.outsideReason ?? '').length < 3) throw new ValidationError(`You are ${dist} m from the branch. Say why you are punching from outside; your head decides.`);
        flags.push('OUTSIDE_AREA');
      }
    }
    if (v.accuracyM > rules.maxAccuracyM) flags.push('POOR_ACCURACY');
  }
  if (now.getTime() - at.getTime() > rules.lateSyncHours * 3_600_000) flags.push('LATE_SYNC');
  return db.transaction(async (tx) => {
    const [row] = await tx.insert(attendanceEvents).values({
      employeeId: e.id, kind: v.kind, at, receivedAt: now, latitude: v.latitude, longitude: v.longitude, accuracyM: Math.round(v.accuracyM), distanceM: dist,
      photoKey: v.photoKey, flags, outsideReason: flags.includes('OUTSIDE_AREA') ? v.outsideReason! : null, clientEventId: v.clientEventId, createdBy: actor.staffId,
    }).onConflictDoNothing().returning({ id: attendanceEvents.id });
    if (!row) {
      const [first] = await tx.select().from(attendanceEvents).where(and(eq(attendanceEvents.employeeId, e.id), eq(attendanceEvents.clientEventId, v.clientEventId)));
      return { eventId: first!.id, flags: first!.flags as AttendanceFlag[], distanceM: first!.distanceM };
    }
    if (flags.includes('OUTSIDE_AREA')) {
      const [head] = e.reportingHeadId ? await tx.select({ staffId: employees.staffId }).from(employees).where(eq(employees.id, e.reportingHeadId)) : [];
      await createActionItem(tx, {
        kind: 'hr.outsidePunch', ...(head?.staffId ? { assigneeStaffId: head.staffId } : { assigneeRole: 'OH' as const }), branchId: e.branchId, entityType: 'attendance_event', entityId: row.id,
        href: '/hr/attendance', params: { name: e.fullName, distance: String(dist) }, dedupeKey: `hr.outsidePunch:${row.id}`,
      });
    }
    return { eventId: row.id, flags, distanceM: dist };
  });
}

/** The reporting head (or an OH) approves or rejects an outside-area punch; never their own. */
export async function decideOutsidePunch(db: DbOrTx, actor: Actor, input: { eventId: string; approve: boolean }) {
  const v = parseInput(z.object({ eventId: z.string().uuid(), approve: z.boolean() }), input);
  return db.transaction(async (tx) => {
    const [x] = await tx.select().from(attendanceEvents).where(eq(attendanceEvents.id, v.eventId)).for('update');
    if (!x || !x.flags.includes('OUTSIDE_AREA')) throw new NotFoundError('This punch was not found.');
    if (x.decision) throw new ConflictError('This punch is already decided.');
    const [e] = await tx.select().from(employees).where(eq(employees.id, x.employeeId));
    const [head] = e!.reportingHeadId ? await tx.select({ staffId: employees.staffId }).from(employees).where(eq(employees.id, e!.reportingHeadId)) : [];
    if (x.createdBy === actor.staffId) throw new ForbiddenError('You cannot decide your own punch.');
    if (head?.staffId !== actor.staffId && !actor.roles.includes('OH')) throw new ForbiddenError('The reporting head or an OH decides this punch.');
    await tx.update(attendanceEvents).set({ decision: v.approve ? 'APPROVED' : 'REJECTED', decidedBy: actor.staffId, decidedAt: new Date() }).where(eq(attendanceEvents.id, x.id));
    await completeActionItemsByDedupeKey(tx, `hr.outsidePunch:${x.id}`);
    await recordAudit(tx, { actorStaffId: actor.staffId, action: v.approve ? 'attendance.outside_approved' : 'attendance.outside_rejected', entityType: 'attendance_event', entityId: x.id, after: { employeeId: x.employeeId }, ip: actor.ip });
  });
}

export interface AttendanceDay extends DerivedDay { date: string; flags: AttendanceFlag[]; pendingOutside: number }

async function daysFor(db: DbOrTx, employeeIds: readonly string[], from: string, to: string): Promise<Map<string, AttendanceDay[]>> {
  const wt = await getSetting(db, 'hr.workingTime');
  if (!wt) throw new ValidationError('An MD must set the working hours and weekly off days, in Settings.');
  const late = await getSetting(db, 'hr.lateRules');
  const hol = new Set(((await db.execute(sql`SELECT date::text AS d FROM holidays WHERE date BETWEEN ${from} AND ${to}`)).rows as { d: string }[]).map((r) => r.d));
  const evs = employeeIds.length ? (await db.execute(sql`SELECT employee_id, kind, at, flags, decision FROM attendance_events
    WHERE employee_id IN (${sql.join(employeeIds.map((i) => sql`${i}`), sql`, `)})
      AND at >= (${from}::date)::timestamp AT TIME ZONE 'Asia/Kolkata' AND at < (${to}::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata' ORDER BY at`)).rows as {
    employee_id: string; kind: 'IN' | 'OUT'; at: string | Date; flags: AttendanceFlag[]; decision: string | null;
  }[] : [];
  const leave = await approvedLeaveDays(db, employeeIds, from, to);
  const out = new Map<string, AttendanceDay[]>();
  for (const id of employeeIds) {
    const days: AttendanceDay[] = [];
    for (let d = from; d <= to; d = addDays(d, 1)) {
      const mine = evs.filter((x) => x.employee_id === id && istDate(new Date(x.at)) === d);
      const counted = mine.filter((x) => x.decision !== 'REJECTED');
      const day = deriveDay({ weekday: weekday(d), punches: counted.map((x) => ({ kind: x.kind, minutes: istMinutes(new Date(x.at)) })), workingTime: wt, lateRules: late, holiday: hol.has(d), leave: leave.get(id)?.get(d) ?? null });
      days.push({ ...day, date: d, flags: [...new Set(mine.flatMap((x) => x.flags))], pendingOutside: mine.filter((x) => x.flags.includes('OUTSIDE_AREA') && !x.decision).length });
    }
    out.set(id, days);
  }
  return out;
}

/** The signed-in person's month (YYYY-MM), up to today; null when no record is linked. */
export async function myAttendanceMonth(db: DbOrTx, actor: Actor, month: string) {
  assertCan(actor, 'attendance.self');
  if (!/^\d{4}-\d{2}$/.test(month)) throw new ValidationError('Choose a month.');
  const [e] = await db.select().from(employees).where(eq(employees.staffId, actor.staffId));
  if (!e) return null;
  const end = lastDay(month) < todayIST() ? lastDay(month) : todayIST();
  if (end < `${month}-01`) return { employee: e, days: [] };
  return { employee: e, days: (await daysFor(db, [e.id], `${month}-01`, end)).get(e.id)! };
}
const lastDay = (month: string) => addDays(`${addDays(`${month}-01`, 32).slice(0, 7)}-01`, -1);

/** attendance.team.view — every current employee's day, with flags and pending outside punches. */
export async function teamDay(db: DbOrTx, actor: Actor, date: string) {
  assertCan(actor, 'attendance.team.view');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new ValidationError('Choose a date.');
  const list = (await db.execute(sql`SELECT e.id, e.code, e.full_name, b.name AS branch FROM employees e JOIN branches b ON b.id = e.branch_id
    WHERE e.status <> 'EXITED' AND e.join_date <= ${date} ORDER BY b.name, e.full_name`)).rows as { id: string; code: string; full_name: string; branch: string }[];
  const days = await daysFor(db, list.map((x) => x.id), date, date);
  const outside = (await db.execute(sql`SELECT x.id, x.employee_id, x.kind, x.at, x.distance_m, x.outside_reason, x.created_by FROM attendance_events x
    WHERE 'OUTSIDE_AREA' = ANY(x.flags) AND x.decision IS NULL ORDER BY x.at`)).rows as { id: string; employee_id: string; kind: string; at: string; distance_m: number; outside_reason: string; created_by: string }[];
  return { rows: list.map((x) => ({ ...x, day: days.get(x.id)![0]! })), outside };
}

/** attendance.lock — HR locks a finished month (before the current one). */
export async function lockAttendanceMonth(db: DbOrTx, actor: Actor, month: string) {
  assertCan(actor, 'attendance.lock');
  if (!/^\d{4}-\d{2}$/.test(month) || month >= todayIST().slice(0, 7)) throw new ValidationError('Only a finished month can be locked.');
  return db.transaction(async (tx) => {
    const [r] = await tx.insert(attendanceMonthLocks).values({ month, lockedBy: actor.staffId }).onConflictDoNothing().returning();
    if (!r) throw new ConflictError(`${month} is already locked.`);
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'attendance.month_locked', entityType: 'attendance_month', entityId: month, after: { month }, ip: actor.ip });
  });
}

/** For payroll (track D): each day of the month for one employee. Needs hr.workingTime. */
export async function attendanceForMonth(db: DbOrTx, employeeId: string, month: string): Promise<AttendanceDay[]> {
  return (await daysFor(db, [employeeId], `${month}-01`, lastDay(month))).get(employeeId)!;
}

/** attendance.team.view — a punch's selfie (MD, OH, HR), or the person's own. */
export async function locateAttendanceSelfie(db: DbOrTx, actor: Actor, eventId: string): Promise<{ s3Key: string; mime: string; fileName: string }> {
  assertCan(actor, 'attendance.self');
  if (!/^[0-9a-f-]{36}$/.test(eventId)) throw new NotFoundError('This punch was not found.');
  const [x] = await db.select({ key: attendanceEvents.photoKey, by: attendanceEvents.createdBy }).from(attendanceEvents).where(eq(attendanceEvents.id, eventId));
  if (!x) throw new NotFoundError('This punch was not found.');
  if (x.by !== actor.staffId) assertCan(actor, 'attendance.team.view');
  const ext = x.key.split('.').pop()!;
  return { s3Key: x.key, mime: ({ jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' } as Record<string, string>)[ext]!, fileName: `selfie.${ext}` };
}
