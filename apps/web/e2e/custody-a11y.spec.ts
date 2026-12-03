import { randomUUID } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { branches, createDb, custodyLocations, eq, staff, staffRoles, type Db } from '@mmgc/db';
import { designateVerification, proposeUnfreeze, receiveHandover, startHandover, weighForVerification } from '@mmgc/custody';
import { custodyPhotoS3Key, type Role } from '@mmgc/domain';
import type { Actor } from '@mmgc/platform';
import { E2E_DATABASE_URL } from './env';
import { E2E, type E2EUser } from './fixtures';
import { seedBookedLotAt, seedStage4Settings } from './stage4-seed';

/**
 * Stage 4 · A — the custody screens with real data on every viewport (light and dark): no serious / critical axe
 * violations, no sideways scroll, one h1. Data is made through track A's services (the same rules as the screens):
 * a lot in Locker L1, a hand-over waiting for the OH (seen by its giver and by the MD), a hand-over waiting for locker1
 * (its receive form), and a frozen lot with a verification weighing and an unfreeze proposal (the MD's decide form).
 */
const HERE = { status: 'OK' as const, lat: 13.0827, lng: 80.2707, accuracyM: 12 };
const NO_GEO = { status: 'NOT_REQUIRED' as const };

async function actorOf(db: Db, u: E2EUser): Promise<Actor & { deviceId: string }> {
  const [s] = await db.select().from(staff).where(eq(staff.mobile, u.mobile));
  const roles = (await db.select().from(staffRoles).where(eq(staffRoles.staffId, s!.id))).map((r) => r.role as Role);
  // A device id of its own (not any browser's), so the signed-in viewers count as other phones.
  return { staffId: s!.id, roles, branchId: s!.branchId, ip: null, deviceId: `a11y-${u.mobile}-${randomUUID().slice(0, 8)}` };
}
const photo = (lotId: string, scope: string) => [custodyPhotoS3Key(lotId, scope, randomUUID(), 'image/png')];

interface World { lotInLocker: string; pendingToOh: string; pendingToLocker1: string; frozenLot: string; freezeId: string; }
let w: World;

test.beforeAll(async () => {
  const { db, pool } = createDb(E2E_DATABASE_URL, { max: 2 });
  try {
    // One OH in the E2E cast: it received the freezing hand-over and also proposes (the exclusion is a real-DB test).
    await seedStage4Settings(db, { 'custody.unfreeze': { excludeInvolvedStaff: false, allowReferenceCorrection: true } });
    const [ho] = await db.select().from(branches).where(eq(branches.code, 'HO'));
    await db.insert(custodyLocations).values({ branchId: ho!.id, kind: 'LOCKER', code: 'L1', name: 'Locker L1' }).onConflictDoNothing();
    const [locker1, oh, appraiser] = [await actorOf(db, E2E.locker1), await actorOf(db, E2E.oh), await actorOf(db, E2E.appraiser)];
    const inLocker = await seedBookedLotAt(db, { at: 'LOCKER' });
    const toOh = await seedBookedLotAt(db, { at: 'LOCKER' });
    const h1 = await startHandover(db, locker1, { lotId: toOh.lotId, purpose: 'TRANSFER', to: { kind: 'STAFF', staffId: oh.staffId }, geo: HERE });
    const atCounter = await seedBookedLotAt(db, { at: 'COUNTER' });
    const h2 = await startHandover(db, appraiser, {
      lotId: atCounter.lotId, purpose: 'TRANSFER', to: { kind: 'LOCATION', locationId: inLocker.locationId, staffId: locker1.staffId }, geo: NO_GEO,
    });
    const frozen = await seedBookedLotAt(db, { at: 'LOCKER' });
    const h3 = await startHandover(db, locker1, { lotId: frozen.lotId, purpose: 'TRANSFER', to: { kind: 'STAFF', staffId: oh.staffId }, geo: HERE });
    const r = await receiveHandover(db, oh, { handoverId: h3.handoverId, weighedGrossGrams: '10.130', photoKeys: photo(frozen.lotId, h3.handoverId), geo: HERE });
    await designateVerification(db, oh, { freezeId: r.freezeId });
    const v = await weighForVerification(db, oh, { freezeId: r.freezeId, weighedGrossGrams: '10.130', photoKeys: photo(frozen.lotId, r.freezeId!), geo: NO_GEO });
    await proposeUnfreeze(db, oh, { freezeId: r.freezeId, investigationNote: 'Re-weighed on the branch scale; the intake scale read high.', verificationEventId: v.eventId });
    await seedStage4Settings(db); // restore the test values
    w = { lotInLocker: inLocker.lotId, pendingToOh: h1.handoverId, pendingToLocker1: h2.handoverId, frozenLot: frozen.lotId, freezeId: r.freezeId! };
  } finally {
    await pool.end();
  }
});

async function seriousViolations(page: Page) {
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  return r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id}: ${v.help} (${v.nodes.length}) ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(' | ')}`);
}

async function check(page: Page, path: string, expectText: RegExp) {
  await page.goto(path);
  await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
  await expect(page.getByText(expectText).first()).toBeVisible();
  const sideways = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(sideways, 'no sideways scroll').toBeLessThanOrEqual(1);
  expect(await seriousViolations(page)).toEqual([]);
}

for (const theme of ['light', 'dark'] as const) {
  test.describe(`custody screens with data, ${theme}`, () => {
    test.beforeEach(async ({ context, baseURL }) => {
      await context.addCookies([{ name: 'theme', value: theme, url: baseURL! }]);
    });
    test('MD: home, a frozen lot (banner, timeline, photos), the freeze page with the decide form, a pending hand-over', async ({ page }) => {
      await check(page, '/custody', /Frozen lots/);
      await check(page, `/custody/lots/${w.frozenLot}`, /This lot is frozen/);
      await check(page, `/custody/freezes/${w.freezeId}`, /Approve and unfreeze/);
      await check(page, `/custody/handovers/${w.pendingToOh}`, /Waiting to be received/);
    });
    test.describe('as locker1', () => {
      test.use({ storageState: 'e2e/.auth/locker1.json' });
      test('the receive form, the giver\'s cancel form, the start form, the lot page', async ({ page }) => {
        await check(page, `/custody/handovers/${w.pendingToLocker1}`, /Weight on the scale/);
        await check(page, `/custody/handovers/${w.pendingToOh}`, /Cancel this hand-over/);
        await check(page, `/custody/handovers/new?lot=${w.lotInLocker}`, /Where does the gold go/);
        await check(page, `/custody/lots/${w.lotInLocker}`, /Custody record/);
        await check(page, '/custody', /To receive/);
      });
    });
  });
}
