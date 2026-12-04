// Stage 7: funding jobs (IST cron). Each body is idempotent: one accrual event per pledge per day; one review item per
// member per due date.
import type PgBoss from 'pg-boss';
import type { Db } from '@mmgc/db';
import { runPayoutUncheckedWatch } from '@mmgc/lending';
import { runRekycDue } from '@mmgc/kyc';
import { runComplianceFlags, runDayClosePrepare } from '@mmgc/ledger';
import { todayIST } from '@mmgc/domain';
import { runInvestmentMaturityWatch, raiseIpmReviewDueItems, runIpmMemberStatements, runOptimiserRefresh, runPledgeAccrual, runPledgeDueWatch } from '@mmgc/funding';

export interface FundingJob {
  name: string;
  cron: string;
  queue: Omit<PgBoss.Queue, 'name'>;
  run: (db: Db) => Promise<unknown>;
}

export const FUNDING_JOBS: readonly FundingJob[] = [
  // A: the yearly KYC review of each IPM member falls due → the Banker.
  { name: 'ipm-review-due', cron: '20 6 * * *', queue: { retryLimit: 1, retryDelay: 300, expireInSeconds: 900 }, run: (db) => raiseIpmReviewDueItems(db) },
  // B: the interest owed on every live pledge, posted as a payable each day (the difference from what is already booked).
  { name: 'pledge-accrual', cron: '30 0 * * *', queue: { retryLimit: 2, retryDelay: 600, expireInSeconds: 3600 }, run: (db) => runPledgeAccrual(db) },
  // B2: due-date reminders, overdue alerts, lapsed approvals, gold not back in the locker by the set time.
  // Stage 7 · D3: maturity flags, the ask-the-investor item, MATURED on the date (idempotent per investment and flag day).
  { name: 'investment-maturity-watch', cron: '35 6 * * *', queue: { retryLimit: 2, retryDelay: 600, expireInSeconds: 1800 }, run: (db) => runInvestmentMaturityWatch(db) },
  { name: 'pledge-due-watch', cron: '25 * * * *', queue: { retryLimit: 1, retryDelay: 300, expireInSeconds: 1800 }, run: (db) => runPledgeDueWatch(db) },
  // B2d: on the 1st (and again on the 2nd in case the 1st failed), each IPM member's statement for the period just ended.
  { name: 'ipm-member-statements', cron: '40 7 1,2 * *', queue: { retryLimit: 2, retryDelay: 900, expireInSeconds: 1800 }, run: (db) => runIpmMemberStatements(db) },
  // C (DV 7.164): every morning, the release / move recommendations for the live pledges.
  { name: 'optimiser-refresh', cron: '45 6 * * *', queue: { retryLimit: 1, retryDelay: 600, expireInSeconds: 1800 }, run: (db) => runOptimiserRefresh(db) },
  // Stage 8 · A (DV 8.097): payouts prepared and unchecked for 1 h → Accounts; 2 h → the OH. Every 15 minutes.
  { name: 'payout-unchecked-watch', cron: '*/15 * * * *', queue: { retryLimit: 1, retryDelay: 120, expireInSeconds: 600 }, run: (db) => runPayoutUncheckedWatch(db) },
  // Stage 8 · C: prepare every branch's daily close at 18:00 IST (a signed day is left alone).
  { name: 'day-close-prepare', cron: '0 18 * * *', queue: { retryLimit: 2, retryDelay: 300, expireInSeconds: 1800 }, run: (db) => runDayClosePrepare(db, todayIST()) },
  // Stage 8 · E: unusual-pattern flags (repeated cash just under the limit) at 02:30.
  { name: 'compliance-flags', cron: '30 2 * * *', queue: { retryLimit: 2, retryDelay: 600, expireInSeconds: 1800 }, run: (db) => runComplianceFlags(db, todayIST()) },
  // Stage 8 · F: re-KYC due within 30 days → Compliance (06:50).
  { name: 'rekyc-due', cron: '50 6 * * *', queue: { retryLimit: 2, retryDelay: 600, expireInSeconds: 1800 }, run: (db) => runRekycDue(db, todayIST()) },
];
