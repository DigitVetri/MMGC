import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { LEDGER_OPENING_BALANCES_CRON, LEDGER_OPENING_BALANCES_JOB, runLedgerOpeningBalancesJob } from './ledger-opening-balances';

let t: TestDb;
beforeAll(async () => { t = await createTestDb(); });
afterAll(async () => { await t.drop(); });

// The runs themselves are tested in @mmgc/ledger (opening-runs.test.ts: per-loan commits, progress, takeover, totals audit).
it('is the every-minute ledger.opening-balances job; with no queued run it does nothing', async () => {
  expect(LEDGER_OPENING_BALANCES_JOB).toBe('ledger.opening-balances');
  expect(LEDGER_OPENING_BALANCES_CRON).toBe('* * * * *');
  expect(await runLedgerOpeningBalancesJob(t.db)).toBeNull();
});
