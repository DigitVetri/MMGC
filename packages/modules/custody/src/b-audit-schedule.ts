// Track B (surprise audits): the pure scheduling arithmetic — the period an audit belongs to, the IST days in it and
// the random start window inside the MD's daily window. No database, no clock: `now` and `randomInt` are passed in so
// every case is a worked example in b-audit-schedule.test.ts.
import { addDays, todayIST, type AuditFrequency } from '@mmgc/domain';

/** IST is UTC+05:30 all year (no daylight saving). */
const IST_OFFSET_MS = 330 * 60_000;
const MINUTE = 60_000;
const HOUR = 3_600_000;

/** The instant of `hhmm` (24 h) on the IST business date `date` (YYYY-MM-DD). */
export function istDateTime(date: string, hhmm: string): Date {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const [hh, mm] = hhmm.split(':').map(Number) as [number, number];
  return new Date(Date.UTC(y, m - 1, d, hh, mm) - IST_OFFSET_MS);
}

/** ISO-8601 week of an IST date: { year, week } (the week belongs to the year of its Thursday). */
export function isoWeek(date: string): { year: number; week: number } {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const day = new Date(Date.UTC(y, m - 1, d));
  const mondayBased = (day.getUTCDay() + 6) % 7; // Monday 0 … Sunday 6
  const thursday = new Date(day.getTime() + (3 - mondayBased) * 86_400_000);
  const year = thursday.getUTCFullYear();
  const week = Math.floor((thursday.getTime() - Date.UTC(year, 0, 1)) / 86_400_000 / 7) + 1;
  return { year, week };
}

export interface AuditPeriod {
  /** locker_audits.period_key: 2026-W49 (weekly), 2026-12 (monthly), 2026-12-01 (daily). */
  key: string;
  /** Every IST date of the period, in order. */
  days: string[];
}

/** The period (per custody.audit.frequency) that `now` falls in, in IST. */
export function auditPeriod(now: Date, frequency: AuditFrequency): AuditPeriod {
  const today = todayIST(now);
  if (frequency === 'DAILY') return { key: today, days: [today] };
  if (frequency === 'MONTHLY') {
    const first = `${today.slice(0, 7)}-01`;
    const days: string[] = [];
    for (let d = first; d.slice(0, 7) === first.slice(0, 7); d = addDays(d, 1)) days.push(d);
    return { key: today.slice(0, 7), days };
  }
  const { year, week } = isoWeek(today);
  const [y, m, d] = today.split('-').map(Number) as [number, number, number];
  const monday = addDays(today, -((new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7));
  return { key: `${year}-W${String(week).padStart(2, '0')}`, days: Array.from({ length: 7 }, (_, i) => addDays(monday, i)) };
}

export interface AuditWindow {
  windowFrom: Date;
  windowTo: Date;
  dueAt: Date;
}

/**
 * The audit's random start: a random day of the period that still has at least a minute of the MD's window left, then
 * a random whole minute inside that day's window (never before `now`). The audit may start from `windowFrom`; it is due
 * `completeWithinHours` after it. Null when no day of the period has any window left (the next period gets its audit).
 * `randomInt(n)` returns a whole number in [0, n) — crypto.randomInt in production.
 */
export function pickAuditWindow(input: {
  now: Date;
  days: readonly string[];
  window: { from: string; to: string };
  completeWithinHours: number;
  randomInt: (maxExclusive: number) => number;
}): AuditWindow | null {
  const earliest = Math.ceil(input.now.getTime() / MINUTE) * MINUTE;
  const spans = input.days
    .map((day) => {
      const lo = Math.max(istDateTime(day, input.window.from).getTime(), earliest);
      const hi = istDateTime(day, input.window.to).getTime();
      return { lo, hi, minutes: Math.floor((hi - lo) / MINUTE) };
    })
    .filter((s) => s.minutes >= 1);
  if (spans.length === 0) return null;
  const span = spans[input.randomInt(spans.length)]!;
  const windowFrom = new Date(span.lo + input.randomInt(span.minutes) * MINUTE);
  return { windowFrom, windowTo: new Date(span.hi), dueAt: new Date(windowFrom.getTime() + input.completeWithinHours * HOUR) };
}
