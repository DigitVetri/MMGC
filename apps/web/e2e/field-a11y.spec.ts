// Stage 4 track C: the runner's screens and the transit board on every viewport project, light and dark — no serious or
// critical axe violations, no sideways scrolling, 44 px targets on phones, the board as cards on phones. Seeded: a lot
// the runner carries, a hand-over waiting for the runner, gold on the road, and an open sync conflict.
import AxeBuilder from '@axe-core/playwright';
import { randomInt, randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { createDb, custodyHandovers, eq, staff, type Db } from '@mmgc/db';
import { syncFieldActions } from '@mmgc/custody';
import { custodyPhotoS3Key } from '@mmgc/domain';
import type { Actor } from '@mmgc/platform';
import { E2E_DATABASE_URL } from './env';
import { E2E } from './fixtures';
import { seedBookedLotAt, seedStage4Settings, type SeededLot } from './stage4-seed';

let db: Db;
let end: () => Promise<void>;
let carried: SeededLot;
let toReceive: SeededLot;

/** A hand-over from locker1's locker to the runner, PENDING_RECEIPT (what locker1 starts on track A's screen). */
async function pendingToRunner(lot: SeededLot): Promise<string> {
  const [locker1] = await db.select().from(staff).where(eq(staff.mobile, E2E.locker1.mobile));
  const [runner] = await db.select().from(staff).where(eq(staff.mobile, E2E.runner.mobile));
  const [h] = await db.insert(custodyHandovers).values({
    ref: `HO${randomInt(10_000_000, 99_999_999)}`, lotId: lot.lotId, purpose: 'TRANSFER', fromKind: 'LOCATION', fromLocationId: lot.locationId,
    fromStaffId: locker1!.id, toKind: 'STAFF', toStaffId: runner!.id, giverDeviceId: `e2e-locker1-device-${randomUUID().slice(0, 8)}`,
    referenceGrossMg: lot.referenceGrossMg, referenceNetMg: lot.referenceNetMg,
  }).returning({ id: custodyHandovers.id });
  return h!.id;
}

test.beforeAll(async () => {
  const c = createDb(E2E_DATABASE_URL, { max: 2 });
  db = c.db;
  end = () => c.pool.end();
  await seedStage4Settings(db);
  carried = await seedBookedLotAt(db, { at: 'STAFF', holderMobile: E2E.runner.mobile });
  toReceive = await seedBookedLotAt(db, { at: 'LOCKER', lockerCode: 'FA11' });
  await pendingToRunner(toReceive);
  // An open sync conflict for the board: a receipt of a hand-over cancelled before it reached the server.
  const conflicted = await seedBookedLotAt(db, { at: 'LOCKER', lockerCode: 'FA12' });
  const h = await pendingToRunner(conflicted);
  const [locker1] = await db.select().from(staff).where(eq(staff.mobile, E2E.locker1.mobile));
  await db.update(custodyHandovers).set({ status: 'CANCELLED', cancelledBy: locker1!.id, cancelledAt: new Date(), cancelReason: 'Seeded for the a11y matrix' })
    .where(eq(custodyHandovers.id, h));
  const [runner] = await db.select().from(staff).where(eq(staff.mobile, E2E.runner.mobile));
  const actor: Actor = { staffId: runner!.id, roles: ['FIELD_RUNNER'], branchId: runner!.branchId, ip: null, deviceId: `e2e-runner-device-${randomUUID().slice(0, 8)}` };
  await syncFieldActions(db, actor, {
    actions: [{
      id: randomUUID(), kind: 'RECEIVE_HANDOVER', deviceRecordedAt: new Date().toISOString(), staffId: runner!.id,
      payload: {
        handoverId: h, weighedGrossGrams: '10.250', photoKeys: [custodyPhotoS3Key(conflicted.lotId, h, randomUUID(), 'image/jpeg')],
        geo: { status: 'OK', lat: 13.08, lng: 80.27, accuracyM: 10 },
      },
    }],
  });
});
test.afterAll(async () => { await end(); });

async function seriousViolations(page: Page) {
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  return r.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id}: ${v.help} (${v.nodes.length}) ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(' | ')}`);
}
const noSideways = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);

for (const theme of ['light', 'dark'] as const) {
  test.describe(`track C, ${theme} mode, the runner`, () => {
    test.use({ storageState: 'e2e/.auth/runner.json' });
    test.beforeEach(async ({ context, baseURL }) => { await context.addCookies([{ name: 'theme', value: theme, url: baseURL! }]); });

    test('My runs: home, receive, deliver and checkpoint views', async ({ page, viewport }) => {
      await page.goto('/field');
      await expect(page.getByRole('heading', { level: 1, name: 'My runs' })).toBeVisible();
      await expect(page.getByText(carried.lotNo, { exact: true })).toBeVisible();
      await expect(page.getByText(toReceive.lotNo, { exact: true })).toBeVisible();
      expect(await seriousViolations(page)).toEqual([]);
      await noSideways(page);
      if (viewport!.width < 640) {
        for (const name of [`Receive lot ${toReceive.lotNo}`, `Deliver lot ${carried.lotNo}`, 'Checkpoint']) {
          const box = await page.getByRole('button', { name }).boundingBox();
          expect(box!.height, name).toBeGreaterThanOrEqual(44);
        }
      }

      await page.getByRole('button', { name: `Receive lot ${toReceive.lotNo}` }).click();
      await expect(page.getByRole('heading', { name: `Receive lot ${toReceive.lotNo}` })).toBeVisible();
      await page.getByLabel('Weight on the scale (gross, in g)').fill('10.130');
      await expect(page.getByText('0.120 g lighter than the reference')).toBeVisible();
      await expect(page.getByText(/Beyond the tolerance/)).toBeVisible();
      // No location permission in this context: the reason field (the MD's rule allows it with a reason).
      await expect(page.getByLabel('Why is there no location?')).toBeVisible();
      expect(await seriousViolations(page)).toEqual([]);
      await noSideways(page);
      await page.getByRole('button', { name: 'Back' }).click();

      await page.getByRole('button', { name: `Deliver lot ${carried.lotNo}` }).click();
      await expect(page.getByRole('heading', { name: `Deliver lot ${carried.lotNo}` })).toBeVisible();
      expect(await seriousViolations(page)).toEqual([]);
      await noSideways(page);
      await page.getByRole('button', { name: 'Back' }).click();

      await page.getByRole('button', { name: 'Checkpoint' }).click();
      await expect(page.getByRole('heading', { name: 'Checkpoint' })).toBeVisible();
      expect(await seriousViolations(page)).toEqual([]);
      await noSideways(page);
    });
  });

  test.describe(`track C, ${theme} mode, the transit board (MD)`, () => {
    test.beforeEach(async ({ context, baseURL }) => { await context.addCookies([{ name: 'theme', value: theme, url: baseURL! }]); });

    test('gold on the road (table, cards on phones) and the open sync conflicts', async ({ page, viewport }) => {
      await page.goto('/custody/transit');
      await expect(page.getByRole('heading', { level: 1, name: 'Gold in transit' })).toBeVisible();
      const table = page.getByRole('table', { name: 'Gold held by a person on the move' });
      await expect(table.getByRole('row', { name: new RegExp(carried.lotNo) })).toBeVisible();
      if (viewport!.width < 640) await expect(table.locator('thead')).toBeHidden();
      else await expect(table.locator('thead')).toBeVisible();
      await expect(page.locator('#sync-conflicts').getByText('Receipt recorded offline').first()).toBeVisible();
      expect(await seriousViolations(page)).toEqual([]);
      await noSideways(page);
    });

    test('the settings section for runners and transit', async ({ page }) => {
      await page.goto('/admin/settings');
      const section = page.getByRole('region', { name: 'Runners and transit' });
      await expect(section.getByRole('form', { name: 'When gold in transit is escalated' })).toBeVisible();
      await expect(section.getByRole('form', { name: 'When a runner\'s phone has no location' })).toBeVisible();
      await expect(section.getByRole('form', { name: 'When an offline step conflicts' })).toBeVisible();
      expect(await seriousViolations(page)).toEqual([]);
      await noSideways(page);
    });
  });
}
