import type { Db } from '@mmgc/db';
import { runOpeningBalancesJob, type OpeningRunTickResult } from '@mmgc/ledger';

/**
 * Stage 3a I-3: "Post opening balances". The MD's click queues a run (a system_job_runs row); this every-minute job
 * works on it for at most ~50 s per tick, each loan in its own short transaction, saving progress after each loan (the
 * ledger page shows it), and writes the totals audit when the run is finished. A run whose worker stopped is taken
 * over after 5 minutes without a heartbeat. Idempotent per loan event (postLoanOpeningBalance).
 */
export const LEDGER_OPENING_BALANCES_JOB = 'ledger.opening-balances';
export const LEDGER_OPENING_BALANCES_CRON = '* * * * *';

export async function runLedgerOpeningBalancesJob(db: Db): Promise<OpeningRunTickResult | null> {
  return runOpeningBalancesJob(db);
}
