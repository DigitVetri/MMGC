import { expect, test } from '@playwright/test';
import { createDb, eq, settings } from '@mmgc/db';
import { E2E_DATABASE_URL } from './env';
import { STAGE3B_TEST_SETTINGS, seedStage3bSettings } from './stage3b-seed';

// Stage 3b contracts: the E2E database carries the provisionally answered configuration (reset-db: 2.5 role departments, 2.7 flagged
// customers BLOCK), and seedStage3bSettings saves every required 3b setting. (Functional project only; no browser needed.)
test('the E2E database has the provisional configuration answers; seedStage3bSettings saves every Stage 3b money rule', async () => {
  const { db, pool } = createDb(E2E_DATABASE_URL, { max: 2 });
  try {
    const value = async (key: string) => (await db.select().from(settings).where(eq(settings.key, key))).at(-1)?.value;
    expect(await value('customers.flaggedLoanPolicy')).toBe('BLOCK');
    expect(await value('org.roleDepartments')).toMatchObject({ MD: 'LEADERSHIP', OH: 'OPERATIONS' });
    await seedStage3bSettings(db);
    for (const key of Object.keys(STAGE3B_TEST_SETTINGS)) expect((await db.select().from(settings).where(eq(settings.key, key))).length, key).toBeGreaterThan(0);
  } finally {
    await pool.end();
  }
});
