// Stage 4 track C journey (functional project; the runner on a phone-sized context with a mocked location, the OH on a
// laptop): the runner works without a signal — a checkpoint and a delivery are saved on the phone and sent in order
// when the signal returns; an offline receipt of a hand-over cancelled meanwhile becomes a conflict (never applied):
// the OH is told, the lot is frozen (custody.syncConflict on) and the OH records what was found on the transit board;
// gold on the road past the OH's limit raises the OH's item (the watch run with a fixed `now`).
//
// Until integration (E), track A's startHandover / receiveHandover and POST /custody/photos are contract stubs:
//  - this spec answers /custody/photos in the browser (context.route) with a key for the lot and hand-over the phone
//    sent — E removes `mockCustodyPhotos` once A's route is merged;
//  - the delivery step needs A's startHandover: while it is a stub, the step stays queued ("could not be sent now"),
//    which is what the phone must do when the server cannot apply a step; once A has landed (A_LANDED) the spec checks
//    that the delivery hand-over exists. E extends it: locker2 receives it on A's screen → the lot is at the B2 locker.
import { randomInt, randomUUID } from 'node:crypto';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import {
  actionItems, and, createDb, custodyHandovers, custodyLocations, custodyOfflineActions, custodyTransitPings, eq, goldLotFreezes, goldLots, isNull, staff,
  type Db,
} from '@mmgc/db';
import { runTransitWatch, startHandover } from '@mmgc/custody';
import { custodyConsistencyViolations } from '@mmgc/custody/kernel';
import { custodyPhotoS3Key } from '@mmgc/domain';
import { E2E_DATABASE_URL } from './env';
import { E2E } from './fixtures';
import { loginAs } from './helpers';
import { seedBookedLotAt, seedStage4Settings } from './stage4-seed';

const CHENNAI = { latitude: 13.0827, longitude: 80.2707, accuracy: 20 };
// A 1×1 JPEG (the receiver's photo of the whole lot).
const JPEG = Buffer.from(
  '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////2wBDAf//////////////////////////////////////////////////////////////////////////////////////wAARCAABAAEDASIAAhEBAxEB/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/xAAUAQEAAAAAAAAAAAAAAAAAAAAA/8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAwDAQACEQMRAD8AKp//2Q==',
  'base64',
);

let db: Db;
let end: () => Promise<void>;
let A_LANDED = false;

test.beforeAll(async () => {
  const c = createDb(E2E_DATABASE_URL, { max: 2 });
  db = c.db;
  end = () => c.pool.end();
  await seedStage4Settings(db);
  // Track A's service is a stub until integration: probe it once (a stub throws "not implemented: s4-a").
  A_LANDED = await startHandover({} as never, {} as never, {}).then(() => true, (e: unknown) => !String(e).includes('not implemented'));
});
test.afterAll(async () => {
  expect(await custodyConsistencyViolations(db)).toEqual([]);
  await end();
});

const staffId = async (mobile: string) => (await db.select({ id: staff.id }).from(staff).where(eq(staff.mobile, mobile)))[0]!.id;

/** The runner's own phone: a phone-sized touch context with location allowed and a fixed position. */
async function runnerPhone(browser: Browser): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, geolocation: CHENNAI, permissions: ['geolocation'],
  });
  const page = await context.newPage();
  await loginAs(page, E2E.runner);
  await expect(page).toHaveURL(/\/field$/);
  return { context, page };
}

/** Answers /custody/photos (a contract stub until E) with the key A's route will make for this lot and hand-over. */
async function mockCustodyPhotos(context: BrowserContext) {
  await context.route('**/custody/photos', async (route) => {
    const body = route.request().postDataBuffer()?.toString('latin1') ?? '';
    const field = (name: string) => new RegExp(`name="${name}"\\r\\n\\r\\n([^\\r]+)`).exec(body)?.[1] ?? '';
    await route.fulfill({ json: { ok: true, key: custodyPhotoS3Key(field('lotId'), field('scopeId'), randomUUID(), 'image/jpeg') } });
  });
}

const queued = (page: Page) => page.getByTestId('field-queued');

test('offline: a checkpoint and a delivery are saved on the phone and sent in order when the signal comes back', async ({ browser }) => {
  const lot = await seedBookedLotAt(db, { at: 'STAFF', holderMobile: E2E.runner.mobile });
  // The B2 locker the runner delivers to (branch to branch).
  const target = await seedBookedLotAt(db, { at: 'LOCKER', branch: 'B2', lockerCode: 'FLD1' });
  const [locker] = await db.select().from(custodyLocations).where(eq(custodyLocations.id, target.locationId!));
  const { context, page } = await runnerPhone(browser);
  try {
    await expect(page.getByRole('heading', { level: 1, name: 'My runs' })).toBeVisible();
    await expect(page.getByText(lot.lotNo, { exact: true })).toBeVisible();

    // No signal.
    await context.setOffline(true);
    await expect(page.getByText('No signal', { exact: true })).toBeVisible();

    // 1. A checkpoint: "Leaving now", with the phone's location.
    await page.getByRole('button', { name: 'Checkpoint' }).click();
    await page.getByLabel('Leaving now').check();
    await expect(page.getByText(/Location found/)).toBeVisible();
    await page.getByRole('button', { name: 'Record checkpoint' }).click();
    await expect(page.getByText('Checkpoint saved on this phone.')).toBeVisible();
    await expect(queued(page)).toHaveText('1 step waiting to send');

    // 2. Start the delivery to the B2 locker (two-step confirm).
    await page.getByRole('button', { name: `Deliver lot ${lot.lotNo}` }).click();
    await page.getByLabel(new RegExp(`${locker!.name} \\(${locker!.code}\\)`)).check();
    await expect(page.getByText(/Location found/)).toBeVisible();
    await page.getByRole('button', { name: 'Start the delivery' }).click();
    await page.getByRole('button', { name: 'Yes, start it' }).click();
    await expect(page.getByText(`Delivery of lot ${lot.lotNo} saved on this phone.`, { exact: false })).toBeVisible();
    await expect(queued(page)).toHaveText('2 steps waiting to send');
    await expect(page.getByText('Delivery started on this phone — waiting to send')).toBeVisible();
    // Nothing reached the server while offline.
    expect(await db.select().from(custodyTransitPings).where(eq(custodyTransitPings.staffId, await staffId(E2E.runner.mobile)))
      .then((rows) => rows.filter((r) => r.lotIds.includes(lot.lotId)))).toHaveLength(0);

    // Signal back → sent in the order done.
    await context.setOffline(false);
    await expect(page.getByText('Signal', { exact: true })).toBeVisible();
    await expect.poll(async () => (await db.select().from(custodyTransitPings).where(eq(custodyTransitPings.offline, true)))
      .filter((p) => p.lotIds.includes(lot.lotId)).length).toBe(1);
    const [ping] = (await db.select().from(custodyTransitPings).where(eq(custodyTransitPings.offline, true))).filter((p) => p.lotIds.includes(lot.lotId));
    expect(ping).toMatchObject({ kind: 'DEPARTED', geoStatus: 'OK' });
    expect(ping!.deviceRecordedAt!.getTime()).toBeLessThanOrEqual(ping!.createdAt.getTime() + 60_000);
    const [cp] = await db.select().from(custodyOfflineActions).where(eq(custodyOfflineActions.id, ping!.offlineActionId!));
    expect(cp).toMatchObject({ kind: 'CHECKPOINT', result: 'APPLIED' });

    if (A_LANDED) {
      await expect(queued(page)).toHaveText('Nothing waiting to send');
      const [h] = await db.select().from(custodyHandovers)
        .where(and(eq(custodyHandovers.lotId, lot.lotId), eq(custodyHandovers.status, 'PENDING_RECEIPT')));
      expect(h).toMatchObject({ toKind: 'LOCATION', toLocationId: locker!.id, fromStaffId: await staffId(E2E.runner.mobile) });
      expect(h!.clientActionId).not.toBeNull();
    } else {
      // Track A's startHandover is still a stub: the delivery is kept on the phone, never lost or half-applied.
      await expect(queued(page)).toHaveText('1 step waiting to send');
      await expect(page.getByText(/could not be sent now/)).toBeVisible();
      expect(await db.select().from(custodyHandovers)
        .where(and(eq(custodyHandovers.lotId, lot.lotId), eq(custodyHandovers.status, 'PENDING_RECEIPT')))).toHaveLength(0);
    }
  } finally {
    await context.close();
  }
});

test('conflict: an offline receipt of a hand-over cancelled meanwhile is never applied — the OH is told, the lot frozen, the OH notes it', async ({ browser }) => {
  // A lot in locker1's HO locker, handed to the runner (started by locker1 on their own phone).
  const lot = await seedBookedLotAt(db, { at: 'LOCKER', lockerCode: 'FLD2' });
  const locker1 = await staffId(E2E.locker1.mobile);
  const runner = await staffId(E2E.runner.mobile);
  const [h] = await db.insert(custodyHandovers).values({
    ref: `HO${randomInt(10_000_000, 99_999_999)}`, lotId: lot.lotId, purpose: 'TRANSFER', fromKind: 'LOCATION', fromLocationId: lot.locationId, fromStaffId: locker1,
    toKind: 'STAFF', toStaffId: runner, giverDeviceId: `e2e-locker1-device-${randomUUID().slice(0, 8)}`,
    referenceGrossMg: lot.referenceGrossMg, referenceNetMg: lot.referenceNetMg, startGeoStatus: 'NOT_REQUIRED',
  }).returning();

  const { context, page } = await runnerPhone(browser);
  await mockCustodyPhotos(context);
  try {
    const card = page.getByRole('listitem').filter({ hasText: lot.lotNo });
    await expect(card.getByText(h!.ref)).toBeVisible();
    await context.setOffline(true);
    await page.getByRole('button', { name: `Receive lot ${lot.lotNo}` }).click();
    await page.getByLabel('Weight on the scale (gross, in g)').fill('10.250');
    await expect(page.getByText('Matches the reference')).toBeVisible();
    await page.getByLabel('Photos of the whole lot').setInputFiles({ name: 'lot.jpg', mimeType: 'image/jpeg', buffer: JPEG });
    await expect(page.getByText('1 photo taken')).toBeVisible();
    await expect(page.getByText(/Location found/)).toBeVisible();
    await page.getByRole('button', { name: 'Confirm receipt' }).click();
    await page.getByRole('button', { name: 'Yes, I have received it' }).click();
    await expect(page.getByText(`Receipt of lot ${lot.lotNo} saved on this phone.`)).toBeVisible();
    await expect(page.getByText('Received on this phone — waiting to send')).toBeVisible();

    // Meanwhile locker1 cancels the hand-over (the gold never left, say).
    await db.update(custodyHandovers).set({ status: 'CANCELLED', cancelledBy: locker1, cancelledAt: new Date(), cancelReason: 'Runner did not come' })
      .where(eq(custodyHandovers.id, h!.id));

    await context.setOffline(false);
    await expect(page.getByText('Conflict — sent to the OH')).toBeVisible();
    await expect(page.getByText('The hand-over was cancelled before your receipt reached the server.')).toBeVisible();
    await expect(queued(page)).toHaveText('Nothing waiting to send');
  } finally {
    await context.close();
  }
  // Recorded, never applied: the lot is still in the locker, frozen (custody.syncConflict { freezeLot: true }).
  const [row] = await db.select().from(custodyOfflineActions).where(eq(custodyOfflineActions.resultingHandoverId, h!.id));
  expect(row).toMatchObject({ kind: 'RECEIVE_HANDOVER', result: 'CONFLICT', conflictReason: 'HANDOVER_CANCELLED' });
  expect((await db.select().from(goldLots).where(eq(goldLots.id, lot.lotId)))[0]).toMatchObject({ location: 'LOCKER', frozen: true });
  expect(await db.select().from(goldLotFreezes).where(and(eq(goldLotFreezes.lotId, lot.lotId), isNull(goldLotFreezes.unfrozenAt))))
    .toMatchObject([{ cause: 'SYNC_CONFLICT', offlineActionId: row!.id }]);

  // The OH: the item in My actions, the conflict on the transit board; records what was found (two steps).
  const oh = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  try {
    const page = await oh.newPage();
    await loginAs(page, E2E.oh);
    await expect(page.getByRole('link', { name: new RegExp(`Lot ${lot.lotNo}: an offline action did not match`) })).toBeVisible();
    await page.goto('/custody/transit');
    const conflict = page.locator('#sync-conflicts').getByRole('listitem').filter({ hasText: lot.lotNo });
    await expect(conflict.getByText('Lot frozen')).toBeVisible();
    await expect(conflict.getByText('Receipt recorded offline')).toBeVisible();
    await conflict.getByLabel('What you found').fill('Locker1 cancelled; the gold stayed in the locker. Checked and weighed.');
    await conflict.getByRole('button', { name: `Record what was found for lot ${lot.lotNo}` }).click();
    await conflict.getByRole('button', { name: 'Yes, record it' }).click();
    await expect(page.getByText('Recorded. The conflict is closed.')).toBeVisible();
  } finally {
    await oh.close();
  }
  expect(await db.select().from(actionItems)
    .where(and(eq(actionItems.dedupeKey, `custody.syncConflict:${row!.id}`), isNull(actionItems.doneAt)))).toHaveLength(0);
  // Still frozen: an unfreeze is the OH + MD's (track A), never the sync's.
  expect((await db.select().from(goldLots).where(eq(goldLots.id, lot.lotId)))[0]!.frozen).toBe(true);
});

test('transit overdue: gold on the road past the OH\'s limit raises the OH\'s item (the watch at a fixed time); the board shows it', async ({ browser }) => {
  const lot = await seedBookedLotAt(db, { at: 'STAFF', holderMobile: E2E.runner.mobile });
  // custody.transitAlert test values: OH after 60 min, MDs after 120 min. 61 minutes later: the OH only.
  await runTransitWatch(db, new Date(Date.now() + 61 * 60_000));
  const items = await db.select().from(actionItems)
    .where(and(eq(actionItems.kind, 'custody.transitOverdue'), eq(actionItems.entityId, lot.lotId), isNull(actionItems.doneAt)));
  expect(items.map((i) => i.assigneeRole)).toEqual(['OH']);
  const oh = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  try {
    const page = await oh.newPage();
    await loginAs(page, E2E.oh);
    await expect(page.getByRole('link', { name: new RegExp(`Lot ${lot.lotNo} has been on the road too long`) })).toBeVisible();
    await page.goto('/custody/transit');
    await expect(page.getByRole('heading', { level: 1, name: 'Gold in transit' })).toBeVisible();
    await expect(page.getByText('Alerts: the OH after 60 minutes, the MDs after 120 minutes on the road.')).toBeVisible();
    const row = page.getByRole('table', { name: 'Gold held by a person on the move' }).getByRole('row', { name: new RegExp(lot.lotNo) });
    await expect(row).toContainText(E2E.runner.name);
    await expect(row).toContainText('10.000 g');
  } finally {
    await oh.close();
  }
});
