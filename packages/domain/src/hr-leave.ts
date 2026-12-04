// Stage 9 · C — leave (PDF §14 "Leave types and balances, requests and approvals from the phone, holiday calendar").
// Balances are kept in half-day units (1 = half a day, 2 = a day).
import { z } from 'zod';

const days = z.number().min(0).max(366).refine((n) => Number.isInteger(n * 2), 'Use whole or half days.');
/** hr.leaveTypes (REQUIRED, MMGC's leave policy): each type's yearly credit (Jan–Dec), whether the balance may go below
 *  zero, and the most days one request may take (null = no limit). */
export const leaveTypesSchema = z.object({
  types: z.array(z.object({
    code: z.string().trim().regex(/^[A-Z]{2,6}$/, 'Use 2–6 capital letters, like CL.'), name: z.string().trim().min(2).max(40),
    yearlyDays: days, allowNegative: z.boolean(), maxDaysPerRequest: days.nullable(),
  }).strict()).min(1).max(12),
}).strict().refine((v) => new Set(v.types.map((t) => t.code)).size === v.types.length, 'Each leave type needs its own code.');
export type LeaveTypes = z.infer<typeof leaveTypesSchema>;
export type LeaveType = LeaveTypes['types'][number];

const DAY = 86_400_000;
const addD = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);

/** Half-day units a request takes: working days from..to (weekly offs and holidays inside the leave are not counted,
 *  DV 9.127); a one-day request may be a half day. */
export function leaveUnits(input: { from: string; to: string; halfDay: boolean; weeklyOff: readonly number[]; holidays: ReadonlySet<string> }): number {
  if (input.to < input.from) return 0;
  let n = 0;
  for (let d = input.from; d <= input.to; d = addD(d, 1)) {
    if (!input.weeklyOff.includes(new Date(`${d}T00:00:00Z`).getUTCDay()) && !input.holidays.has(d)) n += 2;
  }
  return input.halfDay && input.from === input.to && n === 2 ? 1 : n;
}

/** The year's credit in half-day units, pro-rata for someone who joined during the year by whole months left
 *  (DV 9.103), rounded down to a half day (DV 9.104). Joined after the year → 0. */
export function yearCreditUnits(yearlyDays: number, year: number, joinDate: string): number {
  const full = Math.round(yearlyDays * 2);
  if (joinDate <= `${year}-01-01`) return full;
  if (joinDate > `${year}-12-31`) return 0;
  const monthsLeft = 12 - (Number(joinDate.slice(5, 7)) - 1) - (joinDate.slice(8) === '01' ? 0 : 1);
  return Math.floor((full * monthsLeft) / 12);
}

export const formatLeaveUnits = (u: number) => `${u / 2}`;
