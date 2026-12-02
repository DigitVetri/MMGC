import AxeBuilder from '@axe-core/playwright';
import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import {
  and, branches, concerns, createDb, customers, desc, eq, importBatches, isNull, lockerAudits, loans, sessions, staff, type Db,
} from '@mmgc/db';
import { custodyPhotoS3Key } from '@mmgc/domain';
import type { Actor } from '@mmgc/platform';
import { E2E_DATABASE_URL, E2E_LOOKUP_KEY } from './env';
import { E2E } from './fixtures';
import { seedBookedLotAt, seedStage4Settings } from './stage4-seed';

/**
 * Stage 4 · B: the lockers, audit and imported-gold screens with real content — h1, no serious / critical axe
 * violations, no sideways scroll — light and dark, on every viewport project: the locker panel with its lots, the audit
 * list, a completed audit's report (MD), the phone-first runner (locker1, on the device its session signed in with) and
 * the imported-gold register panel (locker1).
 */
process.env.APP_LOOKUP_KEY = E2E_LOOKUP_KEY;
const custody = await import('@mmgc/custody');

const AUDIT = {
  frequency: 'DAILY', sample: { kind: 'LOTS_PER_LOCKER', value: 1000, minimumLots: 0 }, startWindow: { from: '00:00', to: '23:59' },
  completeWithinHours: 8, secondPersonRoles: ['COMPLIANCE'],
};
const ids = { lockerId: '', completedId: '', runningId: '', loanId: '' };

const staffActor = async (db: Db, mobile: string, roles: Actor['roles'], deviceId: string): Promise<Actor> => {
  const [s] = await db.select().from(staff).where(eq(staff.mobile, mobile));
  return { staffId: s!.id, roles, branchId: s!.branchId, ip: null, deviceId };
};
/** Past days of their own (each project run resets the database; the two audits are five days apart). */
const BASE_DAY = Date.UTC(2021 + randomInt(0, 4), randomInt(0, 12), randomInt(1, 20), 0, 0);
const pastDay = (offsetDays: number) => new Date(BASE_DAY + offsetDays * 86_400_000);

async function auditFor(db: Db, day: Date): Promise<string> {
  await custody.scheduleAuditsWith(db, day, { randomInt: () => 0, newAuditId: () => randomUUID() });
  const [ho] = await db.select().from(branches).where(eq(branches.code, 'HO'));
  const [a] = await db.select().from(lockerAudits).where(and(eq(lockerAudits.branchId, ho!.id), eq(lockerAudits.periodKey, day.toISOString().slice(0, 10))));
  return a!.id;
}

test.beforeAll(async () => {
  const { db, pool } = createDb(E2E_DATABASE_URL, { max: 2 });
  try {
    await seedStage4Settings(db, { 'custody.audit': AUDIT });
    const lot = await seedBookedLotAt(db, { at: 'LOCKER', lockerCode: `AY${randomInt(100, 999)}` });
    await seedBookedLotAt(db, { at: 'LOCKER', lockerCode: `AZ${randomInt(100, 999)}` });
    ids.lockerId = lot.locationId!;
    // A completed audit (service calls as the people would make them, each on their own made-up device).
    ids.completedId = await auditFor(db, pastDay(0));
    const auditor = await staffActor(db, E2E.locker1.mobile, ['LOCKER'], 'a11y-device-locker1-0001');
    const second = await staffActor(db, E2E.compliance.mobile, ['COMPLIANCE'], 'a11y-device-compliance-01');
    const started = await custody.startAudit(db, auditor, { auditId: ids.completedId });
    for (const [n, item] of (started.items ?? []).entries()) {
      await custody.weighAuditLot(db, auditor, {
        auditItemId: item.id, weighedGrossGrams: n === 0 ? '10.200' : '10.250', photoKeys: [custodyPhotoS3Key(item.lotId, item.id, randomUUID(), 'image/jpeg')],
      });
    }
    await custody.countersignAudit(db, second, { auditId: ids.completedId });
    await custody.completeAudit(db, second, { auditId: ids.completedId });
    // An audit in progress, started by locker1 on the device of the session the matrix signs in with.
    ids.runningId = await auditFor(db, pastDay(5));
    const [l1] = await db.select().from(staff).where(eq(staff.mobile, E2E.locker1.mobile));
    const [sess] = await db.select().from(sessions).where(and(eq(sessions.staffId, l1!.id), isNull(sessions.revokedAt))).orderBy(desc(sessions.createdAt)).limit(1);
    await custody.startAudit(db, { ...auditor, deviceId: sess!.deviceId }, { auditId: ids.runningId });
    // An imported open gold loan with no lot (Q14), for the register panel.
    const [ho] = await db.select().from(branches).where(eq(branches.code, 'HO'));
    const [grc] = await db.select().from(concerns).where(eq(concerns.code, 'GRC'));
    const [md] = await db.select().from(staff).where(eq(staff.mobile, E2E.md1.mobile));
    const [c] = await db.insert(customers).values({ cid: `CID${randomInt(10_000_000, 99_999_999)}`, branchId: ho!.id, fullName: 'Imported A11y', nameNormalised: 'imported a11y' }).returning();
    const [b] = await db.insert(importBatches).values({
      fileName: 'a11y.xlsx', fileSha256: randomBytes(32).toString('hex'), s3Key: 'imports/a11y', mime: 'application/octet-stream', sizeBytes: 1, status: 'COMMITTED',
      uploadedBy: md!.id, acceptedBy: md!.id, acceptedAt: new Date(), committedBy: md!.id, committedAt: new Date(),
    }).returning();
    const [loan] = await db.insert(loans).values({
      customerId: c!.id, concernId: grc!.id, type: 'GOLD', subHead: `GRC A${randomInt(10_000, 99_999)}`, principalPaise: 100_000n, source: 'IMPORT', importBatchId: b!.id,
    }).returning();
    ids.loanId = loan!.id;
  } finally {
    await pool.end();
  }
});

async function check(page: Page, path: string, h1: string) {
  await page.goto(path);
  await expect(page.getByRole('heading', { level: 1, name: h1 })).toBeVisible();
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  expect(r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${v.id} ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(' | ')}`)).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
}

for (const theme of ['light', 'dark'] as const) {
  test.describe(`track B screens, ${theme} mode (viewing MD)`, () => {
    test.beforeEach(async ({ context, baseURL }) => { await context.addCookies([{ name: 'theme', value: theme, url: baseURL! }]); });
    test('the locker panel with its lots', async ({ page }) => {
      await check(page, `/custody/locations?open=${ids.lockerId}`, 'Lockers');
      await expect(page.getByRole('dialog').getByText(/reference gross/)).toBeVisible();
    });
    test('the audit list', async ({ page }) => check(page, '/custody/audits', 'Locker audits'));
    test('a completed audit\'s report', async ({ page }) => {
      await check(page, `/custody/audits/${ids.completedId}`, 'Locker audit');
      await expect(page.getByTestId('audit-seed')).toHaveText(/^[0-9a-f]{64}$/);
    });
  });
  test.describe(`track B screens, ${theme} mode (locker1)`, () => {
    test.use({ storageState: 'e2e/.auth/locker1.json' });
    test.beforeEach(async ({ context, baseURL }) => { await context.addCookies([{ name: 'theme', value: theme, url: baseURL! }]); });
    test('the audit runner (one lot per screen)', async ({ page }) => {
      await check(page, `/custody/audits/${ids.runningId}`, 'Locker audit');
      await expect(page.getByLabel('Gross weight on the scale (g)')).toBeVisible();
    });
    test('the imported-gold register panel', async ({ page }) => {
      await check(page, `/custody/opening?open=${ids.loanId}`, 'Imported gold');
      await expect(page.getByRole('dialog').getByRole('button', { name: 'Register the gold' })).toBeVisible();
    });
  });
}
