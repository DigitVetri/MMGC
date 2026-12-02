import { describe, expect, it } from 'vitest';
import { STAGE3B_JOBS } from './stage3b-jobs';

describe('Stage 3b worker jobs (plan §2)', () => {
  it('registers the five servicing jobs with their IST cron', () => {
    expect(STAGE3B_JOBS.map((j) => [j.name, j.cron])).toEqual([
      ['documents-generate', '* * * * *'],
      ['policies-daily-report', '*/15 * * * *'],
      ['emi-overdue', '30 6 * * *'],
      ['renewals-due', '45 6 * * *'],
      ['interest-month-end', '30 23 28-31 * *'],
    ]);
  });
  // Jobs whose track has landed run the real service (covered by that track's tests); the rest are still stubs.
  const LANDED = new Set(['policies-daily-report', 'emi-overdue']);
  it("their bodies are the tracks' services (stubs until each track lands)", async () => {
    // emi-overdue: track E landed (lending emi-loans.test.ts runs it against the database).
    for (const j of STAGE3B_JOBS.filter((x) => !LANDED.has(x.name))) await expect(j.run({} as never)).rejects.toThrow(/not implemented: 3b-[ab]/);
  });
});
