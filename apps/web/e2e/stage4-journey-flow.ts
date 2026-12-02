// Stage 4 integration (E): the gold-custody journey across every track, each person on their own browser context (their
// own mmgc_device cookie = their own phone). Used by stage4-journey.spec.ts (functional: the lot comes from the real 3a
// booking) and stage4-journey-a11y.spec.ts (every screen size: axe + no sideways scroll on each screen on the way).
//  1. The booked lot is at the HO counter, held by the appraiser (INTAKE).
//  2. The appraiser hands it to locker1, who receives it on a phone (weight + photo): it is in locker J1.
//  3. A surprise audit (fixed seed, one lot per locker) picks it: locker1 weighs it (match), Compliance countersigns.
//  4. locker1 hands it to the runner (location mocked); the runner receives it; goes offline, records a checkpoint and
//     starts the delivery to the B2 locker; back online it syncs. The transit watch (fixed `now`) tells the OH. locker2
//     receives it at the B2 locker; the overdue item closes.
//  5. The position follows each step (total unchanged; in transit while the runner holds it; under its locker).
//  6. locker2 → OH with 120 mg less (tolerance 0) → RECEIVED_FROZEN; giving it again is refused; the OH verifies and
//     proposes; the same OH cannot confirm; an MD confirms; the lot can move again.
//  7. The MD enters an in-transit policy below the gold on the road → the check → the MD's item.
import { randomInt, randomUUID } from 'node:crypto';
import { expect, type Browser, type BrowserContext, type Page } from '@playwright/test';
import {
  actionItems, and, branches, custodyEvents, custodyHandovers, custodyLocations, eq, goldLotFreezes, goldLots, isNull, lockerAudits, staff, type Db,
} from '@mmgc/db';
import { todayIST } from '@mmgc/domain';
import { custodyConsistencyViolations } from '@mmgc/custody/kernel';
import { E2E_LOOKUP_KEY } from './env';
import { E2E, type E2EUser } from './fixtures';
import { loginAs } from './helpers';
import { ensureTodayRate } from './position-insurance-seed';
import { PNG, type ScreenCheck } from './stage3a-journey-flow';
import { STAGE4_TEST_SETTINGS, seedStage4Settings } from './stage4-seed';

// scheduleAudits derives the seed with the server's lookup key: use the E2E server's.
process.env.APP_LOOKUP_KEY = E2E_LOOKUP_KEY;
const { goldPosition, runTransitWatch, scheduleAuditsWith } = await import('@mmgc/custody');

const CHENNAI = { latitude: 13.0827, longitude: 80.2707, accuracy: 20 };
export const PHONE = { width: 390, height: 844 };
/** Test values (not MMGC rules): one lot per locker (our new locker holds only our lot), a whole-day window. */
const AUDIT_JOURNEY = {
  frequency: 'DAILY', sample: { kind: 'LOTS_PER_LOCKER', value: 1, minimumLots: 0 }, startWindow: { from: '00:00', to: '23:59' },
  completeWithinHours: 8, secondPersonRoles: ['COMPLIANCE'],
};

export interface JourneyLot { lotId: string; lotNo: string }
export interface JourneyOptions {
  /** The viewport of the "phone" people (functional: a phone; the a11y matrix: the project's screen size). */
  phone: { width: number; height: number };
  /** The viewport of the desk people. */
  desk: { width: number; height: number };
  /** The lot came from the real booking (3a): its custody.toLocker item is checked too. */
  booked: boolean;
}

interface Person { ctx: BrowserContext; page: Page }

const staffRow = async (db: Db, u: E2EUser) => (await db.select().from(staff).where(eq(staff.mobile, u.mobile)))[0]!;
const lotRow = async (db: Db, id: string) => (await db.select().from(goldLots).where(eq(goldLots.id, id)))[0]!;
const openItems = (db: Db, dedupeKey: string) => db.select().from(actionItems).where(and(eq(actionItems.dedupeKey, dedupeKey), isNull(actionItems.doneAt)));

async function person(browser: Browser, baseURL: string, user: E2EUser, viewport: { width: number; height: number }): Promise<Person> {
  const ctx = await browser.newContext({
    baseURL, viewport, hasTouch: viewport.width < 1024, isMobile: viewport.width < 768, geolocation: CHENNAI, permissions: ['geolocation'],
  });
  const page = await ctx.newPage();
  await loginAs(page, user);
  return { ctx, page };
}

async function takePhoto(page: Page, label: string) {
  await page.getByLabel(label).setInputFiles({ name: 'lot.png', mimeType: 'image/png', buffer: PNG });
  await expect(page.getByText('1 photo taken')).toBeVisible();
}

async function position(db: Db, md: { id: string; branchId: string }) {
  return goldPosition(db, { staffId: md.id, roles: ['MD'], branchId: md.branchId, ip: null }, { asOf: todayIST() });
}

export async function custodyJourney(browser: Browser, baseURL: string, db: Db, lot: JourneyLot, o: JourneyOptions, check: ScreenCheck): Promise<void> {
  const run = randomUUID().replace(/-/g, '').slice(0, 4).toUpperCase();
  const people: Person[] = [];
  const open = async (u: E2EUser, viewport: { width: number; height: number }) => {
    const p = await person(browser, baseURL, u, viewport);
    people.push(p);
    return p.page;
  };
  // The E2E has one OH: the unfreeze exclusion of involved staff is off for this journey (covered by real-DB tests).
  await seedStage4Settings(db, { 'custody.unfreeze': { excludeInvolvedStaff: false, allowReferenceCorrection: true }, 'custody.audit': AUDIT_JOURNEY });
  await ensureTodayRate(db);
  const [ho] = await db.select().from(branches).where(eq(branches.code, 'HO'));
  const [b2] = await db.select().from(branches).where(eq(branches.code, 'B2'));
  const [j1] = await db.insert(custodyLocations).values({ branchId: ho!.id, kind: 'LOCKER', code: `J1${run}`, name: `Journey locker ${run}` }).returning();
  const [j2] = await db.insert(custodyLocations).values({ branchId: b2!.id, kind: 'LOCKER', code: `J2${run}`, name: `Journey B2 locker ${run}` }).returning();
  const md = await staffRow(db, E2E.md1);
  const runnerId = (await staffRow(db, E2E.runner)).id;
  try {
    // 1. At the HO counter, held by the appraiser of record (INTAKE).
    expect(await lotRow(db, lot.lotId)).toMatchObject({ location: 'COUNTER', holderStaffId: (await staffRow(db, E2E.appraiser)).id, frozen: false });
    const [intake] = await db.select().from(custodyEvents).where(and(eq(custodyEvents.lotId, lot.lotId), eq(custodyEvents.seq, 1)));
    expect(intake).toMatchObject({ kind: 'INTAKE' });
    if (o.booked) expect(await openItems(db, `custody.toLocker:${lot.lotId}`)).toHaveLength(1);
    const p0 = await position(db, md);
    const { referenceGrossMg, referenceNetMg } = await lotRow(db, lot.lotId);
    const g = (mg: number) => (mg / 1000).toFixed(3);
    const exact = g(referenceGrossMg);
    const light = g(referenceGrossMg - 120); // 120 mg less than the reference: beyond the 0 mg test tolerance
    const net = `${(referenceNetMg / 1000).toLocaleString('en-IN', { minimumFractionDigits: 3, maximumFractionDigits: 3 })} g`;

    // 2. Counter → locker J1 on two phones.
    const a = await open(E2E.appraiser, o.desk);
    await a.goto(`/custody/handovers/new?lot=${lot.lotId}`);
    await expect(a.getByRole('heading', { level: 1, name: 'Hand over gold' })).toBeVisible();
    await a.getByLabel('Counter or locker', { exact: true }).selectOption({ label: `HO · ${j1!.name}` });
    await a.getByLabel('Who receives it there').selectOption({ label: E2E.locker1.name });
    await check(a, 'start a hand-over');
    await a.getByRole('button', { name: 'Start hand-over' }).click();
    await a.getByRole('button', { name: 'Yes, start it' }).click();
    await a.waitForURL(/\/custody\/handovers\/[0-9a-f-]{36}\?started=1$/);
    const l1 = await open(E2E.locker1, o.phone);
    await l1.goto('/custody');
    await check(l1, 'my hand-overs (to receive)');
    const card = l1.locator('li', { hasText: lot.lotNo }).filter({ has: l1.getByRole('link', { name: /^Receive HO/ }) });
    await card.getByRole('link', { name: /^Receive HO/ }).click();
    await l1.getByLabel('Weight on the scale (grams)').fill(exact);
    await expect(l1.getByText('Difference: 0.000 g · Matches within the tolerance.')).toBeVisible();
    await takePhoto(l1, 'Your photos of the whole lot');
    await check(l1, 'receive gold');
    await l1.getByRole('button', { name: 'Confirm receipt' }).click();
    await l1.getByRole('button', { name: 'Yes, I have it' }).click();
    await expect(l1.getByText(`Received. Lot ${lot.lotNo} is now with you.`)).toBeVisible();
    expect(await lotRow(db, lot.lotId)).toMatchObject({ location: 'LOCKER', locationId: j1!.id, frozen: false });
    // 3a hook: "put it in a locker" closes when the lot leaves the counter.
    expect(await openItems(db, `custody.toLocker:${lot.lotId}`)).toHaveLength(0);
    const p1 = await position(db, md);
    expect(p1.total.netMg).toBe(p0.total.netMg);
    expect(p1.byLocation.find((r) => r.key === `LOCATION:${j1!.id}`)).toMatchObject({ count: 1, netMg: referenceNetMg });

    // 3. A surprise audit for a past day of its own, randomness fixed: our locker's one lot is ours.
    const day = new Date(Date.UTC(2010 + randomInt(0, 5), randomInt(0, 12), randomInt(1, 28), 0, 0));
    await scheduleAuditsWith(db, day, { randomInt: () => 0, newAuditId: () => randomUUID() });
    const [audit] = await db.select().from(lockerAudits).where(and(eq(lockerAudits.branchId, ho!.id), eq(lockerAudits.periodKey, day.toISOString().slice(0, 10))));
    expect(audit).toBeTruthy();
    await l1.goto(`/custody/audits/${audit!.id}`);
    await l1.getByRole('button', { name: 'Start the audit' }).click();
    await expect(l1.locator('#audit-lot')).toBeVisible();
    await check(l1, 'surprise audit: weigh a lot');
    const allDone = l1.getByText('Every lot is recorded. An OH or Compliance countersigns it on their own phone.');
    for (let guard = 0; guard < 100; guard++) {
      if (await allDone.isVisible()) break;
      const lotNo = (await l1.locator('#audit-lot').textContent())!.trim();
      if (await l1.getByText('This lot has moved since the audit was planned').isVisible()) {
        await l1.getByRole('button', { name: 'Record as moved' }).click();
        await expect(l1.getByText(`Lot ${lotNo} saved as moved since the audit was planned. The OH will check it.`).or(allDone)).toBeVisible();
        continue;
      }
      const ref = /gross ([\d,]+\.\d{3}) g/.exec((await l1.getByText(/^Reference: gross/).textContent()) ?? '')![1]!.replace(/,/g, '');
      await takePhoto(l1, 'Photos of the whole lot');
      await l1.getByLabel('Gross weight on the scale (g)').fill(ref);
      await expect(l1.getByText('±0.000 g — matches the reference')).toBeVisible();
      await l1.getByRole('button', { name: 'Save the weight' }).click();
      await expect(l1.getByText(`Lot ${lotNo} saved: the weight matches.`).or(allDone)).toBeVisible();
    }
    await expect(allDone).toBeVisible();
    await expect(l1.getByRole('listitem').filter({ hasText: lot.lotNo }).getByText('Matches')).toBeVisible();
    const cp = await open(E2E.compliance, o.desk);
    await cp.goto(`/custody/audits/${audit!.id}`);
    await cp.getByRole('button', { name: 'Countersign and complete' }).click();
    await cp.getByRole('button', { name: 'Yes, I countersign' }).click();
    await expect(cp.getByText('Completed', { exact: true })).toBeVisible();
    await check(cp, 'surprise audit: report');
    expect(await lotRow(db, lot.lotId)).toMatchObject({ location: 'LOCKER', locationId: j1!.id, frozen: false });

    // 4. locker1 → the runner (a person: the phone's location is recorded).
    await l1.goto(`/custody/lots/${lot.lotId}`);
    await check(l1, 'lot page');
    await l1.getByRole('link', { name: 'Hand over this lot' }).click();
    await l1.getByLabel('To a person').check();
    await l1.getByLabel('Person', { exact: true }).selectOption({ label: `${E2E.runner.name} · Field runner` });
    await expect(l1.getByText(/Location recorded/)).toBeVisible();
    await l1.getByRole('button', { name: 'Start hand-over' }).click();
    await l1.getByRole('button', { name: 'Yes, start it' }).click();
    await l1.waitForURL(/\/custody\/handovers\/[0-9a-f-]{36}\?started=1$/);

    // The runner receives it on /field (online: sent at once).
    const rn = await person(browser, baseURL, E2E.runner, o.phone);
    people.push(rn);
    const r = rn.page;
    await expect(r).toHaveURL(/\/field$/);
    await r.getByRole('button', { name: `Receive lot ${lot.lotNo}` }).click();
    await r.getByLabel('Weight on the scale (gross, in g)').fill(exact);
    await expect(r.getByText('Matches the reference')).toBeVisible();
    await r.getByLabel('Photos of the whole lot').setInputFiles({ name: 'lot.png', mimeType: 'image/png', buffer: PNG });
    await expect(r.getByText('1 photo taken')).toBeVisible();
    await expect(r.getByText(/Location found/)).toBeVisible();
    await check(r, 'field: receive');
    await r.getByRole('button', { name: 'Confirm receipt' }).click();
    await r.getByRole('button', { name: 'Yes, I have received it' }).click();
    await expect(r.getByTestId('field-queued')).toHaveText('Nothing waiting to send');
    await expect.poll(async () => (await lotRow(db, lot.lotId)).holderStaffId).toBe(runnerId);
    expect(await lotRow(db, lot.lotId)).toMatchObject({ location: 'STAFF', frozen: false });
    const p2 = await position(db, md);
    expect(p2.total.netMg).toBe(p0.total.netMg);
    expect(p2.inTransit.netMg).toBe(p1.inTransit.netMg + referenceNetMg);

    // Offline: a checkpoint and the delivery to the B2 locker are saved on the phone, then sent in order.
    await r.reload();
    await expect(r.getByText(lot.lotNo, { exact: true }).first()).toBeVisible();
    await rn.ctx.setOffline(true);
    await expect(r.getByText('No signal', { exact: true })).toBeVisible();
    await r.getByRole('button', { name: 'Checkpoint' }).click();
    await r.getByLabel('Leaving now').check();
    await expect(r.getByText(/Location found/)).toBeVisible();
    await r.getByRole('button', { name: 'Record checkpoint' }).click();
    await expect(r.getByText('Checkpoint saved on this phone.')).toBeVisible();
    await r.getByRole('button', { name: `Deliver lot ${lot.lotNo}` }).click();
    await r.getByLabel(new RegExp(`${j2!.name} \\(${j2!.code}\\)`)).check();
    await expect(r.getByText(/Location found/)).toBeVisible();
    await check(r, 'field: deliver (offline)');
    await r.getByRole('button', { name: 'Start the delivery' }).click();
    await r.getByRole('button', { name: 'Yes, start it' }).click();
    await expect(r.getByTestId('field-queued')).toHaveText('2 steps waiting to send');
    await rn.ctx.setOffline(false);
    await expect(r.getByTestId('field-queued')).toHaveText('Nothing waiting to send');
    const [delivery] = await db.select().from(custodyHandovers)
      .where(and(eq(custodyHandovers.lotId, lot.lotId), eq(custodyHandovers.status, 'PENDING_RECEIPT')));
    expect(delivery).toMatchObject({ toKind: 'LOCATION', toLocationId: j2!.id, fromStaffId: runnerId });
    expect(delivery!.clientActionId).not.toBeNull();

    // 8. Gold on the road past the OH's limit (custody.transitAlert test values: 60 / 120 min): the OH's item.
    await runTransitWatch(db, new Date(Date.now() + 61 * 60_000));
    const overdue = await db.select().from(actionItems)
      .where(and(eq(actionItems.kind, 'custody.transitOverdue'), eq(actionItems.entityId, lot.lotId), isNull(actionItems.doneAt)));
    expect(overdue.map((i) => i.assigneeRole)).toEqual(['OH']);
    const oh = await open(E2E.oh, o.desk);
    await oh.goto('/custody/transit');
    await expect(oh.getByRole('table', { name: 'Gold held by a person on the move' }).getByRole('row', { name: new RegExp(lot.lotNo) })).toBeVisible();
    await check(oh, 'transit board');

    // locker2 receives the delivery at the B2 locker, on their own phone.
    const l2 = await open(E2E.locker2, o.phone);
    await l2.goto(`/custody/handovers/${delivery!.id}`);
    await l2.getByLabel('Weight on the scale (grams)').fill(exact);
    await expect(l2.getByText('Difference: 0.000 g · Matches within the tolerance.')).toBeVisible();
    await takePhoto(l2, 'Your photos of the whole lot');
    await l2.getByRole('button', { name: 'Confirm receipt' }).click();
    await l2.getByRole('button', { name: 'Yes, I have it' }).click();
    await expect(l2.getByText(`Received. Lot ${lot.lotNo} is now with you.`)).toBeVisible();
    expect(await lotRow(db, lot.lotId)).toMatchObject({ location: 'LOCKER', locationId: j2!.id, holderStaffId: (await staffRow(db, E2E.locker2)).id, frozen: false });
    await runTransitWatch(db, new Date());
    expect(await db.select().from(actionItems)
      .where(and(eq(actionItems.kind, 'custody.transitOverdue'), eq(actionItems.entityId, lot.lotId), isNull(actionItems.doneAt)))).toHaveLength(0);
    const p3 = await position(db, md);
    expect(p3.total.netMg).toBe(p0.total.netMg);
    expect(p3.inTransit.netMg).toBe(p1.inTransit.netMg);
    expect(p3.byLocation.find((x) => x.key === `LOCATION:${j2!.id}`)).toMatchObject({ count: 1, netMg: referenceNetMg });
    const mdp = await open(E2E.md1, o.desk);
    await mdp.goto('/custody/position');
    await expect(mdp.getByRole('table', { name: 'Gold held by location' }).getByRole('row', { name: new RegExp(j2!.code) })).toContainText(net);
    await check(mdp, 'gold position');

    // 6. locker2 → the OH, 120 mg light at tolerance 0: received, and frozen in the same step.
    await l2.goto(`/custody/lots/${lot.lotId}`);
    await l2.getByRole('link', { name: 'Hand over this lot' }).click();
    await l2.getByLabel('To a person').check();
    await l2.getByLabel('Person', { exact: true }).selectOption({ label: `${E2E.oh.name} · OH` });
    await expect(l2.getByText(/Location recorded/)).toBeVisible();
    await l2.getByRole('button', { name: 'Start hand-over' }).click();
    await l2.getByRole('button', { name: 'Yes, start it' }).click();
    await l2.waitForURL(/\/custody\/handovers\/([0-9a-f-]{36})\?started=1$/);
    const toOh = /handovers\/([0-9a-f-]{36})/.exec(l2.url())![1]!;
    await oh.goto(`/custody/handovers/${toOh}`);
    await oh.getByLabel('Weight on the scale (grams)').fill(light);
    await expect(oh.getByText('Difference: −0.120 g · Beyond the tolerance: confirming will freeze the lot.')).toBeVisible();
    await takePhoto(oh, 'Your photos of the whole lot');
    await expect(oh.getByText(/Location recorded/)).toBeVisible();
    await oh.getByRole('button', { name: 'Confirm receipt' }).click();
    await oh.getByRole('button', { name: 'Yes, I have it' }).click();
    await expect(oh.getByText('Received, and the lot is frozen (−0.120 g).', { exact: false })).toBeVisible();
    const [freeze] = await db.select().from(goldLotFreezes).where(and(eq(goldLotFreezes.lotId, lot.lotId), isNull(goldLotFreezes.unfrozenAt)));
    expect(freeze).toMatchObject({ cause: 'WEIGHT_MISMATCH', differenceMg: -120 });
    for (const role of ['OH', 'MD']) expect(await openItems(db, `custody.lotFrozen:${freeze!.id}:${role}`), role).toHaveLength(1);
    expect((await position(db, md)).frozen.count).toBe((p3.frozen.count) + 1);
    // Giving it again is refused.
    await oh.goto(`/custody/handovers/new?lot=${lot.lotId}`);
    await expect(oh.getByText(/This lot is frozen\. An OH must first choose to verify it/)).toBeVisible();
    await expect(oh.getByRole('button', { name: 'Start hand-over' })).toHaveCount(0);
    // The OH verifies (designates, weighs it in place) and proposes; the same OH cannot confirm.
    await oh.goto(`/custody/freezes/${freeze!.id}`);
    await check(oh, 'frozen lot');
    await oh.getByRole('button', { name: 'I will verify this lot' }).click();
    await expect(oh.getByText('You are verifying this lot.', { exact: false })).toBeVisible();
    await oh.getByLabel('Weight on the scale (grams)').fill(light);
    await takePhoto(oh, 'Your photos of the whole lot');
    await oh.getByRole('button', { name: 'Record the verification weighing' }).click();
    await oh.getByRole('button', { name: 'Yes, record it' }).click();
    await expect(oh.getByText('Verification weighing recorded.')).toBeVisible();
    await oh.getByLabel('What the investigation found').fill('Re-weighed on the branch scale: the OH desk scale read 120 mg low.');
    await oh.getByRole('button', { name: 'Propose the unfreeze' }).click();
    await oh.getByRole('button', { name: 'Yes, send it to the MDs' }).click();
    await expect(oh.getByText('Sent. An MD (not you) decides.')).toBeVisible();
    await expect(oh.getByText('Waiting for an MD to decide.')).toBeVisible();
    await expect(oh.getByRole('button', { name: 'Approve and unfreeze' })).toHaveCount(0);
    // An MD (a different person) confirms: the lot moves again.
    await mdp.goto(`/custody/freezes/${freeze!.id}`);
    await check(mdp, 'frozen lot: MD decides');
    await mdp.getByRole('button', { name: 'Approve and unfreeze' }).click();
    await mdp.getByRole('button', { name: 'Yes, unfreeze it' }).click();
    await expect(mdp.getByText('Unfrozen. The lot can move again.')).toBeVisible();
    expect(await lotRow(db, lot.lotId)).toMatchObject({ frozen: false, location: 'STAFF', holderStaffId: (await staffRow(db, E2E.oh)).id });
    for (const role of ['OH', 'MD']) expect(await openItems(db, `custody.lotFrozen:${freeze!.id}:${role}`), role).toHaveLength(0);
    await oh.goto(`/custody/handovers/new?lot=${lot.lotId}`);
    await expect(oh.getByRole('button', { name: 'Start hand-over' })).toBeVisible();

    // 7. The MD enters an in-transit policy far below the gold on the road (the OH holds the lot) → the check → the item.
    await mdp.goto('/custody/insurance');
    await mdp.getByRole('link', { name: 'Add a policy' }).click();
    const panel = mdp.getByRole('dialog');
    await panel.getByLabel('Insurer').fill('New India Assurance');
    await panel.getByLabel('Policy number').fill(`E2E-TR-${run}`);
    await panel.getByLabel('Cover (₹)').fill('1000');
    await panel.getByLabel('Gold in transit (held by a runner)').check();
    await panel.getByLabel('Valid from').fill('2026-01-01');
    await panel.getByLabel('Valid to').fill('2030-12-31');
    await panel.getByRole('button', { name: 'Save' }).click();
    await expect(panel.getByText('Policy saved.')).toBeVisible();
    await mdp.keyboard.press('Escape');
    await mdp.getByRole('button', { name: 'Run the check now' }).click();
    await expect(mdp.getByText(/The check ran\./)).toBeVisible();
    await check(mdp, 'insurance');
    await mdp.goto('/');
    await expect(mdp.getByRole('link', { name: /Gold held is above the insurance cover \(Gold in transit \(all branches\)\)/ })).toBeVisible();
    await check(mdp, 'home: my actions and the gold position card');

    // Every gram traceable: intake, counter → J1, audit weigh, J1 → runner, runner → J2, J2 → OH, verification.
    const events = await db.select().from(custodyEvents).where(eq(custodyEvents.lotId, lot.lotId));
    expect(events.map((e) => e.kind).sort()).toEqual(['AUDIT_WEIGH', 'HANDOVER', 'HANDOVER', 'HANDOVER', 'HANDOVER', 'INTAKE', 'VERIFICATION_WEIGH']);
    expect((await position(db, md)).total.netMg).toBe(p0.total.netMg);
    expect(await custodyConsistencyViolations(db)).toEqual([]);
  } finally {
    for (const p of people) await p.ctx.close().catch(() => undefined);
    await seedStage4Settings(db, { 'custody.unfreeze': STAGE4_TEST_SETTINGS['custody.unfreeze'], 'custody.audit': STAGE4_TEST_SETTINGS['custody.audit'] });
  }
}

