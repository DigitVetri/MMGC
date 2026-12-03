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
  // Every track has landed: no body is a stub any more (each service runs against the database in its own tests).
  it("their bodies are the tracks' services, never a 3b stub", async () => {
    for (const j of STAGE3B_JOBS) {
      const failure = await j.run({} as never).then(() => '', (e: unknown) => String(e));
      expect(failure, j.name).not.toMatch(/not implemented/);
    }
  });
});
