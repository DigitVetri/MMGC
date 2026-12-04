import { describe, expect, it } from 'vitest';
import { FUNDING_JOBS } from './funding-jobs';

describe('Stage 7 worker jobs', () => {
  it('registers the IPM review reminder and the daily pledge interest (IST)', () => {
    expect(FUNDING_JOBS.map((j) => [j.name, j.cron])).toEqual([
      ['ipm-review-due', '20 6 * * *'],
      ['pledge-accrual', '30 0 * * *'],
      ['investment-maturity-watch', '35 6 * * *'],
      ['pledge-due-watch', '25 * * * *'],
      ['ipm-member-statements', '40 7 1,2 * *'],
      ['optimiser-refresh', '45 6 * * *'],
      ['payout-unchecked-watch', '*/15 * * * *'],
      ['day-close-prepare', '0 18 * * *'],
      ['compliance-flags', '30 2 * * *'],
      ['rekyc-due', '50 6 * * *'],
    ]);
  });
});
