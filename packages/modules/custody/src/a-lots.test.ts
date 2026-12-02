// Stage 4 · A — reads and the rest of A against a real database: the lot page and its timeline, branch / runner
// scope, lot search (POST), the photo upload scopes and the one serving locator, the hand-over watch (worked examples
// with a fixed `now`), and the screens' read models.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { randomInt, randomUUID } from 'node:crypto';
import {
  actionItems, and, appraisals, auditLog, branches, concerns, createDb, custodyHandovers, custodyLocations, customers, desc, eq, goldLots, isNull, jewels, loans,
  settings, staff,
} from '@mmgc/db';
import { createTestDb, insertTestGoldLot, insertTestScheme, type TestDb } from '@mmgc/db/testing';
import { custodyPhotoS3Key, isCustodyPhotoKey } from '@mmgc/domain';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError, newDeviceId, type Actor } from '@mmgc/platform';
import { makeStaff, seedBranch, seedConcern } from '@mmgc/platform/testing';
import { custodyConsistencyViolations } from './core';
import { decideUnfreeze, flagLot, proposeUnfreeze, weighForVerification } from './freeze';
import { cancelHandover, receiveHandover, startHandover } from './handover';
import { counterDueAt, runHandoverWatch } from './handover-watch';
import { getFreezePage, getHandoverView, getLotPage, handoverStartOptions, listFrozenLots, lotPhotoSets } from './lots';
import { getCustodyFile, uploadCustodyPhoto } from './photos';
import { findLots } from './search';
import { lotAtCounter, setTolerance, setupCustodyWorld, startedAuditItem, type CustodyWorld, type Person } from './test-support/world';

let t: TestDb;
let w: CustodyWorld;
let b2: { id: string; locker: string; counter: string; person: Person; ops: Person };
const NO_GEO = { status: 'NOT_REQUIRED' as const };
const HERE = { status: 'OK' as const, lat: 13.08, lng: 80.27, accuracyM: 10 };
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 10, 0, 0, 0, 10, 8, 6, 0, 0, 0, 0, 0, 0, 0]);

async function saveSetting(db: TestDb, key: string, value: unknown) {
  const rows = await db.db.select({ v: settings.version }).from(settings).where(eq(settings.key, key));
  await db.db.insert(settings).values({ key, version: Math.max(0, ...rows.map((r) => r.v)) + 1, value });
}
async function inBranch(db: TestDb, branchId: string, roles: Person['actor']['roles']): Promise<Person> {
  const s = await makeStaff(db.db, { roles: [...roles] });
  await db.db.update(staff).set({ branchId }).where(eq(staff.id, s.id));
  return { id: s.id, actor: { ...s.actor, branchId, deviceId: newDeviceId() } };
}
const photo = (lotId: string, scopeId: string) => custodyPhotoS3Key(lotId, scopeId, randomUUID(), 'image/jpeg');
const openItems = (db: TestDb, dedupeKey: string) => db.db.select().from(actionItems).where(and(eq(actionItems.dedupeKey, dedupeKey), isNull(actionItems.doneAt)));

/** A customer's booked gold loan (NATIVE, as the E2E seed builds it) whose lot is at the counter. */
async function customerLot(name: string) {
  const grc = await seedConcern(t.db);
  const scheme = await insertTestScheme(t.db, grc.id);
  const [c] = await t.db.insert(customers).values({ cid: `CID${randomInt(10_000_000, 99_999_999)}`, branchId: w.branchId, fullName: name, nameNormalised: name.toLowerCase() }).returning();
  const [a] = await t.db.insert(appraisals).values({ customerId: c!.id, branchId: w.branchId, appraiserStaffId: w.appraiser.id }).returning();
  const [j] = await t.db.insert(jewels).values({
    appraisalId: a!.id, lineNo: 1, description: 'Rope chain', category: 'CHAIN', grossMg: 10_250, stoneMg: 250, netMg: 10_000, testedPurityPpt: 916,
    purityPpt: 916, testMethod: 'XRF', createdBy: w.appraiser.id, photoKeys: [`vault/appraisals/${a!.id}/jewels/j1/1.png`, `vault/appraisals/${a!.id}/jewels/j1/2.png`],
  }).returning();
  await t.db.update(appraisals).set({ status: 'COMPLETED', completedAt: new Date(), rateDate: '2026-11-28', valuation: {}, eligibility: {}, totalNetMg: 10_000, metalValuePaise: 7_200_000n })
    .where(eq(appraisals.id, a!.id));
  await t.db.update(appraisals).set({ status: 'USED' }).where(eq(appraisals.id, a!.id));
  const subHead = `GRC A${randomInt(10_000, 99_999)}`;
  let loanId = '';
  const lot = await insertTestGoldLot(t.db, {
    lotNo: `LOT${randomInt(100_000_000, 999_999_999)}`, ownerKind: 'LOAN', customerId: c!.id, branchId: w.branchId, referenceGrossMg: 10_250, referenceNetMg: 10_000,
    referencePhotoKeys: [`vault/gold-lots/${randomUUID()}/reference/1.jpg`], createdBy: w.appraiser.id,
  }, {
    holderStaffId: w.appraiser.id,
    alsoInTx: async (tx, l) => {
      const [loan] = await tx.insert(loans).values({
        customerId: c!.id, concernId: grc.id, type: 'GOLD', subHead, principalPaise: 5_000_000n, source: 'NATIVE', loanDate: '2026-11-28', ...scheme,
        appraisalId: a!.id, goldLotId: l.id, createdBy: w.appraiser.id,
      }).returning();
      loanId = loan!.id;
    },
  });
  await t.db.update(jewels).set({ goldLotId: lot.id }).where(eq(jewels.id, j!.id));
  return { lot, loanId, subHead, cid: c!.cid, jewelId: j!.id };
}

beforeAll(async () => {
  t = await createTestDb();
  w = await setupCustodyWorld(t.db);
  await setTolerance(t.db, 0);
  await saveSetting(t, 'custody.runnerLocation', { whenUnavailable: 'REFUSE' });
  await saveSetting(t, 'custody.unfreeze', { excludeInvolvedStaff: true, allowReferenceCorrection: true });
  const br = await seedBranch(t.db, 'B2');
  const [counter] = await t.db.select().from(custodyLocations).where(and(eq(custodyLocations.branchId, br.id), eq(custodyLocations.kind, 'COUNTER')));
  const [locker] = await t.db.insert(custodyLocations).values({ branchId: br.id, kind: 'LOCKER', code: `LB${randomInt(1000, 9999)}`, name: 'B2 locker' }).returning();
  b2 = { id: br.id, counter: counter!.id, locker: locker!.id, person: await inBranch(t, br.id, ['LOCKER']), ops: await inBranch(t, br.id, ['OPERATIONS']) };
});
afterAll(async () => { await t.drop(); });

describe('getLotPage and the scope of custody.view', () => {
  it('place, holder, reference, loan, open hand-over and the timeline (newest first); frozen banner data', async () => {
    const c = await customerLot('Meena Kumari');
    const h = await startHandover(t.db, w.appraiser.actor, { lotId: c.lot.id, purpose: 'TRANSFER', to: { kind: 'LOCATION', locationId: w.locker1Id, staffId: w.locker1.id }, geo: NO_GEO });
    let page = await getLotPage(t.db, w.locker1.actor, c.lot.id);
    expect(page.lot).toMatchObject({ lotNo: c.lot.lotNo, location: 'COUNTER', locationName: 'Counter', holderName: expect.any(String), referenceGrossMg: 10_250, loanSubHead: c.subHead, referencePhotoCount: 1 });
    expect(page.openHandover).toMatchObject({ id: h.handoverId, ref: h.ref });
    expect(page.loan).toEqual({ id: c.loanId, subHead: c.subHead });
    expect(JSON.stringify(page)).not.toContain('Meena');
    await receiveHandover(t.db, w.locker1.actor, { handoverId: h.handoverId, weighedGrossGrams: '10.200', photoKeys: [photo(c.lot.id, h.handoverId)], geo: NO_GEO });
    page = await getLotPage(t.db, w.oh.actor, c.lot.id);
    expect(page.lot).toMatchObject({ location: 'LOCKER', locationName: 'Locker 1', frozen: true, lastEventSeq: 2 });
    expect(page.openFreeze).toMatchObject({ cause: 'WEIGHT_MISMATCH', differenceMg: -50, designatedOhName: null });
    expect(page.timeline.map((e) => `${e.kind}:${e.detail}`)).toEqual(['FREEZE:WEIGHT_MISMATCH', 'EVENT:HANDOVER', 'HANDOVER_STARTED:TRANSFER', 'EVENT:INTAKE']);
    expect(page.timeline[1]).toMatchObject({ differenceMg: -50, photoCount: 1 });
  });

  it('branch scope: another branch\'s staff do not see it (NotFound) until it is at their locker or on its way to them; a runner sees only theirs', async () => {
    const lot = await lotAtCounter(t.db, w);
    await expect(getLotPage(t.db, b2.person.actor, lot.id)).rejects.toBeInstanceOf(NotFoundError);
    await expect(getLotPage(t.db, w.runner.actor, lot.id)).rejects.toBeInstanceOf(NotFoundError);
    expect((await getLotPage(t.db, w.md.actor, lot.id)).lot.id).toBe(lot.id); // all-branch role
    // To the runner (on its way to them → visible), then across to B2's locker.
    const toRunner = await startHandover(t.db, w.appraiser.actor, { lotId: lot.id, purpose: 'TRANSFER', to: { kind: 'STAFF', staffId: w.runner.id }, geo: HERE });
    expect((await getLotPage(t.db, w.runner.actor, lot.id)).lot.id).toBe(lot.id);
    await receiveHandover(t.db, w.runner.actor, { handoverId: toRunner.handoverId, weighedGrossGrams: '10.250', photoKeys: [photo(lot.id, toRunner.handoverId)], geo: HERE });
    // A locker person of the lot's branch cannot give it to B2's counter directly (gold changes branch only with a person).
    const other = await lotAtCounter(t.db, w);
    await expect(startHandover(t.db, w.appraiser.actor, { lotId: other.id, purpose: 'TRANSFER', to: { kind: 'LOCATION', locationId: b2.locker, staffId: b2.person.id }, geo: NO_GEO }))
      .rejects.toThrow(/only with a person carrying it/);
    const toB2 = await startHandover(t.db, w.runner.actor, { lotId: lot.id, purpose: 'TRANSFER', to: { kind: 'LOCATION', locationId: b2.locker, staffId: null, role: 'LOCKER' }, geo: HERE });
    expect((await getLotPage(t.db, b2.person.actor, lot.id)).lot.id).toBe(lot.id); // on its way to their role at their locker
    await receiveHandover(t.db, b2.person.actor, { handoverId: toB2.handoverId, weighedGrossGrams: '10.250', photoKeys: [photo(lot.id, toB2.handoverId)], geo: HERE });
    expect((await getLotPage(t.db, b2.ops.actor, lot.id)).lot).toMatchObject({ location: 'LOCKER', locationName: 'B2 locker' }); // at their branch's locker
    await expect(getLotPage(t.db, w.runner.actor, lot.id)).rejects.toBeInstanceOf(NotFoundError); // delivered: no longer theirs
    await expect(getLotPage(t.db, w.locker1.actor, 'not-a-uuid')).rejects.toBeInstanceOf(NotFoundError);
    expect(await custodyConsistencyViolations(t.db)).toEqual([]);
  });
});

describe('findLots (POST)', () => {
  it('by lot number, loan sub-head, CID or name; customer details only for customers.view; branch-scoped; at most 50', async () => {
    const c = await customerLot('Sundari Ammal');
    const banker = (await makeStaff(t.db, { roles: ['BANKER'] })).actor; // custody.view without customers.view
    const byNo = await findLots(t.db, banker, { query: c.lot.lotNo });
    expect(byNo.map((r) => r.id)).toEqual([c.lot.id]);
    expect(byNo[0]).toMatchObject({ customerCid: null, customerName: null, loanSubHead: c.subHead });
    // Final review minor 8: without customers.view, a name or CID never matches (it would say whose lot it is).
    expect(await findLots(t.db, banker, { query: 'sundari' })).toEqual([]);
    expect(await findLots(t.db, banker, { query: c.cid })).toEqual([]);
    expect((await findLots(t.db, w.locker1.actor, { query: c.subHead })).map((r) => r.id)).toEqual([c.lot.id]);
    expect((await findLots(t.db, w.locker1.actor, { query: c.cid })).map((r) => r.id)).toEqual([c.lot.id]);
    expect((await findLots(t.db, w.locker1.actor, { query: 'sundari amm' })).map((r) => r.id)).toEqual([c.lot.id]);
    expect((await findLots(t.db, w.locker1.actor, { query: c.cid }))[0]).toMatchObject({ customerCid: c.cid, customerName: 'Sundari Ammal' });
    expect(await findLots(t.db, b2.person.actor, { query: c.lot.lotNo })).toEqual([]);
    expect(await findLots(t.db, w.runner.actor, { query: c.lot.lotNo })).toEqual([]);
    await expect(findLots(t.db, w.locker1.actor, { query: 'x' })).rejects.toBeInstanceOf(ValidationError);
    expect(await findLots(t.db, w.md.actor, { query: '%_' })).toEqual([]); // LIKE wildcards are literal
    expect((await findLots(t.db, w.md.actor, { query: 'LOT' })).length).toBeLessThanOrEqual(50);
  });
});

describe('uploadCustodyPhoto (scopes) and getCustodyFile (the one locator)', () => {
  const s3Puts: { key: string; body: Uint8Array }[] = [];
  const s3 = { send: vi.fn(async (cmd: { input: { Key: string; Body: Uint8Array } }) => { s3Puts.push({ key: cmd.input.Key, body: cmd.input.Body }); return {}; }) } as unknown as Parameters<typeof uploadCustodyPhoto>[1];
  const up = (actor: Actor, lotId: string, scopeId: string, bytes = PNG) => uploadCustodyPhoto(t.db, s3, actor, { lotId, scopeId, file: { bytes, mime: 'image/png' } });

  it('the receiver of a pending hand-over; never the giver, another person, or after receipt; exact key; storage before the audit row', async () => {
    const lot = await lotAtCounter(t.db, w);
    const h = await startHandover(t.db, w.appraiser.actor, { lotId: lot.id, purpose: 'TRANSFER', to: { kind: 'LOCATION', locationId: w.locker1Id, staffId: w.locker1.id }, geo: NO_GEO });
    const { key } = await up(w.locker1.actor, lot.id, h.handoverId);
    expect(isCustodyPhotoKey(lot.id, h.handoverId, key)).toBe(true);
    expect(key).toMatch(/\.png$/);
    expect(s3Puts.at(-1)!.key).toBe(key);
    const [a] = await t.db.select().from(auditLog).orderBy(desc(auditLog.seq)).limit(1);
    expect(a).toMatchObject({ action: 'custody.photo_uploaded', entityId: lot.id });
    expect(a!.after).toMatchObject({ scope: 'HANDOVER_RECEIPT', key });
    await expect(up(w.appraiser.actor, lot.id, h.handoverId)).rejects.toThrow(); // the giver (no receive role) / never the giver
    await expect(up(w.locker2.actor, lot.id, h.handoverId)).rejects.toBeInstanceOf(ForbiddenError);
    const other = await lotAtCounter(t.db, w);
    await expect(up(w.locker1.actor, other.id, h.handoverId)).rejects.toBeInstanceOf(NotFoundError);
    await receiveHandover(t.db, w.locker1.actor, { handoverId: h.handoverId, weighedGrossGrams: '10.250', photoKeys: [key], geo: NO_GEO });
    await expect(up(w.locker1.actor, lot.id, h.handoverId)).rejects.toBeInstanceOf(ConflictError);
  });

  it('refuses non-images, empty or over-large files, and unreadable pictures; removes camera metadata', async () => {
    const lot = await lotAtCounter(t.db, w);
    const scope = randomUUID();
    await expect(up(w.appraiser.actor, lot.id, scope, new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 1, 2]))).rejects.toThrow(/JPEG, PNG or WebP/);
    await expect(up(w.appraiser.actor, lot.id, scope, new Uint8Array())).rejects.toThrow(/10 MB/);
    await expect(up(w.appraiser.actor, lot.id, scope, new Uint8Array(10 * 1024 * 1024 + 1))).rejects.toThrow(/10 MB/);
    await expect(up(w.appraiser.actor, lot.id, scope, new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]))).rejects.toThrow(/cannot be used/);
    const exif = [...Buffer.from('Exif\0\0GPS-LAT-11.0168-LON-76.9558')];
    const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 0x00, exif.length + 2, ...exif, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x10, 0x00, 0x10, 0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01, 0xff, 0xda, 0x00, 0x02, 0x11, 0x22, 0xff, 0xd9]);
    const { key } = await up(w.appraiser.actor, lot.id, scope, JPEG);
    expect(key).toMatch(/\.jpg$/);
    expect(Buffer.from(s3Puts.find((p) => p.key === key)!.body).includes('GPS-LAT')).toBe(false);
    await expect(uploadCustodyPhoto(t.db, s3, w.appraiser.actor, { lotId: 'x', scopeId: scope, file: { bytes: PNG, mime: 'image/png' } })).rejects.toBeInstanceOf(ValidationError);
  });

  it('a new hand-over (giver: give at the lot\'s place; a runner only for what they carry), a flag (the lot), a freeze (OH), an audit item (its auditor)', async () => {
    const lot = await lotAtCounter(t.db, w);
    const giverScope = randomUUID();
    await up(w.appraiser.actor, lot.id, giverScope);
    await expect(up(w.runner.actor, lot.id, giverScope)).rejects.toBeInstanceOf(NotFoundError);
    await expect(up(w.compliance.actor, lot.id, giverScope)).rejects.toBeInstanceOf(ForbiddenError);
    expect((await up(w.compliance.actor, lot.id, lot.id)).key).toContain(`/custody/${lot.id}/`); // flag photos (freeze.flag)
    const f = await flagLot(t.db, w.locker1.actor, { lotId: lot.id, note: 'Pouch torn' });
    await expect(up(w.locker1.actor, lot.id, f.freezeId)).rejects.toBeInstanceOf(ForbiddenError);
    expect((await up(w.oh.actor, lot.id, f.freezeId)).key).toContain(`/custody/${f.freezeId}/`);
    // Audit item (track B's scope): only its auditor while the audit is in progress.
    const inLocker = await lotAtCounter(t.db, w);
    const h = await startHandover(t.db, w.appraiser.actor, { lotId: inLocker.id, purpose: 'TRANSFER', to: { kind: 'LOCATION', locationId: w.locker1Id, staffId: w.locker1.id }, geo: NO_GEO });
    await receiveHandover(t.db, w.locker1.actor, { handoverId: h.handoverId, weighedGrossGrams: '10.250', photoKeys: [photo(inLocker.id, h.handoverId)], geo: NO_GEO });
    const item = await startedAuditItem(t.db, w, inLocker.id, w.locker2);
    expect((await up(w.locker2.actor, inLocker.id, item)).key).toContain(`/custody/${item}/`);
    await expect(up(w.locker1.actor, inLocker.id, item)).rejects.toBeInstanceOf(NotFoundError);
  });

  it('an opening registration (track B): a planned lot id that is not a lot yet, for an imported open gold loan without one', async () => {
    const c = await customerLot('Opening Case');
    const planned = randomUUID();
    // A NATIVE loan (and a loan that has its lot) is refused; an existing lot id as the "planned" id is refused.
    await expect(up(w.locker1.actor, planned, c.loanId)).rejects.toBeInstanceOf(NotFoundError);
    await expect(up(w.locker1.actor, c.lot.id, c.loanId)).rejects.toBeInstanceOf(ConflictError);
  });

  it('getCustodyFile: the lot\'s reference photos, an event\'s, a hand-over\'s giver photos, a jewel\'s; nothing of another lot; scope; index', async () => {
    const c = await customerLot('Photo Case');
    const scope = randomUUID();
    const giver = [photo(c.lot.id, scope)];
    const h = await startHandover(t.db, w.appraiser.actor, { lotId: c.lot.id, purpose: 'TRANSFER', to: { kind: 'LOCATION', locationId: w.locker1Id, staffId: w.locker1.id }, geo: NO_GEO, giverPhotoKeys: giver });
    const keys = [photo(c.lot.id, h.handoverId), photo(c.lot.id, h.handoverId)];
    const r = await receiveHandover(t.db, w.locker1.actor, { handoverId: h.handoverId, weighedGrossGrams: '10.250', photoKeys: keys, geo: NO_GEO });
    const ref = (eventId: string, index: number) => ({ kind: 'custodyPhoto' as const, lotId: c.lot.id, eventId, index });
    expect(await getCustodyFile(t.db, w.locker1.actor, ref(r.eventId, 2))).toEqual({ s3Key: keys[1], mime: 'image/jpeg', fileName: `${c.lot.lotNo}-2.jpg` });
    expect((await getCustodyFile(t.db, w.locker1.actor, ref(c.lot.id, 1))).s3Key).toBe(c.lot.referencePhotoKeys[0]);
    expect((await getCustodyFile(t.db, w.locker1.actor, ref(h.handoverId, 1))).s3Key).toBe(giver[0]);
    expect((await getCustodyFile(t.db, w.locker1.actor, ref(c.jewelId, 2))).s3Key).toMatch(/jewels\/j1\/2\.png$/);
    await expect(getCustodyFile(t.db, w.locker1.actor, ref(r.eventId, 3))).rejects.toBeInstanceOf(NotFoundError);
    await expect(getCustodyFile(t.db, w.locker1.actor, ref(r.eventId, 0))).rejects.toBeInstanceOf(NotFoundError);
    const other = await lotAtCounter(t.db, w);
    await expect(getCustodyFile(t.db, w.locker1.actor, { kind: 'custodyPhoto', lotId: other.id, eventId: r.eventId, index: 1 })).rejects.toBeInstanceOf(NotFoundError);
    await expect(getCustodyFile(t.db, b2.person.actor, ref(r.eventId, 1))).rejects.toBeInstanceOf(NotFoundError);
    await expect(getCustodyFile(t.db, w.locker1.actor, ref('../../x', 1))).rejects.toBeInstanceOf(NotFoundError);
    const sets = await lotPhotoSets(t.db, w.locker1.actor, c.lot.id);
    expect(sets).toEqual([
      { sourceId: c.lot.id, kind: 'REFERENCE', count: 1, jewel: null },
      { sourceId: c.jewelId, kind: 'JEWEL', count: 2, jewel: { lineNo: 1, description: 'Rope chain', purityPpt: 916, grossMg: 10_250, netMg: 10_000 } },
    ]);
  });

  it('getCustodyFile: an unfreeze proposal\'s reference photos and the corrected lot\'s new reference photos', async () => {
    const lot = await lotAtCounter(t.db, w);
    const a = await startHandover(t.db, w.appraiser.actor, { lotId: lot.id, purpose: 'TRANSFER', to: { kind: 'STAFF', staffId: w.oh.id }, geo: HERE });
    const r = await receiveHandover(t.db, w.oh.actor, { handoverId: a.handoverId, weighedGrossGrams: '10.130', photoKeys: [photo(lot.id, a.handoverId)], geo: HERE });
    const vw = await weighForVerification(t.db, w.oh.actor, { freezeId: r.freezeId, weighedGrossGrams: '10.130', photoKeys: [photo(lot.id, r.freezeId!)], geo: NO_GEO });
    const newRef = [photo(lot.id, r.freezeId!)];
    const p = await proposeUnfreeze(t.db, w.oh2.actor, { freezeId: r.freezeId, investigationNote: 'Intake scale read high.', verificationEventId: vw.eventId,
      referenceCorrection: { grossGrams: '10.130', netGrams: '9.880', photoKeys: newRef, reason: 'Scale' } });
    expect((await getCustodyFile(t.db, w.md.actor, { kind: 'custodyPhoto', lotId: lot.id, eventId: p.requestId, index: 1 })).s3Key).toBe(newRef[0]);
    await decideUnfreeze(t.db, w.md.actor, { requestId: p.requestId, decision: 'APPROVE', note: 'Calibration report seen' });
    expect((await getCustodyFile(t.db, w.md.actor, { kind: 'custodyPhoto', lotId: lot.id, eventId: lot.id, index: 1 })).s3Key).toBe(newRef[0]);
    const page = await getLotPage(t.db, w.md.actor, lot.id);
    const change = page.timeline.find((e) => e.kind === 'CHANGE')!;
    expect(change).toMatchObject({ detail: 'REFERENCE_CORRECTION', differenceMg: -120, photoCount: 1 });
    expect((await getCustodyFile(t.db, w.md.actor, { kind: 'custodyPhoto', lotId: lot.id, eventId: change.eventId!, index: 1 })).s3Key).toBe(newRef[0]);
    expect(page.timeline.map((e) => e.kind)).toContain('UNFREEZE');
  });
});

describe('runHandoverWatch (fixed now; worked examples)', () => {
  // Worked examples, counterDueAt (IST = UTC + 5:30):
  //   WITHIN_MINUTES 60, arrived 10:00 IST (04:30Z) → due 11:00 IST (05:30Z).
  //   BY_TIME_OF_DAY 18:30, arrived 10:00 IST on 2 Dec → due 18:30 IST on 2 Dec (13:00Z).
  //   BY_TIME_OF_DAY 18:30, arrived 19:15 IST on 2 Dec → due 18:30 IST on 2 Dec, already past: overdue at once.
  //   BY_TIME_OF_DAY 00:30, arrived 23:50 IST on 1 Dec (18:20Z) → the IST day is 1 Dec → due 00:30 IST on 1 Dec (19:00Z on 30 Nov): overdue at once.
  it('counterDueAt', () => {
    expect(counterDueAt(new Date('2026-12-02T04:30:00Z'), { mode: 'WITHIN_MINUTES', minutes: 60 }).toISOString()).toBe('2026-12-02T05:30:00.000Z');
    expect(counterDueAt(new Date('2026-12-02T04:30:00Z'), { mode: 'BY_TIME_OF_DAY', time: '18:30' }).toISOString()).toBe('2026-12-02T13:00:00.000Z');
    expect(counterDueAt(new Date('2026-12-02T13:45:00Z'), { mode: 'BY_TIME_OF_DAY', time: '18:30' }).toISOString()).toBe('2026-12-02T13:00:00.000Z');
    expect(counterDueAt(new Date('2026-12-01T18:20:00Z'), { mode: 'BY_TIME_OF_DAY', time: '00:30' }).toISOString()).toBe('2026-11-30T19:00:00.000Z');
  });

  it('unset settings: no escalation, one MD item per setting (raised once), closed once saved', async () => {
    const t2 = await createTestDb();
    try {
      const w2 = await setupCustodyWorld(t2.db);
      const lot = await lotAtCounter(t2.db, w2);
      await startHandover(t2.db, w2.appraiser.actor, { lotId: lot.id, purpose: 'TRANSFER', to: { kind: 'LOCATION', locationId: w2.locker1Id, staffId: w2.locker1.id }, geo: NO_GEO });
      const later = new Date(Date.now() + 10 * 86_400_000);
      const r1 = await runHandoverWatch(t2.db, later);
      // Integration (E): the unset tolerance is asked for too (it reads 0 mg meanwhile, so nothing waits on it).
      expect(r1).toEqual({ raised: 4, closed: 0, waitingForSettings: ['custody.handoverAlert', 'custody.counterToLocker', 'custody.unfreeze'] });
      const items = await t2.db.select().from(actionItems).where(isNull(actionItems.doneAt));
      expect(items.map((i) => i.kind).sort()).toEqual(['custody.handoverPending', 'custody.settingsMissing', 'custody.settingsMissing', 'custody.settingsMissing', 'custody.settingsMissing']);
      expect(items.find((i) => i.dedupeKey === 'custody.settingsMissing:custody.weightToleranceMg')).toMatchObject({ assigneeRole: 'MD' });
      expect(items.find((i) => i.dedupeKey === 'custody.settingsMissing:custody.unfreeze')).toMatchObject({ assigneeRole: 'MD', params: { setting: 'the unfreeze rules' } });
      expect(await runHandoverWatch(t2.db, later)).toMatchObject({ raised: 0, closed: 0 });
      await saveSetting(t2, 'custody.handoverAlert', { receiverAfterMinutes: 10, ohAfterMinutes: 30 });
      const r3 = await runHandoverWatch(t2.db, later);
      expect(r3.closed).toBe(1);
      expect(r3.waitingForSettings).toEqual(['custody.counterToLocker', 'custody.unfreeze']);
      expect(r3.raised).toBe(2); // now the hand-over escalates: receiver + OH
    } finally {
      await t2.drop();
    }
  });

  it('a pending hand-over: nothing before receiverAfterMinutes; the receiver at +1 min; the OH after ohAfterMinutes; once per level; closed on receipt', async () => {
    await saveSetting(t, 'custody.handoverAlert', { receiverAfterMinutes: 10, ohAfterMinutes: 30 });
    await saveSetting(t, 'custody.counterToLocker', { mode: 'WITHIN_MINUTES', minutes: 600 });
    const lot = await lotAtCounter(t.db, w);
    const h = await startHandover(t.db, w.appraiser.actor, { lotId: lot.id, purpose: 'TRANSFER', to: { kind: 'LOCATION', locationId: w.locker1Id, staffId: null, role: 'LOCKER' }, geo: NO_GEO });
    const [row] = await t.db.select().from(actionItems).where(eq(actionItems.dedupeKey, `custody.handoverPending:${h.handoverId}`));
    expect(row).toMatchObject({ assigneeRole: 'LOCKER', branchId: w.branchId });
    const started = (await getHandoverView(t.db, w.locker1.actor, h.handoverId)).handover.startedAt.getTime();
    const at = (min: number) => new Date(started + min * 60_000);
    await runHandoverWatch(t.db, at(10));
    expect(await openItems(t, `custody.handoverOverdue:${h.handoverId}:RECEIVER`)).toEqual([]); // exactly 10 min: not yet
    await runHandoverWatch(t.db, at(10.5));
    const [rem] = await openItems(t, `custody.handoverOverdue:${h.handoverId}:RECEIVER`);
    expect(rem).toMatchObject({ assigneeRole: 'LOCKER', branchId: w.branchId, params: { ref: h.ref, lotNo: lot.lotNo } });
    await runHandoverWatch(t.db, at(30));
    expect(await openItems(t, `custody.handoverOverdue:${h.handoverId}:OH`)).toEqual([]);
    await runHandoverWatch(t.db, at(31));
    await runHandoverWatch(t.db, at(45));
    expect(await openItems(t, `custody.handoverOverdue:${h.handoverId}:OH`)).toHaveLength(1);
    await receiveHandover(t.db, w.locker2.actor, { handoverId: h.handoverId, weighedGrossGrams: '10.250', photoKeys: [photo(lot.id, h.handoverId)], geo: NO_GEO });
    for (const lvl of ['RECEIVER', 'OH']) expect(await openItems(t, `custody.handoverOverdue:${h.handoverId}:${lvl}`)).toEqual([]);
  });

  it('gold at the counter: overdue per custody.counterToLocker → the branch OH, once; closed when it leaves; frozen lots wait for verification', async () => {
    await saveSetting(t, 'custody.counterToLocker', { mode: 'WITHIN_MINUTES', minutes: 60 });
    const lot = await lotAtCounter(t.db, w);
    const frozen = await lotAtCounter(t.db, w);
    await flagLot(t.db, w.oh.actor, { lotId: frozen.id, note: 'Bag torn at counter' });
    const intakeAt = (await getLotPage(t.db, w.md.actor, lot.id)).timeline.at(-1)!.at.getTime();
    await runHandoverWatch(t.db, new Date(intakeAt + 60 * 60_000));
    expect(await openItems(t, `custody.counterOverdue:${lot.id}`)).toEqual([]);
    const r = await runHandoverWatch(t.db, new Date(intakeAt + 61 * 60_000));
    expect(r.raised).toBeGreaterThanOrEqual(1);
    expect((await openItems(t, `custody.counterOverdue:${lot.id}`))[0]).toMatchObject({ assigneeRole: 'OH', branchId: w.branchId, params: { lotNo: lot.lotNo } });
    expect(await openItems(t, `custody.counterOverdue:${frozen.id}`)).toEqual([]);
    await runHandoverWatch(t.db, new Date(intakeAt + 90 * 60_000));
    expect(await openItems(t, `custody.counterOverdue:${lot.id}`)).toHaveLength(1);
    const h = await startHandover(t.db, w.appraiser.actor, { lotId: lot.id, purpose: 'TRANSFER', to: { kind: 'LOCATION', locationId: w.locker1Id, staffId: w.locker1.id }, geo: NO_GEO });
    await receiveHandover(t.db, w.locker1.actor, { handoverId: h.handoverId, weighedGrossGrams: '10.250', photoKeys: [photo(lot.id, h.handoverId)], geo: NO_GEO });
    expect(await openItems(t, `custody.counterOverdue:${lot.id}`)).toEqual([]);
    await saveSetting(t, 'custody.counterToLocker', { mode: 'WITHIN_MINUTES', minutes: 600 });
  });

  it('a row locked by someone else is skipped (SKIP LOCKED), the rest of the run goes on', async () => {
    const lot = await lotAtCounter(t.db, w);
    const h = await startHandover(t.db, w.appraiser.actor, { lotId: lot.id, purpose: 'TRANSFER', to: { kind: 'LOCATION', locationId: w.locker1Id, staffId: w.locker1.id }, geo: NO_GEO });
    const lot2 = await lotAtCounter(t.db, w);
    const h2 = await startHandover(t.db, w.appraiser.actor, { lotId: lot2.id, purpose: 'TRANSFER', to: { kind: 'LOCATION', locationId: w.locker1Id, staffId: w.locker1.id }, geo: NO_GEO });
    const holder = createDb(t.url, { max: 1 });
    let release!: () => void;
    const held = new Promise<void>((r) => { release = r; });
    const locking = holder.db.transaction(async (tx) => {
      await tx.select().from(custodyHandovers).where(eq(custodyHandovers.id, h.handoverId)).for('update');
      await held;
    });
    await new Promise((r) => setTimeout(r, 100));
    try {
      await runHandoverWatch(t.db, new Date(Date.now() + 15 * 60_000));
      expect(await openItems(t, `custody.handoverOverdue:${h.handoverId}:RECEIVER`)).toEqual([]);
      expect(await openItems(t, `custody.handoverOverdue:${h2.handoverId}:RECEIVER`)).toHaveLength(1);
    } finally {
      release();
      await locking;
      await holder.pool.end();
    }
    for (const x of [h, h2]) await cancelHandover(t.db, w.appraiser.actor, { handoverId: x.handoverId, reason: 'tidy up' });
    // The sweep closes the overdue item of the cancelled hand-over (cancel closed it already; nothing left open).
    expect(await openItems(t, `custody.handoverOverdue:${h2.handoverId}:RECEIVER`)).toEqual([]);
  });
});

describe('screen read models', () => {
  it('getHandoverView: who may receive / cancel and why not; GPS need; tolerance', async () => {
    const lot = await lotAtCounter(t.db, w);
    const h = await startHandover(t.db, w.appraiser.actor, { lotId: lot.id, purpose: 'TRANSFER', to: { kind: 'STAFF', staffId: w.runner.id }, geo: HERE });
    const asRunner = await getHandoverView(t.db, w.runner.actor, h.handoverId);
    expect(asRunner).toMatchObject({ canReceive: true, cannotReceiveReason: null, canCancel: false, gpsRequired: true, runnerLocationRule: 'REFUSE', toleranceMg: 0, toleranceUnset: false });
    expect(asRunner.lot).toMatchObject({ id: lot.id, referenceGrossMg: 10_250, frozen: false });
    expect(await getHandoverView(t.db, w.appraiser.actor, h.handoverId)).toMatchObject({ canReceive: false, cannotReceiveReason: 'GIVER', canCancel: true });
    expect(await getHandoverView(t.db, { ...w.runner.actor, deviceId: w.appraiser.actor.deviceId }, h.handoverId)).toMatchObject({ canReceive: false, cannotReceiveReason: 'SAME_DEVICE' });
    expect(await getHandoverView(t.db, { ...w.runner.actor, deviceId: null }, h.handoverId)).toMatchObject({ cannotReceiveReason: 'NO_DEVICE' });
    expect(await getHandoverView(t.db, w.locker1.actor, h.handoverId)).toMatchObject({ canReceive: false, cannotReceiveReason: 'NOT_FOR_YOU', canCancel: false });
    // Final review I4: the branch OH may cancel a waiting hand-over (shown as the OH's cancel).
    expect(await getHandoverView(t.db, w.oh.actor, h.handoverId)).toMatchObject({ canCancel: true, cancelAsOh: true });
    expect(await getHandoverView(t.db, w.appraiser.actor, h.handoverId)).toMatchObject({ cancelAsOh: false });
    await expect(getHandoverView(t.db, b2.person.actor, h.handoverId)).rejects.toBeInstanceOf(NotFoundError);
    await cancelHandover(t.db, w.appraiser.actor, { handoverId: h.handoverId, reason: 'test' });
    expect(await getHandoverView(t.db, w.appraiser.actor, h.handoverId)).toMatchObject({ canReceive: false, canCancel: false, handover: { status: 'CANCELLED', cancelReason: 'test' } });
    // Cancelled: no longer on its way to the runner, so the runner no longer sees it.
    await expect(getHandoverView(t.db, w.runner.actor, h.handoverId)).rejects.toBeInstanceOf(NotFoundError);
  });

  it('handoverStartOptions: places of the branch (not where it is), people who may receive, GPS per side; blocked reasons', async () => {
    const lot = await lotAtCounter(t.db, w);
    const o = await handoverStartOptions(t.db, w.appraiser.actor, lot.id);
    expect(o).toMatchObject({ blocked: null, purposes: ['TRANSFER'], fromKind: 'LOCATION', gpsRequiredFor: { LOCATION: false, STAFF: true }, runnerLocationRule: 'REFUSE' });
    expect(o.locations.map((l) => l.id)).toEqual(expect.arrayContaining([w.locker1Id, w.locker2Id]));
    expect(o.locations.map((l) => l.id)).not.toContain(w.counterId);
    expect(o.locations.map((l) => l.id)).not.toContain(b2.locker);
    expect(o.people.map((p) => p.id)).toEqual(expect.arrayContaining([w.locker1.id, w.runner.id, w.oh.id]));
    expect(o.people.map((p) => p.id)).not.toContain(w.appraiser.id);
    expect(o.people.map((p) => p.id)).not.toContain(w.compliance.id);
    expect(o.roles).toContain('LOCKER');
    expect((await handoverStartOptions(t.db, w.runner.actor, lot.id).catch((e: unknown) => e))).toBeInstanceOf(NotFoundError);
    await startHandover(t.db, w.appraiser.actor, { lotId: lot.id, purpose: 'TRANSFER', to: { kind: 'LOCATION', locationId: w.locker1Id, staffId: w.locker1.id }, geo: NO_GEO });
    expect((await handoverStartOptions(t.db, w.appraiser.actor, lot.id)).blocked).toBe('OPEN_HANDOVER');
    const f = await lotAtCounter(t.db, w);
    await flagLot(t.db, w.oh.actor, { lotId: f.id, note: 'Bag torn' });
    expect(await handoverStartOptions(t.db, w.appraiser.actor, f.id)).toMatchObject({ blocked: 'FROZEN_NOT_DESIGNATED', purposes: ['VERIFICATION'], locations: [], people: [] });
  });

  it('getFreezePage + listFrozenLots: the next step for each person', async () => {
    const lot = await lotAtCounter(t.db, w);
    const a = await startHandover(t.db, w.appraiser.actor, { lotId: lot.id, purpose: 'TRANSFER', to: { kind: 'STAFF', staffId: w.oh.id }, geo: HERE });
    const r = await receiveHandover(t.db, w.oh.actor, { handoverId: a.handoverId, weighedGrossGrams: '10.130', photoKeys: [photo(lot.id, a.handoverId)], geo: HERE });
    const freezeId = r.freezeId!;
    let p = await getFreezePage(t.db, w.oh.actor, freezeId);
    expect(p.freeze).toMatchObject({ cause: 'WEIGHT_MISMATCH', differenceMg: -120, handoverRef: a.ref, designatedOhId: null });
    expect(p.can).toEqual({ designate: true, weigh: true, handToVerifier: false, propose: false, decide: false });
    expect(p.proposeBlocked).toBe('INVOLVED');
    expect((await getFreezePage(t.db, w.oh2.actor, freezeId))).toMatchObject({ proposeBlocked: 'NO_VERIFICATION', can: { weigh: false, designate: true } });
    expect((await listFrozenLots(t.db, w.oh.actor)).map((x) => x.freezeId)).toContain(freezeId);
    expect((await listFrozenLots(t.db, b2.person.actor)).map((x) => x.freezeId)).not.toContain(freezeId);
    const vw = await weighForVerification(t.db, w.oh.actor, { freezeId, weighedGrossGrams: '10.130', photoKeys: [photo(lot.id, freezeId)], geo: NO_GEO });
    p = await getFreezePage(t.db, w.oh2.actor, freezeId);
    expect(p).toMatchObject({ verification: { eventId: vw.eventId, differenceMg: -120 }, proposeBlocked: null, can: { propose: true, decide: false }, allowReferenceCorrection: true });
    const prop = await proposeUnfreeze(t.db, w.oh2.actor, { freezeId, investigationNote: 'Scale checked; CCTV clean.', verificationEventId: vw.eventId });
    expect((await getFreezePage(t.db, w.oh2.actor, freezeId))).toMatchObject({ proposeBlocked: 'OPEN_REQUEST', can: { propose: false, decide: false } });
    expect((await getFreezePage(t.db, w.md.actor, freezeId))).toMatchObject({ decideBlocked: null, can: { decide: true } });
    expect((await getFreezePage(t.db, { ...w.oh2.actor, roles: ['OH', 'MD'] }, freezeId))).toMatchObject({ decideBlocked: 'PROPOSER', can: { decide: false } });
    expect((await listFrozenLots(t.db, w.md.actor)).find((x) => x.freezeId === freezeId)).toMatchObject({ awaitingDecision: true });
    await decideUnfreeze(t.db, w.md.actor, { requestId: prop.requestId, decision: 'APPROVE' });
    p = await getFreezePage(t.db, w.md.actor, freezeId);
    expect(p.freeze.unfrozenAt).not.toBeNull();
    expect(p.can).toEqual({ designate: false, weigh: false, handToVerifier: false, propose: false, decide: false });
    expect(p.requests[0]).toMatchObject({ decision: 'APPROVE', decidedByName: expect.any(String) });
  });

  it('frozen in a locker: the OH designates, then the Locker person may hand it to that OH', async () => {
    const lot = await lotAtCounter(t.db, w);
    const h = await startHandover(t.db, w.appraiser.actor, { lotId: lot.id, purpose: 'TRANSFER', to: { kind: 'LOCATION', locationId: w.locker1Id, staffId: w.locker1.id }, geo: NO_GEO });
    const r = await receiveHandover(t.db, w.locker1.actor, { handoverId: h.handoverId, weighedGrossGrams: '10.249', photoKeys: [photo(lot.id, h.handoverId)], geo: NO_GEO });
    expect((await getFreezePage(t.db, w.locker2.actor, r.freezeId!)).can.handToVerifier).toBe(false);
    const { designateVerification } = await import('./freeze');
    await designateVerification(t.db, w.oh2.actor, { freezeId: r.freezeId });
    expect((await getFreezePage(t.db, w.locker2.actor, r.freezeId!)).can.handToVerifier).toBe(true);
    const o = await handoverStartOptions(t.db, w.locker2.actor, lot.id);
    expect(o).toMatchObject({ blocked: null, purposes: ['VERIFICATION'], locations: [], gpsRequiredFor: { STAFF: true } });
    expect(o.people.map((p) => p.id)).toEqual([w.oh2.id]);
  });
});

it('every lot is still traceable after all of the above', async () => {
  expect(await custodyConsistencyViolations(t.db)).toEqual([]);
  expect(branches).toBeDefined();
  expect(concerns).toBeDefined();
  expect(goldLots).toBeDefined();
});
