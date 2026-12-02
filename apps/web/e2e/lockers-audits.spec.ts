// Stage 4 · B — lockers and a surprise locker audit end to end, three people on three devices:
// the MD adds two lockers → seeded lots are placed in them → the audit job runs (DAILY, every locker lot sampled, a
// fixed past day so each run gets its own audit) → locker1 starts it on a phone and weighs every sampled lot, one of
// ours 50 mg light (frozen at once) → Compliance countersigns in a second context → the report shows the seed, which
// hashes to the committed seed hash, and the results.
//
// Photos: track A's POST /custody/photos is a contract stub (501) until integration (E); this spec answers that route
// in the browser with a well-formed custody photo key (custodyPhotoS3Key(lotId, scopeId, …)) so the audit flow can be
// driven now. E removes the route mock once the real upload lands.
import { createHash, randomInt, randomUUID } from 'node:crypto';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { and, createDb, custodyLocations, eq, goldLotFreezes, goldLots, lockerAudits, branches, staff } from '@mmgc/db';
import { moveTestGoldLot } from '@mmgc/db/testing';
import { custodyPhotoS3Key } from '@mmgc/domain';
import { E2E_DATABASE_URL, E2E_LOOKUP_KEY } from './env';
import { E2E } from './fixtures';
import { loginAs } from './helpers';
import { STAGE4_TEST_SETTINGS, seedBookedLotAt, seedStage4Settings } from './stage4-seed';

// scheduleAudits derives the seed with the server's lookup key: use the E2E server's.
process.env.APP_LOOKUP_KEY = E2E_LOOKUP_KEY;
const { scheduleAuditsWith } = await import('@mmgc/custody');

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
/** Test values (not MMGC rules): every lot of every locker, a whole-day window, Compliance countersigns. */
const AUDIT_E2E = {
  frequency: 'DAILY', sample: { kind: 'LOTS_PER_LOCKER', value: 1000, minimumLots: 0 }, startWindow: { from: '00:00', to: '23:59' },
  completeWithinHours: 8, secondPersonRoles: ['COMPLIANCE'],
};

/** Answers /custody/photos (a contract stub until E) with a key for the lot and scope the form sent. */
async function mockCustodyPhotos(context: BrowserContext) {
  await context.route('**/custody/photos', async (route) => {
    const body = route.request().postDataBuffer()?.toString('latin1') ?? '';
    const field = (name: string) => new RegExp(`name="${name}"\\r\\n\\r\\n([0-9a-f-]{36})`).exec(body)?.[1];
    const lotId = field('lotId');
    const scopeId = field('scopeId');
    if (!lotId || !scopeId) return route.fulfill({ status: 400, json: { ok: false, message: 'bad photo form' } });
    return route.fulfill({ status: 200, json: { ok: true, key: custodyPhotoS3Key(lotId, scopeId, randomUUID(), 'image/jpeg') } });
  });
}

async function signedIn(browser: Browser, user: (typeof E2E)[keyof typeof E2E], phone = false): Promise<Page> {
  const context = await browser.newContext(phone ? { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true } : { viewport: { width: 1440, height: 900 } });
  await mockCustodyPhotos(context);
  const page = await context.newPage();
  await loginAs(page, user);
  return page;
}

test('lockers and a surprise audit: MD adds lockers, locker1 audits on a phone (one lot 50 mg light → frozen), Compliance countersigns', async ({ browser }) => {
  const { db, pool } = createDb(E2E_DATABASE_URL, { max: 2 });
  const run = randomUUID().replace(/-/g, '').slice(0, 4).toUpperCase();
  const codeA = `EA${run}`;
  const codeB = `EB${run}`;
  try {
    // 1. The MD adds two lockers to the head office.
    const md = await signedIn(browser, E2E.md1);
    await md.goto('/custody/locations');
    await expect(md.getByRole('heading', { level: 1, name: 'Lockers' })).toBeVisible();
    for (const [code, name] of [[codeA, `Audit locker A ${run}`], [codeB, `Audit locker B ${run}`]] as const) {
      await md.getByLabel('Branch').selectOption({ label: 'HO · Head Office' });
      await md.getByLabel('Code', { exact: true }).fill(code);
      await md.getByLabel('Name', { exact: true }).fill(name);
      await md.getByRole('button', { name: 'Add locker' }).click();
      await expect(md.getByText('Locker added.')).toBeVisible();
      await expect(md.getByRole('cell', { name: code })).toBeVisible();
    }

    // 2. Gold in them (received hand-overs to locker1), and the audit rules.
    const light = await seedBookedLotAt(db, { at: 'LOCKER', lockerCode: codeA });
    const ok = await seedBookedLotAt(db, { at: 'LOCKER', lockerCode: codeB });
    const away = await seedBookedLotAt(db, { at: 'LOCKER', lockerCode: codeB });
    const shelved = await seedBookedLotAt(db, { at: 'LOCKER', lockerCode: codeB });
    await seedStage4Settings(db, { 'custody.audit': AUDIT_E2E });

    // The MD opens locker A: the lot is listed with its weight; a locker holding gold cannot be switched off.
    await md.reload();
    await md.getByRole('cell', { name: codeA }).click();
    const panel = md.getByRole('dialog');
    await expect(panel.getByText(light.lotNo)).toBeVisible();
    await expect(panel.getByText(/Move the 1 lot out of this locker/)).toBeVisible();

    // 3. The audit job for a past day of its own (each run its own period); randomness fixed (first day, first minute).
    const day = new Date(Date.UTC(2020 + randomInt(0, 5), randomInt(0, 12), randomInt(1, 28), 0, 0));
    const r = await scheduleAuditsWith(db, day, { randomInt: () => 0, newAuditId: () => randomUUID() });
    expect(r.created).toBeGreaterThanOrEqual(1);
    const [ho] = await db.select().from(branches).where(eq(branches.code, 'HO'));
    const [audit] = await db.select().from(lockerAudits)
      .where(and(eq(lockerAudits.branchId, ho!.id), eq(lockerAudits.periodKey, day.toISOString().slice(0, 10))));
    expect(audit).toBeTruthy();
    // After the audit was planned, one sampled lot is handed to the field runner (decision 1 Dec: it is recorded MOVED).
    const [runner] = await db.select().from(staff).where(eq(staff.mobile, E2E.runner.mobile));
    const [locker1] = await db.select().from(staff).where(eq(staff.mobile, E2E.locker1.mobile));
    await moveTestGoldLot(db, away.lotId, { staffId: runner!.id }, { giverStaffId: locker1!.id });
    // …and another is re-shelved within the branch (locker B → locker A): still here, so it is weighed where it is now.
    const [lockerA] = await db.select().from(custodyLocations).where(and(eq(custodyLocations.branchId, ho!.id), eq(custodyLocations.code, codeA)));
    const [md1] = await db.select().from(staff).where(eq(staff.mobile, E2E.md1.mobile));
    await moveTestGoldLot(db, shelved.lotId, { locationId: lockerA!.id, staffId: md1!.id }, { giverStaffId: locker1!.id });

    // 4. locker1 on a phone: "due by" only, then start → one lot per screen.
    const lk = await signedIn(browser, E2E.locker1, true);
    await lk.goto(`/custody/audits/${audit!.id}`);
    await expect(lk.getByText('The lots to check are shown when the audit is started.')).toBeVisible();
    await expect(lk.getByText(light.lotNo)).toHaveCount(0);
    await lk.getByRole('button', { name: 'Start the audit' }).click();
    await expect(lk.locator('#audit-lot')).toBeVisible();
    // After the last lot the audit waits for its countersign and the runner gives way to the report.
    const allDone = lk.getByText('Every lot is recorded. An OH or Compliance countersigns it on their own phone.');
    for (let guard = 0; guard < 200; guard++) {
      if (await allDone.isVisible()) break;
      const lotNo = (await lk.locator('#audit-lot').textContent())!.trim();
      if (lotNo === away.lotNo) {
        await expect(lk.getByText('This lot has moved since the audit was planned')).toBeVisible();
        await expect(lk.getByText(`Its custody record shows it with ${E2E.runner.name}.`)).toBeVisible();
        await expect(lk.getByLabel('Gross weight on the scale (g)')).toHaveCount(0);
        await lk.getByRole('button', { name: 'Record as moved' }).click();
        await expect(lk.getByText(`Lot ${lotNo} saved as moved since the audit was planned. The OH will check it.`).or(allDone)).toBeVisible();
        continue;
      }
      if (lotNo === shelved.lotNo) {
        // R1: both places — where it was sampled, and where its record puts it now.
        const nowAt = lk.getByTestId('audit-now-at');
        await expect(nowAt.getByText(`Sampled in Audit locker B ${run}`)).toBeVisible();
        await expect(nowAt.getByText(`Now at Audit locker A ${run} (moved after the audit was planned)`)).toBeVisible();
        await expect(lk.getByText(`In Audit locker B ${run}`, { exact: true })).toHaveCount(0);
        await expect(lk.getByText(`Its record puts it at Audit locker A ${run}: look there first.`, { exact: false })).toBeVisible();
      }
      const ref = /gross ([\d,]+\.\d{3}) g/.exec((await lk.getByText(/^Reference: gross/).textContent()) ?? '')![1]!.replace(/,/g, '');
      await lk.getByLabel('Photos of the whole lot').setInputFiles({ name: 'lot.png', mimeType: 'image/png', buffer: PNG });
      await expect(lk.getByText('1 photo taken.')).toBeVisible();
      const weight = lk.getByLabel('Gross weight on the scale (g)');
      if (lotNo === light.lotNo) {
        await weight.fill('10.200'); // 10.200 g − 10.250 g = −50 mg; the tolerance is 0 mg → freeze
        await expect(lk.getByText('−0.050 g — this lot will be frozen')).toBeVisible();
        await lk.getByRole('button', { name: 'Save the weight' }).click();
        await expect(lk.getByText(`Lot ${lotNo} saved: it differs by −0.050 g. The lot is frozen.`).or(allDone)).toBeVisible();
      } else {
        await weight.fill(ref);
        await expect(lk.getByText('±0.000 g — matches the reference')).toBeVisible();
        await lk.getByRole('button', { name: 'Save the weight' }).click();
        await expect(lk.getByText(`Lot ${lotNo} saved: the weight matches.`).or(allDone)).toBeVisible();
      }
    }
    await expect(allDone).toBeVisible();
    await expect(lk.getByRole('listitem').filter({ hasText: light.lotNo }).getByText('Differs — frozen')).toBeVisible();
    const [frozen] = await db.select().from(goldLots).where(eq(goldLots.id, light.lotId));
    expect(frozen).toMatchObject({ frozen: true, location: 'LOCKER', locationId: light.locationId });
    expect((await db.select().from(goldLotFreezes).where(eq(goldLotFreezes.lotId, light.lotId)))[0]).toMatchObject({ cause: 'AUDIT_MISMATCH', differenceMg: -50 });
    expect((await db.select().from(goldLots).where(eq(goldLots.id, ok.lotId)))[0]!.frozen).toBe(false);
    expect((await db.select().from(goldLots).where(eq(goldLots.id, shelved.lotId)))[0]).toMatchObject({ frozen: false, location: 'LOCKER', locationId: lockerA!.id });

    // 5. Compliance countersigns on their own device; the audit completes and the seed is revealed.
    const cp = await signedIn(browser, E2E.compliance);
    await cp.goto(`/custody/audits/${audit!.id}`);
    await cp.getByRole('button', { name: 'Countersign and complete' }).click();
    await cp.getByRole('button', { name: 'Yes, I countersign' }).click();
    await expect(cp.getByText('Completed', { exact: true })).toBeVisible();
    const seed = (await cp.getByTestId('audit-seed').textContent())!.trim();
    expect(seed).toMatch(/^[0-9a-f]{64}$/);
    expect(createHash('sha256').update(seed, 'utf8').digest('hex')).toBe(audit!.seedHash);
    await expect(cp.getByText(audit!.seedHash)).toBeVisible();
    const lightRow = cp.getByRole('listitem').filter({ hasText: light.lotNo });
    await expect(lightRow.getByText('Differs — frozen')).toBeVisible();
    await expect(lightRow.getByText('−0.050 g')).toBeVisible();
    await expect(cp.getByRole('listitem').filter({ hasText: ok.lotNo }).getByText('Matches')).toBeVisible();
    // The moved lot: its own section, where the custody record puts it now; no freeze.
    await expect(cp.getByTestId('audit-moved').getByText(away.lotNo)).toBeVisible();
    await expect(cp.getByTestId('audit-moved').getByText(new RegExp(`^Now with ${E2E.runner.name} · last custody event `))).toBeVisible();
    expect((await db.select().from(goldLots).where(eq(goldLots.id, away.lotId)))[0]!.frozen).toBe(false);
    // The population behind the seed is shown once revealed, and the sample re-derives from it.
    await expect(cp.getByTestId('audit-rederived')).toHaveText('Matches the lots audited');
    await cp.getByText(/^The lots the sample was drawn from/).click();
    await expect(cp.getByTestId('audit-population').getByRole('listitem').filter({ hasText: light.lotNo }).getByText('Sampled', { exact: true })).toBeVisible();
    const xlsx = await cp.request.get(`/custody/audits/${audit!.id}/export`);
    expect(xlsx.status()).toBe(200);
    expect(xlsx.headers()['content-type']).toContain('spreadsheetml');
    const [done] = await db.select().from(lockerAudits).where(eq(lockerAudits.id, audit!.id));
    expect(done).toMatchObject({ status: 'COMPLETED', seed });
    for (const p of [md, lk, cp]) await p.context().close();
  } finally {
    await seedStage4Settings(db, { 'custody.audit': STAGE4_TEST_SETTINGS['custody.audit'] });
    await pool.end();
  }
});
