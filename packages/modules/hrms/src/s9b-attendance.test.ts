// Stage 9 · B — attendance: the day rule (worked examples), then on a real database: inside / outside the branch area,
// poor accuracy, field roles anywhere, the head decides an outside punch, the same punch sent twice stored once, a late
// offline punch flagged, days from the MD's hours (late only once late rules exist), holidays, and a locked month.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { attendanceEvents, eq, holidays } from '@mmgc/db';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { addDays, deriveDay, distanceM, todayIST } from '@mmgc/domain';
import { ConflictError, ForbiddenError, updateSetting } from '@mmgc/platform';
import { makeStaff, seedBranch, type TestStaff } from '@mmgc/platform/testing';
import {
  attendanceForMonth, createEmployee, decideOutsidePunch, linkEmployeeLogin, lockAttendanceMonth, myAttendanceMonth, punch, setBranchLocation, teamDay,
} from './index';

const WT = { shiftStart: '09:30', shiftEnd: '18:00', weeklyOff: [0] };
describe('Stage 9 · B — the day rule', () => {
  it('first in, last out; late past the grace only with late rules; early; absent / off / holiday', () => {
    const p = (kind: 'IN' | 'OUT', hhmm: string) => ({ kind, minutes: Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3)) });
    expect(deriveDay({ weekday: 1, punches: [p('IN', '09:45'), p('OUT', '17:30'), p('IN', '13:00')], workingTime: WT, lateRules: { graceMinutes: 10 }, holiday: false }))
      .toEqual({ status: 'PRESENT', inAt: '09:45', outAt: '17:30', lateMinutes: 15, earlyMinutes: 30, workedMinutes: 465, late: true });
    expect(deriveDay({ weekday: 1, punches: [p('IN', '09:45')], workingTime: WT, lateRules: null, holiday: false })).toMatchObject({ status: 'INCOMPLETE', lateMinutes: 15, late: false });
    expect(deriveDay({ weekday: 1, punches: [], workingTime: WT, lateRules: null, holiday: false }).status).toBe('ABSENT');
    expect(deriveDay({ weekday: 0, punches: [], workingTime: WT, lateRules: null, holiday: false }).status).toBe('WEEKLY_OFF');
    expect(deriveDay({ weekday: 3, punches: [], workingTime: WT, lateRules: null, holiday: true }).status).toBe('HOLIDAY');
    expect(distanceM(11.0, 76.95, 11.0009, 76.95)).toBe(100);
  });
});

let t: TestDb;
let hr: TestStaff; let md: TestStaff; let oh: TestStaff; let counter: TestStaff; let runner: TestStaff; let head: TestStaff;
let branchId: string;
const today = todayIST();
const B = { lat: 11.0, lng: 76.95 };
const shot = () => `selfies/${randomUUID()}.jpg`;
const at = (date: string, hhmm: string) => `${date}T${hhmm}:00+05:30`;

beforeAll(async () => {
  t = await createTestDb();
  branchId = (await seedBranch(t.db)).id;
  [hr, md, oh, counter, runner, head] = await Promise.all([
    makeStaff(t.db, { roles: ['HR_ADMIN'], name: 'HR One' }), makeStaff(t.db, { roles: ['MD'], name: 'MD One' }), makeStaff(t.db, { roles: ['OH'], name: 'OH One' }),
    makeStaff(t.db, { roles: ['OPERATIONS'], name: 'Counter One' }), makeStaff(t.db, { roles: ['FIELD_RUNNER'], name: 'Runner One' }), makeStaff(t.db, { roles: ['OPERATIONS'], name: 'Head One' }),
  ]);
  const base = { mobile: '9876543210', branchId, designation: 'Staff', joinDate: '2025-01-01' } as const;
  const h = await createEmployee(t.db, hr.actor, { ...base, fullName: 'Head One', department: 'OPERATIONS' });
  await linkEmployeeLogin(t.db, md.actor, { employeeId: h.employeeId, staffId: head.id });
  for (const [s, name] of [[counter, 'Counter One'], [runner, 'Runner One']] as const) {
    const e = await createEmployee(t.db, hr.actor, { ...base, fullName: name, department: 'OPERATIONS', reportingHeadId: h.employeeId });
    await linkEmployeeLogin(t.db, md.actor, { employeeId: e.employeeId, staffId: s.id });
  }
}, 120_000);
afterAll(async () => { await t?.drop(); });

describe('Stage 9 · B — punches on a real database', () => {
  it('no branch location → recorded and flagged; inside counts; poor accuracy flagged; outside needs a reason and the head', async () => {
    const now = new Date(at(today, '09:40'));
    const a = await punch(t.db, counter.actor, { kind: 'IN', deviceAt: at(today, '09:40'), latitude: B.lat, longitude: B.lng, accuracyM: 20, photoKey: shot(), clientEventId: 'c-1-aaaa' }, now);
    expect(a.flags).toEqual(['NO_BRANCH_LOCATION']);
    await expect(setBranchLocation(t.db, counter.actor, { branchId, latitude: B.lat, longitude: B.lng })).rejects.toBeInstanceOf(ForbiddenError);
    await setBranchLocation(t.db, hr.actor, { branchId, latitude: B.lat, longitude: B.lng });
    const inside = await punch(t.db, counter.actor, { kind: 'OUT', deviceAt: at(today, '13:00'), latitude: 11.0005, longitude: B.lng, accuracyM: 400, photoKey: shot(), clientEventId: 'c-2-aaaa' }, new Date(at(today, '13:00')));
    expect(inside).toMatchObject({ flags: ['POOR_ACCURACY'], distanceM: 56 });
    const far = { kind: 'IN' as const, deviceAt: at(today, '14:00'), latitude: 11.01, longitude: B.lng, accuracyM: 15, photoKey: shot(), clientEventId: 'c-3-aaaa' };
    await expect(punch(t.db, counter.actor, far, new Date(at(today, '14:00')))).rejects.toThrow(/1112 m from the branch/);
    const out = await punch(t.db, counter.actor, { ...far, outsideReason: 'Bank deposit at SBI' }, new Date(at(today, '14:00')));
    expect(out.flags).toEqual(['OUTSIDE_AREA']);
    await expect(decideOutsidePunch(t.db, counter.actor, { eventId: out.eventId, approve: true })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(decideOutsidePunch(t.db, hr.actor, { eventId: out.eventId, approve: true })).rejects.toThrow(/reporting head or an OH/);
    await decideOutsidePunch(t.db, head.actor, { eventId: out.eventId, approve: false });
    await expect(decideOutsidePunch(t.db, oh.actor, { eventId: out.eventId, approve: true })).rejects.toThrow(/already decided/);
    await expect(t.db.delete(attendanceEvents).where(eq(attendanceEvents.id, out.eventId))).rejects.toMatchObject({ cause: { message: expect.stringMatching(/never deleted/) } });
  });

  it('field roles punch from anywhere; the same punch twice is stored once; a late offline punch is flagged', async () => {
    const p = { kind: 'IN' as const, deviceAt: at(today, '08:00'), latitude: 11.2, longitude: 77.3, accuracyM: 30, photoKey: shot(), clientEventId: 'r-1-aaaa' };
    const first = await punch(t.db, runner.actor, p, new Date(at(today, '08:01')));
    expect(first.flags).toEqual([]);
    expect((await punch(t.db, runner.actor, p, new Date(at(today, '08:02')))).eventId).toBe(first.eventId);
    const y = addDays(today, -1);
    const late = await punch(t.db, runner.actor, { ...p, deviceAt: at(y, '09:00'), clientEventId: 'r-2-aaaa' }, new Date(at(today, '08:05')));
    expect(late.flags).toEqual(['LATE_SYNC']);
    await expect(punch(t.db, runner.actor, { ...p, deviceAt: at(today, '23:59'), clientEventId: 'r-3-aaaa' }, new Date(at(today, '08:05')))).rejects.toThrow(/clock is ahead/);
  });

  it('days need the MD\'s hours; late only with late rules; a rejected outside punch does not count; team view', async () => {
    await expect(teamDay(t.db, md.actor, today)).rejects.toThrow(/working hours/);
    await updateSetting(t.db, md.actor, 'hr.workingTime', WT);
    const before = await myAttendanceMonth(t.db, counter.actor, today.slice(0, 7));
    expect(before!.days.at(-1)).toMatchObject({ date: today, inAt: '09:40', outAt: '13:00', lateMinutes: 10, late: false });
    await updateSetting(t.db, md.actor, 'hr.lateRules', { graceMinutes: 5 });
    const team = await teamDay(t.db, oh.actor, today);
    const c = team.rows.find((r) => r.full_name === 'Counter One')!;
    expect(c.day).toMatchObject({ status: 'PRESENT', late: true, flags: expect.arrayContaining(['NO_BRANCH_LOCATION', 'POOR_ACCURACY', 'OUTSIDE_AREA']), pendingOutside: 0 });
    await expect(teamDay(t.db, counter.actor, today)).rejects.toBeInstanceOf(ForbiddenError);
  });

  it('holidays; a locked month refuses punches (DB) and cannot be locked twice', async () => {
    const lastMonth = addDays(`${today.slice(0, 7)}-01`, -1).slice(0, 7);
    const h = `${lastMonth}-15`;
    await t.db.insert(holidays).values({ date: h, name: 'Test holiday', createdBy: hr.id });
    const days = await attendanceForMonth(t.db, (await myAttendanceMonth(t.db, counter.actor, today.slice(0, 7)))!.employee.id, lastMonth);
    expect(days.find((d) => d.date === h)!.status).toBe('HOLIDAY');
    await expect(lockAttendanceMonth(t.db, hr.actor, today.slice(0, 7))).rejects.toThrow(/finished month/);
    await lockAttendanceMonth(t.db, hr.actor, lastMonth);
    await expect(lockAttendanceMonth(t.db, hr.actor, lastMonth)).rejects.toBeInstanceOf(ConflictError);
    await expect(punch(t.db, runner.actor, { kind: 'IN', deviceAt: at(`${lastMonth}-20`, '09:00'), latitude: 11, longitude: 77, accuracyM: 10, photoKey: shot(), clientEventId: 'r-9-aaaa' }, new Date(at(today, '08:00'))))
      .rejects.toThrow(/is locked/);
  });
});
