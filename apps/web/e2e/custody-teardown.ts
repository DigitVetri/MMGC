// Stage 4 gate (plan §7.2), integration E: after the E2E run, the custody record is consistent — every lot's cached
// place, holder and seq equal its last custody event (custodyConsistencyViolations). A violation fails the run and names
// the lots. Runs once per Playwright invocation (the local CI runs each project on its own, so: after each project).
import { createDb } from '@mmgc/db';
import { custodyConsistencyViolations } from '@mmgc/custody/kernel';
import { E2E_DATABASE_URL } from './env';

export default async function custodyTeardown(): Promise<void> {
  const { db, pool } = createDb(E2E_DATABASE_URL, { max: 1 });
  try {
    const bad = await custodyConsistencyViolations(db);
    if (bad.length) throw new Error(`Custody record inconsistent after the E2E run: ${JSON.stringify(bad).slice(0, 2000)}`);
  } finally {
    await pool.end();
  }
}
