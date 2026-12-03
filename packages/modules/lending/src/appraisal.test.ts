import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  actionItems, and, appraisalGoldRates, appraisals, auditLog, concerns, customerEvents, customers, eq, goldRates, isNull, jewels, requests, schemeVersions,
  settings, type Db,
} from '@mmgc/db';
import { DEFAULT_GOLD_LOAN_CHAIN_VERSION } from '@mmgc/domain';
import { TEST_SCHEME_CONFIG_V2, createTestDb, insertTestScheme, type TestDb } from '@mmgc/db/testing';
import { ConflictError, ForbiddenError, NotFoundError, StaleEditError, ValidationError, filesBucket, getObjectBytes, listMyActionItems, s3FromEnv } from '@mmgc/platform';
import { makeStaff, seedBranch, seedConcern, type TestStaff } from '@mmgc/platform/testing';
import {
  addJewel, addJewelPhoto, cancelAppraisal, deleteJewelPhotos, completeAppraisal, findDuplicateJewels, freeAppraisal, getAppraisal, listAppraisalQueue,
  approvedGoldRatesOn, jewelsValuedAboveTest, removeJewel, reopenAppraisal, requestAppraisal, schemeCandidates, startAppraisal, takeAppraisal,
  updateJewel, withdrawAppraisalRequest, type JewelInput,
} from './index';

const TODAY = '2026-11-28';
let t: TestDb;
let db: Db;
let appraiser: TestStaff;
let appraiser2: TestStaff;
let ops: TestStaff;
let oh: TestStaff;
let md: TestStaff;
let opsB2: TestStaff['actor'];
let customerId: string;
let customer2Id: string;
let customerB2: string;
let goldSchemeId: string;
let rate916: string;

const jewel = (over: Partial<JewelInput> = {}): JewelInput => ({
  description: 'Gold chain', category: 'CHAIN', grossMg: 12_500, stoneMg: 155, declaredPurityPpt: 916, testedPurityPpt: 916, purityPpt: 916,
  testMethod: 'TOUCHSTONE', ...over,
});

async function approvedRate(purity: number, rateDate: string, paise: bigint): Promise<string> {
  const [r] = await db.insert(goldRates).values({ rateDate, purity, ratePaisePerGram: paise, status: 'APPROVED', proposedBy: oh.id, decidedBy: md.id, decidedAt: new Date() }).returning();
  return r!.id;
}
const setSetting = async (key: string, value: unknown) => {
  const rows = await db.select().from(settings).where(eq(settings.key, key));
  await db.insert(settings).values({ key, version: rows.length + 1, value, createdBy: md.id });
};
/** A minimal valid PNG (IHDR with the size) plus optional extra chunks. */
const be32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const chunk = (type: string, data: number[]) => [...be32(data.length), ...[...type].map((c) => c.charCodeAt(0)), ...data, 0, 0, 0, 0];
const pngOf = (w: number, h: number, extra: number[] = []) => new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...chunk('IHDR', [...be32(w), ...be32(h), 8, 6, 0, 0, 0]), ...extra, ...chunk('IDAT', [1]), ...chunk('IEND', []),
]);
const jpgOf = (w: number, h: number) => new Uint8Array([
  0xff, 0xd8, 0xff, 0xc0, 0, 11, 8, (h >> 8) & 255, h & 255, (w >> 8) & 255, w & 255, 1, 1, 0x11, 0, 0xff, 0xda, 0, 8, 1, 1, 0, 0, 0x3f, 0, 0x12, 0xff, 0xd9,
]);
/** Gives a jewel a photo key without storage (completion needs one photo per jewel). */
const fakePhoto = (jewelId: string) => db.update(jewels).set({ photoKeys: ['vault/test/photo.png'] }).where(eq(jewels.id, jewelId));
const version = async (id: string) => (await db.select({ v: appraisals.version }).from(appraisals).where(eq(appraisals.id, id)))[0]!.v;

beforeAll(async () => {
  t = await createTestDb();
  db = t.db;
  appraiser = await makeStaff(db, { roles: ['APPRAISER'], name: 'Anand Appraiser' });
  appraiser2 = await makeStaff(db, { roles: ['APPRAISER'], name: 'Bhanu Appraiser' });
  ops = await makeStaff(db, { roles: ['OPERATIONS'], name: 'Arun Ops' });
  oh = await makeStaff(db, { roles: ['OH'], name: 'Gopal OH' });
  md = await makeStaff(db, { roles: ['MD'], name: 'Meena MD' });
  const b2 = await seedBranch(db, 'B2');
  opsB2 = { ...(await makeStaff(db, { roles: ['OPERATIONS'] })).actor, branchId: b2.id };
  const branchId = appraiser.actor.branchId;
  customerId = (await db.insert(customers).values({ cid: 'CID0001', branchId, fullName: 'Kumar', nameNormalised: 'kumar' }).returning())[0]!.id;
  customer2Id = (await db.insert(customers).values({ cid: 'CID0002', branchId, fullName: 'Selvi', nameNormalised: 'selvi' }).returning())[0]!.id;
  customerB2 = (await db.insert(customers).values({ cid: 'CID0003', branchId: b2.id, fullName: 'Ravi', nameNormalised: 'ravi' }).returning())[0]!.id;
  const concern = await seedConcern(db);
  goldSchemeId = (await insertTestScheme(db, concern.id)).schemeId;
  rate916 = await approvedRate(916, TODAY, 724_000n);
  await approvedRate(750, '2026-11-26', 540_000n);
});
afterAll(async () => { await t.drop(); });

describe('start, request, take and the queue', () => {
  it('an appraiser starts an appraisal by CID or id; Operations cannot', async () => {
    const a = await startAppraisal(db, appraiser.actor, { customerId: 'cid 0001' });
    const d = await getAppraisal(db, appraiser.actor, a.appraisalId);
    expect(d).toMatchObject({ customerId, customerCid: 'CID0001', status: 'DRAFT', appraiserStaffId: appraiser.id, appraiserName: 'Anand Appraiser', requestedBy: null, jewels: [] });
    await expect(startAppraisal(db, ops.actor, { customerId })).rejects.toThrow(ForbiddenError);
    await expect(startAppraisal(db, appraiser.actor, { customerId: 'CID9999' })).rejects.toThrow(NotFoundError);
    await expect(startAppraisal(db, appraiser.actor, { customerId: '' })).rejects.toThrow(ValidationError);
  });

  it('a branch appraiser never reaches another branch’s customer', async () => {
    await expect(startAppraisal(db, appraiser.actor, { customerId: customerB2 })).rejects.toThrow(NotFoundError);
    await expect(requestAppraisal(db, ops.actor, { customerId: 'CID0003' })).rejects.toThrow(NotFoundError);
  });

  it('Operations queues an appraisal; appraisers of the branch get a My-actions item; asking twice gives the same one', async () => {
    const { appraisalId } = await requestAppraisal(db, ops.actor, { customerId: customer2Id });
    expect((await requestAppraisal(db, ops.actor, { customerId: 'CID0002' })).appraisalId).toBe(appraisalId);
    await expect(requestAppraisal(db, appraiser.actor, { customerId: customer2Id })).rejects.toThrow(ForbiddenError);
    const d = await getAppraisal(db, ops.actor, appraisalId);
    expect(d).toMatchObject({ status: 'DRAFT', appraiserStaffId: null, appraiserName: null, requestedBy: ops.id });
    const items = await listMyActionItems(db, appraiser.actor);
    const item = items.find((i) => i.entityId === appraisalId)!;
    expect(item).toMatchObject({ kind: 'appraisal.waiting', href: `/appraisals/${appraisalId}`, params: { customer: 'Selvi', cid: 'CID0002' } });
    expect((await listMyActionItems(db, opsB2)).some((i) => i.entityId === appraisalId)).toBe(false);

    const q = await listAppraisalQueue(db, appraiser.actor);
    const row = q.find((r) => r.appraisalId === appraisalId)!;
    expect(row).toMatchObject({ kind: 'WAITING', customerCid: 'CID0002', customerName: 'Selvi', requestedByName: 'Arun Ops' });
    // WAITING first, then MINE.
    expect(q.findIndex((r) => r.kind === 'MINE')).toBeGreaterThan(q.findIndex((r) => r.kind === 'WAITING'));
    await expect(listAppraisalQueue(db, ops.actor)).rejects.toThrow(ForbiddenError);

    // Jewels cannot be added before someone takes it.
    await expect(addJewel(db, appraiser.actor, appraisalId, jewel())).rejects.toThrow(ConflictError);
    await expect(takeAppraisal(db, appraiser.actor, appraisalId, 99)).rejects.toThrow(StaleEditError);
    await takeAppraisal(db, appraiser.actor, appraisalId, await version(appraisalId));
    await takeAppraisal(db, appraiser.actor, appraisalId, 1); // already mine: no-op
    await expect(takeAppraisal(db, appraiser2.actor, appraisalId, await version(appraisalId))).rejects.toThrow('Another appraiser');
    expect((await listMyActionItems(db, appraiser2.actor)).some((i) => i.entityId === appraisalId)).toBe(false);
    const after = await listAppraisalQueue(db, appraiser.actor);
    expect(after.find((r) => r.appraisalId === appraisalId)!.kind).toBe('MINE');
    expect((await listAppraisalQueue(db, appraiser2.actor)).some((r) => r.appraisalId === appraisalId)).toBe(false);
  });
});

describe('jewels', () => {
  let id: string;
  beforeAll(async () => { id = (await startAppraisal(db, appraiser.actor, { customerId })).appraisalId; });

  it('adds jewels with net = gross − stone and the next line number; normalises the HUID', async () => {
    const a = await addJewel(db, appraiser.actor, id, jewel({ huid: ' ab12 cd ' }));
    const b = await addJewel(db, appraiser.actor, id, jewel({ description: 'Ring', category: 'RING', grossMg: 4_000, stoneMg: 0 }));
    expect([a.lineNo, b.lineNo]).toEqual([1, 2]);
    const d = await getAppraisal(db, appraiser.actor, id);
    expect(d.jewels.map((j) => [j.lineNo, j.description, j.netMg, j.huid])).toEqual([[1, 'Gold chain', 12_345, 'AB12CD'], [2, 'Ring', 4_000, null]]);
  });

  it('refuses bad input with field messages', async () => {
    const bad = async (over: Partial<JewelInput>, field: string) => {
      const e = await addJewel(db, appraiser.actor, id, jewel(over)).catch((x: unknown) => x);
      expect(e).toBeInstanceOf(ValidationError);
      expect(Object.keys((e as ValidationError).fieldErrors)).toContain(field);
    };
    await bad({ stoneMg: 12_500 }, 'stoneMg');
    await bad({ grossMg: 0 }, 'grossMg');
    await bad({ grossMg: 1.5 }, 'grossMg');
    await bad({ purityPpt: 750 }, 'purityOverrideReason');
    await bad({ purityPpt: 750, purityOverrideReason: ' ab ' }, 'purityOverrideReason');
    await bad({ purityPpt: 800, testedPurityPpt: 800 }, 'purityPpt');
    await bad({ category: 'CROWN' }, 'category');
    await bad({ huid: 'AB12' }, 'huid');
    await bad({ description: '  ' }, 'description');
    await bad({ testMethod: 'GUESS' as never }, 'testMethod');
  });

  it('an override keeps its reason; an equal purity drops a stray reason', async () => {
    const { jewelId } = await addJewel(db, appraiser.actor, id, jewel({ purityPpt: 750, testedPurityPpt: 800, purityOverrideReason: 'Solder joints' }));
    const [row] = await db.select().from(jewels).where(eq(jewels.id, jewelId));
    expect(row!.purityOverrideReason).toBe('Solder joints');
    const [audit] = await db.select().from(auditLog).where(and(eq(auditLog.action, 'appraisal.jewelAdded'), eq(auditLog.entityId, jewelId)));
    expect(audit!.after).toMatchObject({ purityPpt: 750, testedPurityPpt: 800, purityOverrideReason: 'Solder joints' });
    await updateJewel(db, appraiser.actor, jewelId, jewel({ purityOverrideReason: 'not needed' }), row!.version);
    const [after] = await db.select().from(jewels).where(eq(jewels.id, jewelId));
    expect(after).toMatchObject({ purityPpt: 916, purityOverrideReason: null, version: row!.version + 1 });
    await expect(updateJewel(db, appraiser.actor, jewelId, jewel(), row!.version)).rejects.toThrow(StaleEditError);
    await removeJewel(db, appraiser.actor, jewelId);
  });

  it('lists jewels valued at a purity ABOVE the tested reading (for the check step)', async () => {
    const above = await addJewel(db, appraiser.actor, id, jewel({ purityPpt: 916, testedPurityPpt: 900, purityOverrideReason: 'Hallmarked 916' }));
    const below = await addJewel(db, appraiser.actor, id, jewel({ purityPpt: 750, testedPurityPpt: 800, purityOverrideReason: 'Solder joints' }));
    const d = await getAppraisal(db, appraiser.actor, id);
    expect(jewelsValuedAboveTest(d.jewels).map((j) => j.id)).toEqual([above.jewelId]);
    await removeJewel(db, appraiser.actor, below.jewelId);
    await removeJewel(db, appraiser.actor, above.jewelId);
  });

  it('only the appraiser of record changes the jewels', async () => {
    const [j] = await db.select().from(jewels).where(eq(jewels.appraisalId, id));
    await expect(addJewel(db, appraiser2.actor, id, jewel())).rejects.toThrow(ForbiddenError);
    await expect(updateJewel(db, appraiser2.actor, j!.id, jewel(), j!.version)).rejects.toThrow(ForbiddenError);
    await expect(removeJewel(db, oh.actor, j!.id)).rejects.toThrow(ForbiddenError);
    await expect(addJewel(db, ops.actor, id, jewel())).rejects.toThrow(ForbiddenError);
    await expect(addJewel(db, appraiser.actor, '00000000-0000-4000-8000-000000000000', jewel())).rejects.toThrow(NotFoundError);
    await expect(updateJewel(db, appraiser.actor, 'nope', jewel(), 1)).rejects.toThrow(NotFoundError);
  });

  it('removing a jewel moves the later lines up', async () => {
    const c = await addJewel(db, appraiser.actor, id, jewel({ description: 'Bangle', category: 'BANGLE' }));
    expect(c.lineNo).toBe(3);
    const first = (await getAppraisal(db, appraiser.actor, id)).jewels[0]!;
    await removeJewel(db, appraiser.actor, first.id);
    const d = await getAppraisal(db, appraiser.actor, id);
    expect(d.jewels.map((j) => [j.lineNo, j.description])).toEqual([[1, 'Ring'], [2, 'Bangle']]);
  });

  it('refuses photos that are not small jpeg/png/webp images before touching storage', async () => {
    const [j] = await db.select().from(jewels).where(eq(jewels.appraisalId, id));
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);
    await expect(addJewelPhoto(db, appraiser.actor, j!.id, { bytes: png, mime: 'application/pdf' })).rejects.toThrow('JPEG, PNG or WebP');
    await expect(addJewelPhoto(db, appraiser.actor, j!.id, { bytes: png, mime: 'image/jpeg' })).rejects.toThrow('not a JPEG');
    await expect(addJewelPhoto(db, appraiser.actor, j!.id, { bytes: new Uint8Array(), mime: 'image/png' })).rejects.toThrow('empty');
    await expect(addJewelPhoto(db, appraiser.actor, j!.id, { bytes: new Uint8Array(10 * 1024 * 1024 + 1), mime: 'image/png' })).rejects.toThrow('10 MB');
    await expect(addJewelPhoto(db, ops.actor, j!.id, { bytes: png, mime: 'image/png' })).rejects.toThrow(ForbiddenError);
    // A header that cannot be read, or a decompression bomb, is refused from the header alone.
    await expect(addJewelPhoto(db, appraiser.actor, j!.id, { bytes: png, mime: 'image/png' })).rejects.toThrow('could not be read');
    await expect(addJewelPhoto(db, appraiser.actor, j!.id, { bytes: pngOf(12_001, 10), mime: 'image/png' })).rejects.toThrow('too large');
    await expect(addJewelPhoto(db, appraiser.actor, j!.id, { bytes: pngOf(8_000, 5_001), mime: 'image/png' })).rejects.toThrow('too large');
  });

  it.skipIf(!process.env.S3_ENDPOINT)('stores photos in the vault; the first sets the duplicate hash', async () => {
    const [j] = await db.select().from(jewels).where(eq(jewels.appraisalId, id)).orderBy(jewels.lineNo);
    const png = pngOf(640, 480, chunk('tEXt', [...'GPS 11.01N 76.95E'].map((c) => c.charCodeAt(0))));
    const jpg = jpgOf(640, 480);
    const p1 = await addJewelPhoto(db, appraiser.actor, j!.id, { bytes: png, mime: 'image/png' });
    const p2 = await addJewelPhoto(db, appraiser.actor, j!.id, { bytes: jpg, mime: 'image/jpeg' });
    // M2: a key of its own per photo (named by its content hash), never "the next number".
    expect(p1.key).toBe(`vault/appraisals/${id}/jewels/${j!.id}/${p1.sha256}.png`);
    expect(p2.key).toBe(`vault/appraisals/${id}/jewels/${j!.id}/${p2.sha256}.jpg`);
    expect(p1.sha256).toMatch(/^[0-9a-f]{64}$/);
    const [after] = await db.select().from(jewels).where(eq(jewels.id, j!.id));
    expect(after!.photoKeys).toEqual([p1.key, p2.key]);
    expect(after!.photoSha256).toBe(p1.sha256);
    // Stored without camera metadata.
    const stored = await getObjectBytes(s3FromEnv(), filesBucket(), p1.key);
    expect(Buffer.from(stored).includes(Buffer.from('GPS'))).toBe(false);
    expect(Buffer.from(stored).includes(Buffer.from('IHDR'))).toBe(true);

    // The same photo on another customer's jewel is a duplicate hit, and Compliance is told.
    const other = (await startAppraisal(db, appraiser.actor, { customerId: customer2Id })).appraisalId;
    const oj = await addJewel(db, appraiser.actor, other, jewel());
    await addJewelPhoto(db, appraiser.actor, oj.jewelId, { bytes: png, mime: 'image/png' });
    const hits = await findDuplicateJewels(db, appraiser.actor, p1.sha256, customer2Id);
    expect(hits.map((h) => [h.jewelId, h.customerCid])).toEqual([[j!.id, 'CID0001']]);
    const [flag] = await db.select().from(actionItems).where(eq(actionItems.dedupeKey, `appraisal.duplicatePhoto:${oj.jewelId}`));
    expect(flag).toMatchObject({ kind: 'appraisal.duplicatePhoto', assigneeRole: 'COMPLIANCE', params: { cid: 'CID0002', otherCid: 'CID0001', count: 1 } });
    await cancelAppraisal(db, appraiser.actor, other, 'test done');
  });

  it.skipIf(!process.env.S3_ENDPOINT)('removing a jewel deletes its photos from storage', async () => {
    const extra = await addJewel(db, appraiser.actor, id, jewel({ description: 'Spare ring', category: 'RING' }));
    const p = await addJewelPhoto(db, appraiser.actor, extra.jewelId, { bytes: pngOf(10, 10), mime: 'image/png' });
    expect((await getObjectBytes(s3FromEnv(), filesBucket(), p.key)).length).toBeGreaterThan(0);
    const removed = await removeJewel(db, appraiser.actor, extra.jewelId);
    await deleteJewelPhotos(removed.photoKeys); // after the commit (an action's afterCommit task)
    await expect(getObjectBytes(s3FromEnv(), filesBucket(), p.key)).rejects.toThrow();
  });
});

describe('findDuplicateJewels', () => {
  it('finds other customers’ jewels with the same hash, never the customer’s own', async () => {
    const a = (await startAppraisal(db, appraiser.actor, { customerId })).appraisalId;
    const b = (await startAppraisal(db, appraiser.actor, { customerId: customer2Id })).appraisalId;
    const ja = await addJewel(db, appraiser.actor, a, jewel());
    const jb = await addJewel(db, appraiser.actor, b, jewel());
    const sha = 'a'.repeat(64);
    await db.update(jewels).set({ photoSha256: sha }).where(eq(jewels.id, ja.jewelId));
    await db.update(jewels).set({ photoSha256: sha }).where(eq(jewels.id, jb.jewelId));
    expect((await findDuplicateJewels(db, appraiser.actor, sha, customerId)).map((h) => h.jewelId)).toEqual([jb.jewelId]);
    expect(await findDuplicateJewels(db, appraiser.actor, 'not-a-hash', customerId)).toEqual([]);
    await expect(findDuplicateJewels(db, ops.actor, sha, customerId)).rejects.toThrow(ForbiddenError);
  });
});

describe('schemeCandidates', () => {
  it('lists the latest version of each active GOLD scheme with a bookable flag; unreadable versions are left out', async () => {
    const concern = await seedConcern(db, 'AP');
    const v1 = {
      interestMethod: 'MONTHLY', rateBps: 250, monthCounting: 'DAYS_30', partMonth: 'PRO_RATA', minimumDays: 15, graceDays: 7, penalRateBps: 0,
      penalBasis: 'OVERDUE_INTEREST', rounding: 'RUPEE', tenureMonths: 12, maxLtvBps: 7500, loanPerGramPaise: { '916': '520000' }, emiMethod: null,
    };
    const legacy = await insertTestScheme(db, concern.id, v1);
    const twoVersions = await insertTestScheme(db, concern.id);
    await db.insert(schemeVersions).values({ schemeId: twoVersions.schemeId, version: 2, config: { ...TEST_SCHEME_CONFIG_V2, rateBps: 200 } });
    const broken = await insertTestScheme(db, concern.id, { schemaVersion: 2, rateBps: 'x' });
    const list = await schemeCandidates(db);
    const byId = new Map(list.map((c) => [c.schemeId, c]));
    expect(byId.get(legacy.schemeId)).toMatchObject({ bookable: false, schemeVersion: 1 });
    expect(byId.get(twoVersions.schemeId)).toMatchObject({ bookable: true, schemeVersion: 2, config: { rateBps: 200 } });
    expect(byId.has(broken.schemeId)).toBe(false);
    expect(byId.get(goldSchemeId)).toMatchObject({ bookable: true, active: true });
    expect((await schemeCandidates(db, concern.id)).some((c) => c.schemeId === goldSchemeId)).toBe(false);
  });
  it('G-1: a scheme under an inactive concern is not offered (no lending under an inactive concern)', async () => {
    const off = await seedConcern(db, 'OFF');
    const s = await insertTestScheme(db, off.id);
    expect((await schemeCandidates(db)).some((c) => c.schemeId === s.schemeId)).toBe(true);
    await db.update(concerns).set({ active: false }).where(eq(concerns.id, off.id));
    expect((await schemeCandidates(db)).some((c) => c.schemeId === s.schemeId)).toBe(false);
    expect(await schemeCandidates(db, off.id)).toEqual([]);
  });
});

describe('complete, reopen, cancel, free', () => {
  let id: string;
  beforeAll(async () => {
    id = (await requestAppraisal(db, ops.actor, { customerId: 'CID0001' })).appraisalId;
    await takeAppraisal(db, appraiser.actor, id, await version(id));
  });

  it('refuses with no jewels, a jewel without a photo, and when today’s rate for a purity is not approved', async () => {
    await expect(completeAppraisal(db, appraiser.actor, id, await version(id), TODAY)).rejects.toThrow('at least one jewel');
    const { jewelId } = await addJewel(db, appraiser.actor, id, jewel({ purityPpt: 750, testedPurityPpt: 750 }));
    const j999 = await addJewel(db, appraiser.actor, id, jewel({ purityPpt: 999, testedPurityPpt: 999 }));
    await expect(completeAppraisal(db, appraiser.actor, id, await version(id), TODAY)).rejects.toThrow('Add a photo of jewel 1');
    await fakePhoto(jewelId);
    await expect(completeAppraisal(db, appraiser.actor, id, await version(id), TODAY)).rejects.toThrow('Add a photo of jewel 2');
    await fakePhoto(j999.jewelId);
    // A PROPOSED or REJECTED rate for today does not count.
    await db.insert(goldRates).values([
      { rateDate: TODAY, purity: 750, ratePaisePerGram: 560_000n, status: 'PROPOSED', proposedBy: oh.id },
      { rateDate: TODAY, purity: 750, ratePaisePerGram: 570_000n, status: 'REJECTED', proposedBy: oh.id, decidedBy: md.id, decidedAt: new Date() },
    ]);
    await expect(completeAppraisal(db, appraiser.actor, id, await version(id), TODAY)).rejects.toThrow(
      'Today’s gold rate is not approved yet for 999 · 24K (no rate approved yet) and Ordinary (latest approved 26 Nov 2026). Ask an MD to approve today’s rate, then complete the appraisal.',
    );
    await removeJewel(db, appraiser.actor, j999.jewelId);
    await removeJewel(db, appraiser.actor, jewelId);
  });

  it('approvedGoldRatesOn picks the latest decided APPROVED rate of the date (then latest proposed, then id)', async () => {
    const d = '2026-11-20';
    const early = new Date('2026-11-20T03:00:00Z');
    const late = new Date('2026-11-20T05:00:00Z');
    await db.insert(goldRates).values([
      { rateDate: d, purity: 999, ratePaisePerGram: 800_000n, status: 'APPROVED', proposedBy: oh.id, decidedBy: md.id, decidedAt: early, proposedAt: early },
      { rateDate: d, purity: 999, ratePaisePerGram: 810_000n, status: 'APPROVED', proposedBy: oh.id, decidedBy: md.id, decidedAt: late, proposedAt: early },
      { rateDate: d, purity: 999, ratePaisePerGram: 820_000n, status: 'PROPOSED', proposedBy: oh.id, proposedAt: late },
      { rateDate: d, purity: 916, ratePaisePerGram: 700_000n, status: 'APPROVED', proposedBy: oh.id, decidedBy: md.id, decidedAt: late, proposedAt: early },
      { rateDate: d, purity: 916, ratePaisePerGram: 701_000n, status: 'APPROVED', proposedBy: oh.id, decidedBy: md.id, decidedAt: late, proposedAt: late },
    ]);
    const r = await approvedGoldRatesOn(db, d);
    expect(r.map((x) => [x.purity, x.ratePaisePerGram])).toEqual([[916, 701_000n], [999, 810_000n]]);
    expect((await approvedGoldRatesOn(db, d, [999])).map((x) => x.ratePaisePerGram)).toEqual([810_000n]);
    expect(await approvedGoldRatesOn(db, d, [])).toEqual([]);
  });

  it('values the gold at today’s approved rate, snapshots eligibility per scheme, and hands back to Operations', async () => {
    await fakePhoto((await addJewel(db, appraiser.actor, id, jewel())).jewelId); // 12.345 g of 916
    await expect(completeAppraisal(db, appraiser.actor, id, 1, TODAY)).rejects.toThrow(StaleEditError);
    await expect(completeAppraisal(db, appraiser2.actor, id, await version(id), TODAY)).rejects.toThrow(ForbiddenError);
    const d = await completeAppraisal(db, appraiser.actor, id, await version(id), TODAY);
    expect(d.status).toBe('COMPLETED');
    expect(d.rateDate).toBe(TODAY);
    expect(d.valuation).toEqual({
      rateDate: TODAY, totalNetMg: 12_345, metalValuePaise: '8937780',
      byPurity: [{ purityPpt: 916, netMg: 12_345, goldRateId: rate916, ratePaisePerGram: '724000', valuePaise: '8937780' }],
    });
    const mine = d.eligibility!.schemes.find((s) => s.schemeId === goldSchemeId)!;
    // 12.345 g × ₹5,000 = ₹61,725 < 75% of ₹89,377.80.
    expect(mine).toMatchObject({ eligible: true, eligiblePaise: '6172500', maxLtvBps: 7500, rateBps: 300 });
    expect(d.eligibility!.schemes.some((s) => s.reasons.includes('NOT_BOOKABLE'))).toBe(true);
    // No MD has chosen a best-fit rule yet: no recommendation.
    expect(d.eligibility!.bestFitRule).toBeNull();
    expect(d.eligibility!.bestFit).toBeNull();

    expect(await db.select().from(appraisalGoldRates).where(eq(appraisalGoldRates.appraisalId, id))).toEqual([{ appraisalId: id, purity: 916, goldRateId: rate916 }]);
    const ev = await db.select().from(customerEvents).where(and(eq(customerEvents.customerId, customerId), eq(customerEvents.kind, 'APPRAISAL_COMPLETED')));
    expect(ev.map((e) => e.entityId)).toContain(id);
    const done = (await listMyActionItems(db, ops.actor)).find((i) => i.entityId === id && i.kind === 'appraisal.completed');
    expect(done).toMatchObject({ href: `/loans/new?appraisal=${id}`, params: { customer: 'Kumar', cid: 'CID0001' } });
    const [audit] = await db.select().from(auditLog).where(and(eq(auditLog.action, 'appraisal.completed'), eq(auditLog.entityId, id)));
    expect(audit).toBeDefined();
    await expect(addJewel(db, appraiser.actor, id, jewel())).rejects.toThrow(ConflictError);
  });

  it('reopening clears the figures and withdraws the hand-back; completing again uses the MD’s best-fit rule', async () => {
    await expect(reopenAppraisal(db, appraiser2.actor, id, await version(id))).rejects.toThrow(ForbiddenError);
    await reopenAppraisal(db, appraiser.actor, id, await version(id));
    const d = await getAppraisal(db, appraiser.actor, id);
    expect(d).toMatchObject({ status: 'DRAFT', rateDate: null, valuation: null, eligibility: null, completedAt: null });
    expect(await db.select().from(appraisalGoldRates).where(eq(appraisalGoldRates.appraisalId, id))).toEqual([]);
    expect((await listMyActionItems(db, ops.actor)).some((i) => i.entityId === id && i.kind === 'appraisal.completed')).toBe(false);
    await expect(reopenAppraisal(db, appraiser.actor, id, await version(id))).rejects.toThrow('Only a completed appraisal');

    await setSetting('appraisal.bestFitRule', 'HIGHEST_ELIGIBLE_AMOUNT');
    const again = await completeAppraisal(db, appraiser.actor, id, await version(id), TODAY);
    expect(again.eligibility!.bestFitRule).toBe('HIGHEST_ELIGIBLE_AMOUNT');
    expect(again.eligibility!.bestFit).toMatchObject({ reason: { code: 'HIGHEST_ELIGIBLE_AMOUNT' } });
  });

  it('LOWEST_RATE and HIGHEST_AMOUNT_WITHIN_SAFE_BAND recommend end to end through completion', async () => {
    const recomplete = async () => {
      await reopenAppraisal(db, appraiser.actor, id, await version(id));
      return completeAppraisal(db, appraiser.actor, id, await version(id), TODAY);
    };
    await setSetting('appraisal.bestFitRule', 'LOWEST_RATE');
    let d = await recomplete();
    const bookable = d.eligibility!.schemes.filter((s) => s.eligible);
    const lowest = [...bookable].sort((a, b) => a.rateBps - b.rateBps)[0]!;
    expect(lowest.rateBps).toBe(200);
    expect(d.eligibility!.bestFit).toEqual({ schemeId: lowest.schemeId, schemeVersion: lowest.schemeVersion, reason: { code: 'LOWEST_RATE', params: { rate: '2%', per: 'month' } } });

    await setSetting('appraisal.bestFitRule', 'HIGHEST_AMOUNT_WITHIN_SAFE_BAND');
    d = await recomplete(); // ltv.bands unset (Stage 6: required): no safe band, no recommendation
    expect(d.eligibility!.bestFit).toBeNull();
    await setSetting('ltv.bands', { limitsBps: [9000, 10000, 12000], labels: ['Safe', 'Watch', 'High', 'Critical'] });
    d = await recomplete(); // LTV 69.06% < 90% safe band
    expect(d.eligibility!.bestFit).toMatchObject({ reason: { code: 'HIGHEST_AMOUNT_WITHIN_SAFE_BAND', params: { amount: '₹61,725', ltv: '69.06%' } } });
    await setSetting('ltv.bands', { limitsBps: [6000, 10000, 12000], labels: ['Safe', 'Watch', 'High', 'Critical'] });
    d = await recomplete(); // nothing stays below 60%: the rule is recorded, no scheme is recommended
    expect(d.eligibility!.bestFitRule).toBe('HIGHEST_AMOUNT_WITHIN_SAFE_BAND');
    expect(d.eligibility!.bestFit).toBeNull();
    await setSetting('ltv.bands', { limitsBps: [9000, 10000, 12000], labels: ['Safe', 'Watch', 'High', 'Critical'] });
  });

  it('frees a USED appraisal only while no request on it is in progress', async () => {
    await expect(freeAppraisal(db, ops.actor, { appraisalId: id, expectedVersion: await version(id), to: 'COMPLETED' })).rejects.toThrow('in use by a request');
    await db.update(appraisals).set({ status: 'USED', version: (await version(id)) + 1 }).where(eq(appraisals.id, id));
    const [req] = await db.insert(requests).values({
      ref: 'REQ000001', type: 'GOLD_LOAN', chainVersion: DEFAULT_GOLD_LOAN_CHAIN_VERSION, customerId, branchId: appraiser.actor.branchId,
      currentStep: 'APPRAISER_CHECK', assigneeRole: 'APPRAISER', stepStartedAt: new Date(), amountPaise: 1_000_000n, raisedBy: ops.id, appraisalId: id,
    }).returning();
    await expect(freeAppraisal(db, ops.actor, { appraisalId: id, expectedVersion: await version(id), to: 'COMPLETED' })).rejects.toThrow('still in progress');
    // The refusal names the real way out (final review I1): the raiser cancels the request, which frees the appraisal.
    await expect(cancelAppraisal(db, appraiser.actor, id, 'no longer needed')).rejects.toThrow(
      'Request REQ000001 uses this appraisal. The person who raised it can cancel the request (Approvals screen or the gold-loan screen)',
    );
    await expect(reopenAppraisal(db, appraiser.actor, id, await version(id))).rejects.toThrow('cannot be reopened');
    await db.update(requests).set({ status: 'RETURNED', currentStep: null }).where(eq(requests.id, req!.id));
    await expect(freeAppraisal(db, ops.actor, { appraisalId: id, expectedVersion: 1, to: 'COMPLETED' })).rejects.toThrow(StaleEditError);
    await expect(freeAppraisal(db, ops.actor, { appraisalId: id, expectedVersion: await version(id), to: 'CANCELLED' })).rejects.toThrow(ValidationError);
    // Q1 (30 Nov): an MD may free one as part of closing its request (requests.close); Accounts may not.
    const accounts = await makeStaff(db, { roles: ['ACCOUNTS'] });
    await expect(freeAppraisal(db, accounts.actor, { appraisalId: id, expectedVersion: await version(id), to: 'COMPLETED' })).rejects.toThrow(ForbiddenError);
    await expect(freeAppraisal(db, opsB2, { appraisalId: id, expectedVersion: await version(id), to: 'COMPLETED' })).rejects.toThrow(NotFoundError);
    await freeAppraisal(db, ops.actor, { appraisalId: id, expectedVersion: await version(id), to: 'COMPLETED' });
    expect((await getAppraisal(db, ops.actor, id)).status).toBe('COMPLETED');
  });

  it('cancels with a reason; a cancelled appraisal never changes', async () => {
    await expect(cancelAppraisal(db, appraiser.actor, id, ' ')).rejects.toThrow(ValidationError);
    await expect(cancelAppraisal(db, appraiser2.actor, id, 'not mine')).rejects.toThrow(ForbiddenError);
    await cancelAppraisal(db, appraiser.actor, id, 'Customer left');
    const [row] = await db.select().from(appraisals).where(eq(appraisals.id, id));
    expect(row).toMatchObject({ status: 'CANCELLED', cancelReason: 'Customer left' });
    await expect(cancelAppraisal(db, appraiser.actor, id, 'again')).rejects.toThrow('already cancelled');
    await expect(reopenAppraisal(db, appraiser.actor, id, row!.version)).rejects.toThrow(ConflictError);
  });

  it('Operations withdraws its own waiting request (not someone else’s, and not once it is taken)', async () => {
    const ops2 = await makeStaff(db, { roles: ['OPERATIONS'] });
    const w = (await requestAppraisal(db, ops.actor, { customerId: 'CID0002' })).appraisalId;
    await expect(withdrawAppraisalRequest(db, ops2.actor, w, 'not mine')).rejects.toThrow(ForbiddenError);
    await expect(withdrawAppraisalRequest(db, appraiser.actor, w, 'no')).rejects.toThrow(ForbiddenError);
    await expect(withdrawAppraisalRequest(db, ops.actor, w, ' ')).rejects.toThrow(ValidationError);
    await withdrawAppraisalRequest(db, ops.actor, w, 'Customer left');
    const [row] = await db.select().from(appraisals).where(eq(appraisals.id, w));
    // Integration DDL (0018): nobody appraised it, so the appraiser of record stays empty (not the person withdrawing).
    expect(row).toMatchObject({ status: 'CANCELLED', cancelReason: 'Customer left', appraiserStaffId: null });
    expect(await db.select().from(actionItems).where(and(eq(actionItems.dedupeKey, `appraisal.waiting:${w}`), isNull(actionItems.doneAt)))).toEqual([]);

    const taken = (await requestAppraisal(db, ops.actor, { customerId: 'CID0002' })).appraisalId;
    await takeAppraisal(db, appraiser.actor, taken, await version(taken));
    await expect(withdrawAppraisalRequest(db, ops.actor, taken, 'too late')).rejects.toThrow('already taken');
  });

  it('started from the gold-loan journey, an appraisal records who asked for it (for the hand-back)', async () => {
    const a = await startAppraisal(db, oh.actor, { customerId: 'CID0001', fromJourney: true });
    expect((await getAppraisal(db, oh.actor, a.appraisalId)).requestedBy).toBe(oh.id);
    const b = await startAppraisal(db, appraiser.actor, { customerId: 'CID0001', fromJourney: true });
    expect((await getAppraisal(db, oh.actor, b.appraisalId)).requestedBy).toBeNull(); // an appraiser cannot raise requests
  });

  it('the OH can cancel a waiting appraisal and the waiting item closes', async () => {
    const w = (await requestAppraisal(db, ops.actor, { customerId: 'CID0001' })).appraisalId;
    await cancelAppraisal(db, oh.actor, w, 'Asked twice');
    const [row] = await db.select().from(appraisals).where(eq(appraisals.id, w));
    expect(row).toMatchObject({ status: 'CANCELLED', appraiserStaffId: null }); // the OH did not appraise it
    const open = await db.select().from(actionItems).where(and(eq(actionItems.dedupeKey, `appraisal.waiting:${w}`), isNull(actionItems.doneAt)));
    expect(open).toEqual([]);
  });
});

describe('getAppraisal', () => {
  it('is branch-scoped and not found for a bad id', async () => {
    const a = (await startAppraisal(db, appraiser.actor, { customerId })).appraisalId;
    await expect(getAppraisal(db, opsB2, a)).rejects.toThrow(NotFoundError);
    await expect(getAppraisal(db, appraiser.actor, 'x')).rejects.toThrow(NotFoundError);
    expect((await getAppraisal(db, md.actor, a)).id).toBe(a);
  });
});
