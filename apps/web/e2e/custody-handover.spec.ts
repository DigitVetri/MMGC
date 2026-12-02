import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { actionItems, and, createDb, custodyEvents, custodyLocations, branches, eq, goldLotFreezes, goldLots, isNull, staff } from '@mmgc/db';
import { custodyConsistencyViolations } from '@mmgc/custody/kernel';
import { E2E_DATABASE_URL } from './env';
import { E2E, type E2EUser } from './fixtures';
import { loginAs } from './helpers';
import { PNG } from './stage3a-journey-flow';
import { seedBookedLotAt, seedStage4Settings, type SeededLot } from './stage4-seed';

/**
 * Stage 4 · A — the two-phone hand-over chain (plan §4 A), each person in their own browser context (their own
 * mmgc_device cookie = their own phone): the appraiser hands a booked lot from the counter to Locker L1 → locker1
 * receives it on a phone (weight + photo) → the lot is in the locker; locker1 hands it to the OH, who receives it
 * 120 mg light at tolerance 0 → RECEIVED_FROZEN, frozen banner, items for the OH and the MDs; giving the frozen lot is
 * refused; the OH verifies (designates, weighs), proposes the unfreeze; the OH cannot confirm it; an MD confirms → the
 * lot can be handed over again. Functional project (laptop) + a phone-sized context for the Locker person.
 *
 * Settings: the test values of seedStage4Settings (tolerance 0 mg), except custody.unfreeze.excludeInvolvedStaff =
 * false — the E2E has one OH, who here both received the freezing hand-over and proposes (the exclusion is covered by
 * the real-DB tests). Restored at the end.
 */
const PHONE = { width: 390, height: 844 };
const CHENNAI = { latitude: 13.0827, longitude: 80.2707 };

const { db, pool } = createDb(E2E_DATABASE_URL, { max: 2 });
let lot: SeededLot;

test.beforeAll(async () => {
  await seedStage4Settings(db, { 'custody.unfreeze': { excludeInvolvedStaff: false, allowReferenceCorrection: true } });
  const [ho] = await db.select().from(branches).where(eq(branches.code, 'HO'));
  await db.insert(custodyLocations).values({ branchId: ho!.id, kind: 'LOCKER', code: 'L1', name: 'Locker L1' }).onConflictDoNothing();
  lot = await seedBookedLotAt(db, { at: 'COUNTER' });
});
test.afterAll(async () => {
  await seedStage4Settings(db);
  await pool.end();
});

async function phoneFor(browser: Browser, baseURL: string, user: E2EUser, opts: { phone?: boolean } = {}): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({
    baseURL, geolocation: CHENNAI, permissions: ['geolocation'],
    ...(opts.phone ? { viewport: PHONE, hasTouch: true, isMobile: true } : {}),
  });
  const page = await ctx.newPage();
  await loginAs(page, user);
  return { ctx, page };
}

async function takePhoto(page: Page, label: string, name: string) {
  await page.getByLabel(label).setInputFiles({ name, mimeType: 'image/png', buffer: PNG });
  await expect(page.getByText('1 photo taken')).toBeVisible();
}

const staffId = async (u: E2EUser) => (await db.select().from(staff).where(eq(staff.mobile, u.mobile)))[0]!.id;

test('two phones: counter → locker → OH (mismatch freezes) → verification → OH proposes, MD approves → movable again', async ({ browser, baseURL }) => {
  test.setTimeout(300_000);
  // 1. The appraiser (holder at the counter) starts the hand-over to Latha in Locker L1.
  const appraiser = await phoneFor(browser, baseURL!, E2E.appraiser);
  const a = appraiser.page;
  await a.goto(`/custody/handovers/new?lot=${lot.lotId}`);
  await expect(a.getByRole('heading', { level: 1, name: 'Hand over gold' })).toBeVisible();
  await a.getByLabel('Counter or locker', { exact: true }).selectOption({ label: 'HO · Locker L1' });
  await a.getByLabel('Who receives it there').selectOption({ label: E2E.locker1.name });
  await a.getByRole('button', { name: 'Start hand-over' }).click();
  await a.getByRole('button', { name: 'Yes, start it' }).click();
  await a.waitForURL(/\/custody\/handovers\/[0-9a-f-]{36}\?started=1$/);
  await expect(a.getByText(/started\. The receiver must confirm it on their own phone/)).toBeVisible();

  // 2. Latha receives it on her phone: exact weight, a photo, two-step confirm.
  const locker = await phoneFor(browser, baseURL!, E2E.locker1, { phone: true });
  const l = locker.page;
  await l.goto('/custody');
  const card = l.locator('li', { hasText: lot.lotNo }).filter({ has: l.getByRole('link', { name: /^Receive HO/ }) });
  await card.getByRole('link', { name: /^Receive HO/ }).click();
  await expect(l.getByRole('heading', { level: 1, name: /^Receive gold HO/ })).toBeVisible();
  await l.getByLabel('Weight on the scale (grams)').fill('10.250');
  await expect(l.getByText('Difference: 0.000 g · Matches within the tolerance.')).toBeVisible();
  await takePhoto(l, 'Your photos of the whole lot', 'lot.png');
  await l.getByRole('button', { name: 'Confirm receipt' }).click();
  await l.getByRole('button', { name: 'Yes, I have it' }).click();
  await expect(l.getByText(`Received. Lot ${lot.lotNo} is now with you.`)).toBeVisible();
  await l.goto(`/custody/lots/${lot.lotId}`);
  await expect(l.getByRole('heading', { level: 1, name: `Gold lot ${lot.lotNo}` })).toBeVisible();
  await expect(l.getByText('Locker L1').first()).toBeVisible();
  expect((await db.select().from(goldLots).where(eq(goldLots.id, lot.lotId)))[0]).toMatchObject({ location: 'LOCKER', frozen: false, lastEventSeq: 2 });

  // 3. Latha hands it to the OH (a person: the phone's location is recorded).
  await l.getByRole('link', { name: 'Hand over this lot' }).click();
  await l.getByLabel('To a person').check();
  await l.getByLabel('Person', { exact: true }).selectOption({ label: `${E2E.oh.name} · OH` });
  await expect(l.getByText(/Location recorded/)).toBeVisible();
  await l.getByRole('button', { name: 'Start hand-over' }).click();
  await l.getByRole('button', { name: 'Yes, start it' }).click();
  await l.waitForURL(/\/custody\/handovers\/([0-9a-f-]{36})\?started=1$/);
  const toOh = /handovers\/([0-9a-f-]{36})/.exec(l.url())![1]!;

  // 4. The OH receives it 120 mg light: tolerance 0 → received, and frozen in the same step.
  const oh = await phoneFor(browser, baseURL!, E2E.oh);
  const o = oh.page;
  await o.goto(`/custody/handovers/${toOh}`);
  await o.getByLabel('Weight on the scale (grams)').fill('10.130');
  await expect(o.getByText('Difference: −0.120 g · Beyond the tolerance: confirming will freeze the lot.')).toBeVisible();
  await takePhoto(o, 'Your photos of the whole lot', 'oh.png');
  await expect(o.getByText(/Location recorded/)).toBeVisible();
  await o.getByRole('button', { name: 'Confirm receipt' }).click();
  await o.getByRole('button', { name: 'Yes, I have it' }).click();
  await expect(o.getByText('Received, and the lot is frozen (−0.120 g).', { exact: false })).toBeVisible();
  const [freeze] = await db.select().from(goldLotFreezes).where(and(eq(goldLotFreezes.lotId, lot.lotId), isNull(goldLotFreezes.unfrozenAt)));
  expect(freeze).toMatchObject({ cause: 'WEIGHT_MISMATCH', differenceMg: -120 });
  for (const role of ['OH', 'MD']) {
    expect(await db.select().from(actionItems).where(and(eq(actionItems.dedupeKey, `custody.lotFrozen:${freeze!.id}:${role}`), isNull(actionItems.doneAt))), role).toHaveLength(1);
  }
  await o.goto(`/custody/lots/${lot.lotId}`);
  await expect(o.getByRole('alert').filter({ hasText: 'This lot is frozen: Weight did not match.' })).toBeVisible();
  await expect(o.getByText('Next step: an OH chooses to verify it.')).toBeVisible();

  // 5. Giving the frozen lot is refused (no hand-over until an OH verifies it).
  await o.goto(`/custody/handovers/new?lot=${lot.lotId}`);
  await expect(o.getByText(/This lot is frozen\. An OH must first choose to verify it/)).toBeVisible();
  await expect(o.getByRole('button', { name: 'Start hand-over' })).toHaveCount(0);

  // 6. The OH verifies: designates, weighs it in place, proposes the unfreeze.
  await o.goto(`/custody/freezes/${freeze!.id}`);
  await o.getByRole('button', { name: 'I will verify this lot' }).click();
  await expect(o.getByText('You are verifying this lot.', { exact: false })).toBeVisible();
  await o.getByLabel('Weight on the scale (grams)').fill('10.130');
  await takePhoto(o, 'Your photos of the whole lot', 'verify.png');
  await o.getByRole('button', { name: 'Record the verification weighing' }).click();
  await o.getByRole('button', { name: 'Yes, record it' }).click();
  await expect(o.getByText('Verification weighing recorded.')).toBeVisible();
  await o.getByLabel('What the investigation found').fill('Re-weighed on the branch scale: the counter scale read 120 mg high at intake.');
  await o.getByRole('button', { name: 'Propose the unfreeze' }).click();
  await o.getByRole('button', { name: 'Yes, send it to the MDs' }).click();
  await expect(o.getByText('Sent. An MD (not you) decides.')).toBeVisible();
  // The same OH cannot confirm: no decision controls, only "waiting for an MD".
  await expect(o.getByText('Waiting for an MD to decide.')).toBeVisible();
  await expect(o.getByRole('button', { name: 'Approve and unfreeze' })).toHaveCount(0);

  // 7. An MD (a different person) approves.
  const md = await phoneFor(browser, baseURL!, E2E.md1);
  const m = md.page;
  await m.goto(`/custody/freezes/${freeze!.id}`);
  await m.getByRole('button', { name: 'Approve and unfreeze' }).click();
  await m.getByRole('button', { name: 'Yes, unfreeze it' }).click();
  await expect(m.getByText('Unfrozen. The lot can move again.')).toBeVisible();
  expect((await db.select().from(goldLots).where(eq(goldLots.id, lot.lotId)))[0]).toMatchObject({ frozen: false, location: 'STAFF', holderStaffId: await staffId(E2E.oh) });

  // 8. Movable again: the OH may start a hand-over of it.
  await o.goto(`/custody/handovers/new?lot=${lot.lotId}`);
  await expect(o.getByRole('button', { name: 'Start hand-over' })).toBeVisible();
  // Every gram traceable: 4 events (intake, two hand-overs, verification), the DB position = the trail.
  expect(await db.select().from(custodyEvents).where(eq(custodyEvents.lotId, lot.lotId))).toHaveLength(4);
  expect(await custodyConsistencyViolations(db)).toEqual([]);
  for (const c of [appraiser, locker, oh, md]) await c.ctx.close();
});
