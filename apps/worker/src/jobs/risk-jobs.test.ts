import { describe, expect, it } from 'vitest';
import { RISK_JOBS } from './risk-jobs';

describe('Stage 6 risk worker jobs', () => {
  it('registers the live-gold-value jobs (IST)', () => {
    expect(RISK_JOBS.map((j) => [j.name, j.cron])).toEqual([
      ['risk-revaluation', '*/5 * * * *'],
      ['risk-nightly-revaluation', '*/30 * * * *'],
      ['risk-rate-missing', '*/15 * * * *'],
      ['risk-band-task-repeat', '0 9 * * *'],
      ['risk-band-changes', '0 8 * * *'],
      ['collection-list-build', '*/15 * * * *'],
      ['promises-watch', '*/10 * * * *'],
      ['reminders-build', '*/15 * * * *'],
      ['reminders-carry', '55 23 * * *'],
      ['margin-call-watch', '7 * * * *'],
      ['recovery-watch', '17 * * * *'],
      ['risk-signals', '40 2 * * *'],
      ['morning-brief', '0 7 * * *'],
      ['payment-links-expire', '15 * * * *'],
      ['gateway-webhook-drain', '*/5 * * * *'],
      ['whatsapp-send', '*/5 * * * *'],
      ['whatsapp-template-sync', '20 * * * *'],
    ]);
  });
});
