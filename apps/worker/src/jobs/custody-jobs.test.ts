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
  it('their bodies are the tracks\' services (stubs until each track lands)', async () => {
    for (const j of CUSTODY_JOBS) await expect(j.run({} as never)).rejects.toThrow(/not implemented: s4-[abcd]/);
  });
});
