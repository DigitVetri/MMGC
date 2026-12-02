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
  // Each track adds its job here when its service lands (as with contract.test.ts): the body is then no longer a stub.
  const LANDED = new Set(['custody-handover-watch', 'custody-audit-watch', 'custody-transit-watch']);
  it('their bodies are the tracks\' services (stubs until each track lands)', async () => {
    for (const j of CUSTODY_JOBS.filter((x) => !LANDED.has(x.name))) {
      await expect(j.run({} as never)).rejects.toThrow(/not implemented: s4-[abcd]/);
    }
  });
  it('a landed track\'s job runs its real service, not the stub', async () => {
    for (const j of CUSTODY_JOBS.filter((x) => LANDED.has(x.name))) {
      // A fake db makes the real service fail on its first query; what matters is that it is not the stub's refusal.
      await expect(j.run({} as never)).rejects.not.toThrow(/not implemented/);
    }
  });
});
