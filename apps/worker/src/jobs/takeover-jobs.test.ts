import { describe, expect, it } from 'vitest';
import { TAKEOVER_JOBS } from './takeover-jobs';

describe('Stage 5 worker jobs (plan §3.8)', () => {
  it('registers the two takeover jobs, every hour (IST)', () => {
    expect(TAKEOVER_JOBS.map((j) => [j.name, j.cron])).toEqual([
      ['takeover-money-at-risk-watch', '5 * * * *'],
      ['takeover-funding-watch', '10 * * * *'],
    ]);
  });
  it('their bodies are the B and D contract stubs until those tracks land', async () => {
    await expect(TAKEOVER_JOBS[0]!.run({} as never)).rejects.toThrow('not implemented: s5-b (runMoneyAtRiskWatch)');
    await expect(TAKEOVER_JOBS[1]!.run({} as never)).rejects.toThrow('not implemented: s5-d (runFundingWatch)');
  });
});
