// Stage 3b contracts: the five servicing worker jobs (plan §2), IST cron. Cadences are operational, not MMGC rules; the
// rules they apply are MD settings. Bodies are the tracks' service functions (stubs until each track lands).
import type PgBoss from 'pg-boss';
import type { Db } from '@mmgc/db';
import { runDocumentJobs, runEmiOverdue, runInterestMonthEnd, runRenewalsDue } from '@mmgc/lending';
import { runPoliciesDailyReport } from '@mmgc/workflow';

export interface Stage3bJob {
  name: string;
  cron: string;
  queue: Omit<PgBoss.Queue, 'name'>;
  run: (db: Db) => Promise<unknown>;
}

export const STAGE3B_JOBS: readonly Stage3bJob[] = [
  // A: the 3b document outbox (receipts, slips, addendum, consent form, purchase slip, foreclosure quote), with backoff.
  { name: 'documents-generate', cron: '* * * * *', queue: { retryLimit: 0, expireInSeconds: 120 }, run: (db) => runDocumentJobs(db) },
  // F: checks every 15 minutes whether policies.dailyReportTime (IST, placeholder 08:00) has passed today; sends once per date.
  { name: 'policies-daily-report', cron: '*/15 * * * *', queue: { retryLimit: 1, retryDelay: 300, expireInSeconds: 600 }, run: (db) => runPoliciesDailyReport(db) },
  // E: overdue EMI instalments → emi.overdue items.
  { name: 'emi-overdue', cron: '30 6 * * *', queue: { retryLimit: 2, retryDelay: 300, expireInSeconds: 900 }, run: (db) => runEmiOverdue(db) },
  // B: loans entering the renewal window → renewal.due items.
  { name: 'renewals-due', cron: '45 6 * * *', queue: { retryLimit: 2, retryDelay: 300, expireInSeconds: 900 }, run: (db) => runRenewalsDue(db) },
  // A: month-end interest recognition (the last day, 23:30; a no-op unless ledger.interestRecognition says so).
  { name: 'interest-month-end', cron: '30 23 28-31 * *', queue: { retryLimit: 1, retryDelay: 600, expireInSeconds: 3600 }, run: (db) => runInterestMonthEnd(db) },
];
