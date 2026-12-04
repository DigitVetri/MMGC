// Stage 9 · B — attendance (PDF §14 "Check-in and check-out from the app with location …; late and early reports";
// decision 28 Nov: location + selfie). Pure rules: distance to the branch, and one day's status from its punches.
import { z } from 'zod';

const HHMM = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM (24-hour).');
/** hr.workingTime (REQUIRED, MMGC's hours): one shift for now; weekly off days (0 = Sunday … 6 = Saturday). */
export const workingTimeSchema = z.object({ shiftStart: HHMM, shiftEnd: HHMM, weeklyOff: z.array(z.number().int().min(0).max(6)).max(6) }).strict()
  .refine((v) => v.shiftEnd > v.shiftStart, 'The shift must end after it starts.');
export type WorkingTime = z.infer<typeof workingTimeSchema>;
/** hr.lateRules (REQUIRED for a late mark; unset → minutes are reported, nobody is marked late). */
export const lateRulesSchema = z.object({ graceMinutes: z.number().int().min(0).max(120) }).strict();
export type LateRules = z.infer<typeof lateRulesSchema>;
/** attendance.rules (DigitalVetri defaults DV 9.055, 9.056, 9.066, 9.060). */
export const attendanceRulesSchema = z.object({
  radiusM: z.number().int().min(20).max(5000), maxAccuracyM: z.number().int().min(10).max(5000), lateSyncHours: z.number().int().min(1).max(72),
  fieldRoles: z.array(z.string()).max(14),
}).strict();
export const ATTENDANCE_RULES_DEFAULT = { radiusM: 100, maxAccuracyM: 150, lateSyncHours: 12, fieldRoles: ['FIELD_RUNNER', 'COLLECTION'] };

export const ATTENDANCE_FLAGS = ['OUTSIDE_AREA', 'POOR_ACCURACY', 'NO_BRANCH_LOCATION', 'LATE_SYNC'] as const;
export type AttendanceFlag = (typeof ATTENDANCE_FLAGS)[number];

/** Great-circle distance in metres. */
export function distanceM(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const r = (d: number) => (d * Math.PI) / 180;
  const a = Math.sin(r(lat2 - lat1) / 2) ** 2 + Math.cos(r(lat1)) * Math.cos(r(lat2)) * Math.sin(r(lng2 - lng1) / 2) ** 2;
  return Math.round(2 * 6_371_000 * Math.asin(Math.sqrt(a)));
}

export const minutesOf = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
const fmt = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

export type DayStatus = 'PRESENT' | 'INCOMPLETE' | 'ABSENT' | 'HOLIDAY' | 'WEEKLY_OFF' | 'LEAVE';
export interface DerivedDay { status: DayStatus; inAt: string | null; outAt: string | null; lateMinutes: number; earlyMinutes: number; workedMinutes: number; late: boolean }

/**
 * One day from its punches (minutes after IST midnight, rejected outside punches already left out): first IN, last OUT;
 * late = minutes after shift start (marked late only past the grace, and only when hr.lateRules is set); early = minutes
 * before shift end; no punches → LEAVE on approved leave, ABSENT on another working day, else HOLIDAY / WEEKLY_OFF.
 * A half day of leave with punches is still PRESENT (lateness then counted from the shift start).
 */
export function deriveDay(input: { weekday: number; punches: readonly { kind: 'IN' | 'OUT'; minutes: number }[]; workingTime: WorkingTime; lateRules: LateRules | null; holiday: boolean; leave?: 'FULL' | 'HALF' | null }): DerivedDay {
  const ins = input.punches.filter((p) => p.kind === 'IN').map((p) => p.minutes);
  const outs = input.punches.filter((p) => p.kind === 'OUT').map((p) => p.minutes);
  const first = ins.length ? Math.min(...ins) : null;
  const lastOut = outs.filter((m) => first === null || m > first);
  const last = lastOut.length ? Math.max(...lastOut) : null;
  const off = input.holiday ? 'HOLIDAY' : input.workingTime.weeklyOff.includes(input.weekday) ? 'WEEKLY_OFF' : null;
  if (first === null) return { status: off ?? (input.leave ? 'LEAVE' : 'ABSENT'), inAt: null, outAt: last === null ? null : fmt(last), lateMinutes: 0, earlyMinutes: 0, workedMinutes: 0, late: false };
  const start = minutesOf(input.workingTime.shiftStart);
  const end = minutesOf(input.workingTime.shiftEnd);
  const lateMinutes = off ? 0 : Math.max(0, first - start);
  const earlyMinutes = off || last === null ? 0 : Math.max(0, end - last);
  return {
    status: last === null ? 'INCOMPLETE' : 'PRESENT', inAt: fmt(first), outAt: last === null ? null : fmt(last), lateMinutes, earlyMinutes,
    workedMinutes: last === null ? 0 : last - first, late: !!input.lateRules && lateMinutes > input.lateRules.graceMinutes,
  };
}
