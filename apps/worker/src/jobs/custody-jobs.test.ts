import { describe, expect, it } from 'vitest';
import { CUSTODY_JOBS } from './custody-jobs';

describe('Stage 4 worker jobs (plan §3.8)', () => {
  it('registers the four custody jobs with their IST cron', () => {
    expect(CUSTODY_JOBS.map((j) => [j.name, j.cron])).toEqual([
      ['custody-handover-watch', '*/5 * * * *'],
      ['custody-transit-watch', '*/5 * * * *'],
      ['custody-audit-watch', '20 * * * *'],
      ['insurance-check', '0 6 * * *'],
    ]);
  });
  // Integration (E): every track has landed, so no job body is a contract stub any more.
  it('every job runs its track\'s real service, not a contract stub', async () => {
    for (const j of CUSTODY_JOBS) {
      // A fake db makes the real service fail on its first query; what matters is that it is not the stub's refusal.
      await expect(j.run({} as never)).rejects.not.toThrow(/not implemented/);
    }
  });
});
