// Stage 4 integration (E): the gold-custody journey (stage4-journey-flow.ts) on the lot of a loan booked through the
// real Stage 3a journey (Operations → appraiser → approvals → two-person payout → booked: INTAKE at the HO counter held
// by the appraiser, custody.toLocker raised). Functional project; the Locker people and the runner on phone-sized
// contexts, the desk people on a laptop.
import { expect, test } from '@playwright/test';
import { createDb, desc, eq, goldLots, loans } from '@mmgc/db';
import { E2E_DATABASE_URL } from './env';
import { goldLoanJourney } from './stage3a-journey-flow';
import { retireJourney, seedJourney, type JourneySeed } from './stage3a-journey-seed';
import { PHONE, custodyJourney } from './stage4-journey-flow';

test.use({ storageState: { cookies: [], origins: [] } });

const { db, pool } = createDb(E2E_DATABASE_URL, { max: 2 });
let seed: JourneySeed;
test.beforeAll(async () => { seed = await seedJourney(); });
test.afterAll(async () => {
  await retireJourney(seed);
  await pool.end();
});

test('a booked loan\'s gold: counter → locker → audit → runner (offline) → B2 locker → OH (frozen) → unfreeze; position and insurance follow', async ({ page, browser, baseURL }) => {
  test.setTimeout(900_000);
  await goldLoanJourney(page, db, seed);
  const [loan] = await db.select().from(loans).where(eq(loans.customerId, seed.customerId)).orderBy(desc(loans.createdAt)).limit(1);
  expect(loan?.goldLotId).toBeTruthy();
  const [lot] = await db.select().from(goldLots).where(eq(goldLots.id, loan!.goldLotId!));
  await page.context().clearCookies();
  await custodyJourney(browser, baseURL!, db, { lotId: lot!.id, lotNo: lot!.lotNo }, { phone: PHONE, desk: { width: 1440, height: 900 }, booked: true }, async () => {});
});
