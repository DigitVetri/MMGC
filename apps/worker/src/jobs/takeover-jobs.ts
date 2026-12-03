// Stage 5 contracts: the two takeover worker jobs (plan §3.8), IST cron. Cadences are operational (PDF §7.2: "aged every
// hour"); the thresholds are MD settings (takeover.escalation, takeoverFunding.alerts) — unset → ages shown, no
// escalation, and a takeover.settingsMissing item for the MDs. Bodies: track B (money at risk) and D (funding).
import type PgBoss from 'pg-boss';
import type { Db } from '@mmgc/db';
import { runFundingWatch, runMoneyAtRiskWatch } from '@mmgc/takeovers';

export interface TakeoverJob {
  name: string;
  cron: string;
  queue: Omit<PgBoss.Queue, 'name'>;
  run: (db: Db) => Promise<unknown>;
}

export const TAKEOVER_JOBS: readonly TakeoverJob[] = [
  // B: ageing, the escalation ladder (each level once; MDs repeat), lender delay, approval lapse.
  { name: 'takeover-money-at-risk-watch', cron: '5 * * * *', queue: { retryLimit: 0, expireInSeconds: 1800 }, run: (db) => runMoneyAtRiskWatch(db) },
  // D: expected repayment and late alarms of funded takeovers.
  { name: 'takeover-funding-watch', cron: '10 * * * *', queue: { retryLimit: 0, expireInSeconds: 1800 }, run: (db) => runFundingWatch(db) },
];
