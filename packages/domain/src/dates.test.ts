import { describe, expect, it } from 'vitest';
import { addDays, isIsoDate, todayIST } from './dates';

describe('dates', () => {
  it('todayIST uses Asia/Kolkata', () => {
    // 2026-11-27T20:00:00Z is 28 Nov 01:30 in India
    expect(todayIST(new Date('2026-11-27T20:00:00Z'))).toBe('2026-11-28');
    expect(todayIST(new Date('2026-11-27T10:00:00Z'))).toBe('2026-11-27');
  });
  it('addDays crosses months and years', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
  });
  it('isIsoDate', () => {
    expect(isIsoDate('2026-02-28')).toBe(true);
    expect(isIsoDate('2026-02-30')).toBe(false);
    expect(isIsoDate('27/11/2026')).toBe(false);
  });
});
