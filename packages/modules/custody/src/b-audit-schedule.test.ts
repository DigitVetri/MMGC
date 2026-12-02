// Track B: the audit period and the random start window — hand-worked examples (IST = UTC + 5:30).
import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { auditSampleSize, selectSample } from '@mmgc/domain';
import { auditPeriod, istDateTime, isoWeek, pickAuditWindow } from './b-audit-schedule';

const sha256Hex = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');

describe('istDateTime', () => {
  it('10:00 IST on 1 Dec 2026 is 04:30 UTC', () => {
    expect(istDateTime('2026-12-01', '10:00').toISOString()).toBe('2026-12-01T04:30:00.000Z');
  });
  it('00:15 IST is the previous UTC day (00:15 − 05:30 = 18:45 the day before)', () => {
    expect(istDateTime('2026-12-01', '00:15').toISOString()).toBe('2026-11-30T18:45:00.000Z');
  });
});

describe('isoWeek', () => {
  it('Tue 1 Dec 2026 is 2026-W49 (week 1 = Mon 29 Dec 2025, since 1 Jan 2026 is a Thursday; 337 days later ÷ 7 = 48 → week 49)', () => {
    expect(isoWeek('2026-12-01')).toEqual({ year: 2026, week: 49 });
  });
  it('Thu 1 Jan 2026 is 2026-W01; Fri 1 Jan 2027 is still 2026-W53 (its Thursday is 31 Dec 2026)', () => {
    expect(isoWeek('2026-01-01')).toEqual({ year: 2026, week: 1 });
    expect(isoWeek('2027-01-01')).toEqual({ year: 2026, week: 53 });
  });
  it('Mon 29 Dec 2025 belongs to 2026-W01 (its Thursday is 1 Jan 2026)', () => {
    expect(isoWeek('2025-12-29')).toEqual({ year: 2026, week: 1 });
  });
});

describe('auditPeriod', () => {
  const now = new Date('2026-12-01T04:30:00Z'); // 10:00 IST, Tue 1 Dec 2026
  it('WEEKLY → 2026-W49, Mon 30 Nov … Sun 6 Dec', () => {
    expect(auditPeriod(now, 'WEEKLY')).toEqual({
      key: '2026-W49', days: ['2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06'],
    });
  });
  it('MONTHLY → 2026-12, the 31 days of December', () => {
    const p = auditPeriod(now, 'MONTHLY');
    expect(p.key).toBe('2026-12');
    expect(p.days).toHaveLength(31);
    expect([p.days[0], p.days[30]]).toEqual(['2026-12-01', '2026-12-31']);
  });
  it('DAILY → the IST date itself', () => {
    expect(auditPeriod(now, 'DAILY')).toEqual({ key: '2026-12-01', days: ['2026-12-01'] });
  });
  it('uses the IST date: 20:00 UTC on 30 Nov is 01:30 IST on 1 Dec', () => {
    expect(auditPeriod(new Date('2026-11-30T20:00:00Z'), 'DAILY').key).toBe('2026-12-01');
  });
});

describe('pickAuditWindow', () => {
  const days = auditPeriod(new Date('2026-12-01T04:30:00Z'), 'WEEKLY').days;
  const window = { from: '10:00', to: '18:00' };
  it('drops days whose window is over; the first remaining day at its first minute (randomInt → 0)', () => {
    // now 10:00 IST Tue 1 Dec: Mon 30 Nov's window ended at 18:00 IST on 30 Nov → 6 days left. Day 0 = 1 Dec, minute 0 = 10:00 IST.
    const w = pickAuditWindow({ now: new Date('2026-12-01T04:30:00Z'), days, window, completeWithinHours: 8, randomInt: () => 0 });
    expect(w).toEqual({
      windowFrom: new Date('2026-12-01T04:30:00Z'), // 10:00 IST
      windowTo: new Date('2026-12-01T12:30:00Z'), // 18:00 IST
      dueAt: new Date('2026-12-01T12:30:00Z'), // 10:00 + 8 h = 18:00 IST
    });
  });
  it('the last day at its last whole minute (randomInt → n − 1)', () => {
    // 6 days left → index 5 = Sun 6 Dec; 10:00–18:00 = 480 minutes → minute 479 = 17:59 IST = 12:29 UTC; due 17:59 + 8 h = 01:59 IST 7 Dec.
    const w = pickAuditWindow({ now: new Date('2026-12-01T04:30:00Z'), days, window, completeWithinHours: 8, randomInt: (n) => n - 1 });
    expect(w).toEqual({
      windowFrom: new Date('2026-12-06T12:29:00Z'), windowTo: new Date('2026-12-06T12:30:00Z'), dueAt: new Date('2026-12-06T20:29:00Z'),
    });
  });
  it('never starts before now: at 15:20:30 IST today the earliest start is 15:21 (rounded up to the minute)', () => {
    // lo = 15:21 IST, hi = 18:00 IST → 159 minutes; minute 0 → 15:21 IST = 09:51 UTC.
    const w = pickAuditWindow({ now: new Date('2026-12-01T09:50:30Z'), days: ['2026-12-01'], window, completeWithinHours: 2, randomInt: () => 0 });
    expect(w?.windowFrom).toEqual(new Date('2026-12-01T09:51:00Z'));
    expect(w?.dueAt).toEqual(new Date('2026-12-01T11:51:00Z'));
  });
  it('null when no day of the period has a minute of window left', () => {
    expect(pickAuditWindow({ now: new Date('2026-12-06T12:29:30Z'), days, window, completeWithinHours: 8, randomInt: () => 0 })).toBeNull();
    expect(pickAuditWindow({ now: new Date('2026-12-06T12:30:00Z'), days, window, completeWithinHours: 8, randomInt: () => 0 })).toBeNull();
  });
});

describe('auditSampleSize — the sample per locker for each custody.audit rule (worked examples)', () => {
  it.each([
    // PERCENT_OF_LOTS: ⌈lots × % ÷ 100⌉, then at least the minimum, never more than the locker holds.
    ['5 % of 40, min 0', { kind: 'PERCENT_OF_LOTS', value: 5, minimumLots: 0 }, 40, 2], // 40 × 5 ÷ 100 = 2
    ['5 % of 41, min 0', { kind: 'PERCENT_OF_LOTS', value: 5, minimumLots: 0 }, 41, 3], // 2.05 → ⌈2.05⌉ = 3
    ['5 % of 40, min 5', { kind: 'PERCENT_OF_LOTS', value: 5, minimumLots: 5 }, 40, 5], // 2 < 5 → 5
    ['5 % of 3, min 5', { kind: 'PERCENT_OF_LOTS', value: 5, minimumLots: 5 }, 3, 3], // min 5, but the locker holds 3
    ['100 % of 7', { kind: 'PERCENT_OF_LOTS', value: 100, minimumLots: 0 }, 7, 7],
    ['empty locker', { kind: 'PERCENT_OF_LOTS', value: 50, minimumLots: 5 }, 0, 0],
    // LOTS_PER_LOCKER: the number, then the minimum, never more than the locker holds.
    ['10 per locker of 40', { kind: 'LOTS_PER_LOCKER', value: 10, minimumLots: 0 }, 40, 10],
    ['10 per locker of 4', { kind: 'LOTS_PER_LOCKER', value: 10, minimumLots: 0 }, 4, 4],
    ['2 per locker, min 3, of 40', { kind: 'LOTS_PER_LOCKER', value: 2, minimumLots: 3 }, 40, 3],
  ] as const)('%s', (_label, rule, lots, expected) => {
    expect(auditSampleSize(rule, lots)).toBe(expected);
  });
});

describe('selectSample — deterministic for a seed, re-derivable from the revealed seed', () => {
  const lots = Array.from({ length: 20 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`);
  const seed = 'a'.repeat(64);
  it('the same seed and lots give the same sample in any input order; another seed gives another', () => {
    const s1 = selectSample(lots, seed, 5);
    expect(selectSample([...lots].reverse(), seed, 5)).toEqual(s1);
    expect(selectSample(lots, 'b'.repeat(64), 5)).not.toEqual(s1);
  });
  it('is the n lots with the smallest sha256(seed:lot id) — what anyone can recompute with a sha256 tool', () => {
    const ranked = [...lots].sort((x, y) => (sha256Hex(`${seed}:${x}`) < sha256Hex(`${seed}:${y}`) ? -1 : 1));
    expect(selectSample(lots, seed, 5)).toEqual(ranked.slice(0, 5));
  });
});
