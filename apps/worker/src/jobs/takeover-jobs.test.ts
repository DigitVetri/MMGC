import { describe, expect, it } from 'vitest';
import { TAKEOVER_JOBS } from './takeover-jobs';

describe('Stage 5 worker jobs (plan §3.8)', () => {
  it('registers the two takeover jobs, every hour (IST)', () => {
    expect(TAKEOVER_JOBS.map((j) => [j.name, j.cron])).toEqual([
      ['takeover-money-at-risk-watch', '5 * * * *'],
      ['takeover-funding-watch', '10 * * * *'],
    ]);
  });
});
