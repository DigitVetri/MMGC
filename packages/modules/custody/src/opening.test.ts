// Track B (Q14): opening lots for imported open gold loans — two people on two phones (real DB).
import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  actionItems, and, counters, custodyEvents, customers, eq, goldLotChanges, goldLotFreezes, goldLotOpeningLines, goldLotOpenings, goldLots, importBatches, isNull, loans,
  settings,
} from '@mmgc/db';
import { createTestDb, insertTestScheme, type TestDb } from '@mmgc/db/testing';
import { custodyPhotoS3Key } from '@mmgc/domain';
import { ConflictError, ForbiddenError, NotFoundError, TwoPersonViolation, ValidationError, type Actor } from '@mmgc/platform';
import { makeStaff, seedBranch, seedConcern, type TestStaff } from '@mmgc/platform/testing';
import { runAuditWatch } from './audit-watch';
import { custodyConsistencyViolations } from './core';
import { createLocation, setLocationActive } from './locations';
import {
  confirmOpeningLot, listImportedLoansWithoutLot, listPendingOpenings, registerOpeningLot, sheetOutcome,
} from './opening';

let t: TestDb;
let md: TestStaff;
let oh: TestStaff;
let locker: TestStaff;
let locker2: TestStaff;
let branchId: string;
let lockerId: string;
let concernId: string;
let batchId: string;
let customerId: string;
let n = 0;
const dev = (s: TestStaff, d: string): Actor => ({ ...s.actor, deviceId: `device-${d}-0000000000000000` });

async function importedLoan(opts: { source?: 'IMPORT' | 'NATIVE'; status?: 'OPEN' | 'CLOSED' } = {}) {
  const source = opts.source ?? 'IMPORT';
  const scheme = source === 'NATIVE' ? await insertTestScheme(t.db, concernId) : null;
  const [loan] = await t.db.insert(loans).values({
    ...(scheme ? { schemeId: scheme.schemeId, schemeVersion: scheme.schemeVersion } : {}),
    customerId, concernId, type: 'GOLD', subHead: `GRC ${5900 + ++n}`, principalPaise: 100_000n, source, status: opts.status ?? 'OPEN',
    importBatchId: source === 'IMPORT' ? batchId : null,
  }).returning();
  return loan!;
}
const photos = (lotId: string, loanId: string, k = 1) => Array.from({ length: k }, () => custodyPhotoS3Key(lotId, loanId, randomUUID(), 'image/jpeg'));
/** 916: 9.000 g gross / 8.500 g net, 2 jewels; 750: 3.000 / 3.000, 1 jewel → 12.000 g / 11.500 g, 3 jewels. */
const LINES = [
  { purityPpt: 916, grossGrams: '9.000', netGrams: '8.500', jewelCount: 2, description: 'Two chains' },
  { purityPpt: 750, grossGrams: '3.000', netGrams: '3.000', jewelCount: 1, description: 'One bangle' },
];

beforeAll(async () => {
  t = await createTestDb();
  branchId = (await seedBranch(t.db, 'HO')).id;
  concernId = (await seedConcern(t.db, 'GRC')).id;
  md = await makeStaff(t.db, { roles: ['MD'] });
  oh = await makeStaff(t.db, { roles: ['OH'] });
  locker = await makeStaff(t.db, { roles: ['LOCKER'] });
  locker2 = await makeStaff(t.db, { roles: ['LOCKER'] });
  lockerId = (await createLocation(t.db, md.actor, { branchId, code: 'L1', name: 'Locker 1' })).locationId;
  const [c] = await t.db.insert(customers).values({ cid: 'CID7001', branchId, fullName: 'Imported Customer', nameNormalised: 'imported customer' }).returning();
  customerId = c!.id;
  const [b] = await t.db.insert(importBatches).values({
    fileName: 'g.xlsx', fileSha256: randomBytes(32).toString('hex'), s3Key: 'imports/g', mime: 'application/octet-stream', sizeBytes: 1, status: 'COMMITTED',
    uploadedBy: md.id, acceptedBy: md.id, acceptedAt: new Date(), committedBy: md.id, committedAt: new Date(),
  }).returning();
  batchId = b!.id;
});
afterAll(async () => { await t.drop(); });

describe('while custody.openingLots is unset', () => {
  it('registration is refused with the plain message; the watch gives the MDs one item (a refusal raises nothing it would roll back)', async () => {
    const loan = await importedLoan();
    const lotId = randomUUID();
    await expect(registerOpeningLot(t.db, dev(locker, 'l1'), { loanId: loan.id, lines: LINES, photoKeys: photos(lotId, loan.id) }))
      .rejects.toThrow(/An MD must choose what happens when an opening weighing differs from the sheet/);
    expect(await t.db.select().from(actionItems).where(eq(actionItems.dedupeKey, 'custody.settingsMissing:custody.openingLots'))).toHaveLength(0);
    const w = await runAuditWatch(t.db, new Date('2026-11-20T06:00:00Z'));
    expect(w.waitingForSettings).toContain('custody.openingLots');
    await runAuditWatch(t.db, new Date('2026-11-20T07:00:00Z'));
    expect(await t.db.select().from(actionItems).where(eq(actionItems.dedupeKey, 'custody.settingsMissing:custody.openingLots'))).toHaveLength(1);
    expect(await t.db.select().from(actionItems).where(eq(actionItems.kind, 'custody.openingToRegister'))).toHaveLength(0);
  });
});

describe('opening lots', () => {
  beforeAll(async () => {
    await t.db.insert(settings).values({ key: 'custody.openingLots', version: 1, value: { sheetWeightDifference: 'FLAG_TO_OH' } });
  });

  it('lists imported open gold loans without a lot (not native, closed or already registered ones); the watch tells the Locker staff', async () => {
    const native = await importedLoan({ source: 'NATIVE' });
    const closed = await importedLoan({ status: 'CLOSED' });
    const list = await listImportedLoansWithoutLot(t.db, locker.actor);
    expect(list.every((c) => c.branchId === branchId && c.sheetGrossMg === null)).toBe(true);
    expect(list.map((c) => c.loanId)).not.toContain(native.id);
    expect(list.map((c) => c.loanId)).not.toContain(closed.id);
    const w = await runAuditWatch(t.db, new Date('2026-11-20T06:00:00Z'));
    expect(w.waitingForSettings).not.toContain('custody.openingLots');
    const items = await t.db.select().from(actionItems).where(and(eq(actionItems.kind, 'custody.openingToRegister'), isNull(actionItems.doneAt)));
    expect(items.length).toBe(list.length);
    expect(items[0]).toMatchObject({ assigneeRole: 'LOCKER', branchId, href: '/custody/opening' });
    // custody.openingLots is set now: its settingsMissing item was closed.
    expect(await t.db.select().from(actionItems)
      .where(and(eq(actionItems.dedupeKey, 'custody.settingsMissing:custody.openingLots'), isNull(actionItems.doneAt)))).toHaveLength(0);
  });

  it('register: Σ lines, ≥ 1 exact photo key, one live registration per loan; refused for native loans and other people\'s keys', async () => {
    const loan = await importedLoan();
    const lotId = randomUUID();
    await expect(registerOpeningLot(t.db, locker.actor, { loanId: loan.id, lines: LINES, photoKeys: photos(lotId, loan.id) })).rejects.toThrow(/Sign in again/);
    await expect(registerOpeningLot(t.db, dev(locker, 'l1'), { loanId: loan.id, lines: LINES, photoKeys: [`vault/gold-lots/${lotId}/reference/1.jpg`] }))
      .rejects.toThrow(/Take the photos again/);
    await expect(registerOpeningLot(t.db, dev(locker, 'l1'), { loanId: loan.id, lines: [LINES[0], { ...LINES[0], description: 'Same purity' }], photoKeys: photos(lotId, loan.id) }))
      .rejects.toThrow(/each purity on one line/);
    const r = await registerOpeningLot(t.db, dev(locker, 'l1'), { loanId: loan.id, lines: LINES, photoKeys: photos(lotId, loan.id, 2) });
    expect(r.status).toBe('PENDING_CONFIRMATION');
    const [o] = await t.db.select().from(goldLotOpenings).where(eq(goldLotOpenings.id, r.openingId));
    // 9.000 + 3.000 = 12.000 g → 12 000 mg gross; 8.500 + 3.000 = 11.500 g → 11 500 mg net; 2 + 1 = 3 jewels.
    expect(o).toMatchObject({ grossMg: 12_000, netMg: 11_500, jewelCount: 3, registeredBy: locker.id, registeredDeviceId: 'device-l1-0000000000000000' });
    await expect(registerOpeningLot(t.db, dev(locker2, 'l2'), { loanId: loan.id, lines: LINES, photoKeys: photos(randomUUID(), loan.id) }))
      .rejects.toBeInstanceOf(ConflictError);
    const native = await importedLoan({ source: 'NATIVE' });
    await expect(registerOpeningLot(t.db, dev(locker, 'l1'), { loanId: native.id, lines: LINES, photoKeys: photos(randomUUID(), native.id) }))
      .rejects.toThrow(/only for imported gold loans/);
    const pending = await listPendingOpenings(t.db, oh.actor);
    expect(pending.find((p) => p.openingId === r.openingId)).toMatchObject({ grossMg: 12_000, photoCount: 2, lines: [{ purityPpt: 916 }, { purityPpt: 750 }] });
    expect((await listImportedLoansWithoutLot(t.db, locker.actor)).map((c) => c.loanId)).not.toContain(loan.id);
  });

  it('confirm: another person on another phone → the lot at the chosen locker, OPENING event, OPENING_REFERENCE change, loan → lot', async () => {
    const loan = await importedLoan();
    const lotId = randomUUID();
    const keys = photos(lotId, loan.id);
    const r = await registerOpeningLot(t.db, dev(locker, 'l1'), { loanId: loan.id, lines: LINES, photoKeys: keys });
    await expect(confirmOpeningLot(t.db, dev(locker, 'l9'), { openingId: r.openingId, decision: 'CONFIRM' })).rejects.toBeInstanceOf(ForbiddenError);
    const ohOnRegistrarsPhone = { ...oh.actor, deviceId: 'device-l1-0000000000000000' };
    await expect(confirmOpeningLot(t.db, ohOnRegistrarsPhone, { openingId: r.openingId, decision: 'CONFIRM' })).rejects.toThrow(/your own phone/);
    const both = await makeStaff(t.db, { roles: ['LOCKER', 'OH'] });
    const r2loan = await importedLoan();
    const r2lot = randomUUID();
    const r2 = await registerOpeningLot(t.db, dev(both, 'b1'), { loanId: r2loan.id, lines: LINES, photoKeys: photos(r2lot, r2loan.id) });
    await expect(confirmOpeningLot(t.db, dev(both, 'b2'), { openingId: r2.openingId, decision: 'CONFIRM' })).rejects.toBeInstanceOf(TwoPersonViolation);

    const c = await confirmOpeningLot(t.db, dev(oh, 'oh'), { openingId: r.openingId, decision: 'CONFIRM', locationId: lockerId });
    expect(c).toMatchObject({ status: 'CONFIRMED', lotId, lotNo: expect.stringMatching(/^LOT\d{6}$/) });
    const [lot] = await t.db.select().from(goldLots).where(eq(goldLots.id, lotId));
    expect(lot).toMatchObject({
      ownerKind: 'LOAN', customerId, branchId, status: 'UNDER_LOAN', referenceGrossMg: 12_000, referenceNetMg: 11_500, referencePhotoKeys: keys,
      location: 'LOCKER', locationId: lockerId, holderStaffId: locker.id, lastEventSeq: 1, frozen: false,
    });
    const [ev] = await t.db.select().from(custodyEvents).where(eq(custodyEvents.lotId, lotId));
    expect(ev).toMatchObject({ kind: 'OPENING', seq: 1, recordedBy: oh.id, deviceId: 'device-oh-0000000000000000' });
    const [ch] = await t.db.select().from(goldLotChanges).where(eq(goldLotChanges.lotId, lotId));
    expect(ch).toMatchObject({ kind: 'OPENING_REFERENCE', referenceGrossAfterMg: 12_000, referenceNetAfterMg: 11_500, recordedBy: locker.id, confirmedBy: oh.id, loanToId: loan.id });
    const [l] = await t.db.select().from(loans).where(eq(loans.id, loan.id));
    expect(l!.goldLotId).toBe(lotId);
    await expect(confirmOpeningLot(t.db, dev(oh, 'oh'), { openingId: r.openingId, decision: 'CONFIRM' })).rejects.toBeInstanceOf(ConflictError);
    expect(await custodyConsistencyViolations(t.db)).toEqual([]);
  });

  it('confirm without a place puts the lot at the branch counter; reject needs a reason and frees the loan for a new registration', async () => {
    const loan = await importedLoan();
    const lotId = randomUUID();
    const r = await registerOpeningLot(t.db, dev(locker, 'l1'), { loanId: loan.id, lines: LINES, photoKeys: photos(lotId, loan.id) });
    await expect(confirmOpeningLot(t.db, dev(oh, 'oh'), { openingId: r.openingId, decision: 'REJECT' })).rejects.toBeInstanceOf(ValidationError);
    expect(await confirmOpeningLot(t.db, dev(oh, 'oh'), { openingId: r.openingId, decision: 'REJECT', note: 'Weights look wrong, weigh again' }))
      .toEqual({ openingId: r.openingId, status: 'REJECTED', lotId: null, lotNo: null });
    const lot2 = randomUUID();
    const again = await registerOpeningLot(t.db, dev(locker, 'l1'), { loanId: loan.id, lines: LINES, photoKeys: photos(lot2, loan.id) });
    const c = await confirmOpeningLot(t.db, dev(oh, 'oh'), { openingId: again.openingId, decision: 'CONFIRM' });
    const [lot] = await t.db.select().from(goldLots).where(eq(goldLots.id, c.lotId!));
    expect(lot!.location).toBe('COUNTER');
    await expect(registerOpeningLot(t.db, dev(locker, 'l1'), { loanId: loan.id, lines: LINES, photoKeys: photos(randomUUID(), loan.id) }))
      .rejects.toThrow(/already has its gold lot/);
  });

  it('final review I5: a registration tells the second people (OH and Compliance of the branch, one item each); the decision closes them; Compliance sees the pending list', async () => {
    const openToConfirm = (openingId: string) => t.db.select({ role: actionItems.assigneeRole, branchId: actionItems.branchId, href: actionItems.href })
      .from(actionItems).where(and(eq(actionItems.kind, 'custody.openingToConfirm'), eq(actionItems.entityId, openingId), isNull(actionItems.doneAt)));
    const loan = await importedLoan();
    const r = await registerOpeningLot(t.db, dev(locker, 'l1'), { loanId: loan.id, lines: LINES, photoKeys: photos(randomUUID(), loan.id) });
    expect((await openToConfirm(r.openingId)).sort((a, b) => a.role!.localeCompare(b.role!)))
      .toEqual([{ role: 'COMPLIANCE', branchId, href: '/custody/opening' }, { role: 'OH', branchId, href: '/custody/opening' }]);
    const compliance = await makeStaff(t.db, { roles: ['COMPLIANCE'] });
    expect((await listPendingOpenings(t.db, compliance.actor)).map((o) => o.openingId)).toContain(r.openingId);
    await confirmOpeningLot(t.db, dev(compliance, 'cp'), { openingId: r.openingId, decision: 'CONFIRM' });
    expect(await openToConfirm(r.openingId)).toEqual([]);
    const loan2 = await importedLoan();
    const r2 = await registerOpeningLot(t.db, dev(locker, 'l1'), { loanId: loan2.id, lines: LINES, photoKeys: photos(randomUUID(), loan2.id) });
    expect(await openToConfirm(r2.openingId)).toHaveLength(2);
    await confirmOpeningLot(t.db, dev(oh, 'oh'), { openingId: r2.openingId, decision: 'REJECT', note: 'Weigh again' });
    expect(await openToConfirm(r2.openingId)).toEqual([]);
  });

  it('two people confirm the same registration at once: one lot, the other is told it was decided', async () => {
    const compliance = await makeStaff(t.db, { roles: ['COMPLIANCE'] });
    const loan = await importedLoan();
    const lotId = randomUUID();
    const r = await registerOpeningLot(t.db, dev(locker, 'l1'), { loanId: loan.id, lines: LINES, photoKeys: photos(lotId, loan.id) });
    const body = { openingId: r.openingId, decision: 'CONFIRM' as const, locationId: lockerId };
    const settled = await Promise.allSettled([confirmOpeningLot(t.db, dev(oh, 'oh'), body), confirmOpeningLot(t.db, dev(compliance, 'cp'), body)]);
    expect(settled.filter((p) => p.status === 'fulfilled')).toHaveLength(1);
    expect((settled.find((p) => p.status === 'rejected') as PromiseRejectedResult).reason).toBeInstanceOf(ConflictError);
    expect(await t.db.select().from(goldLots).where(eq(goldLots.id, lotId))).toHaveLength(1);
    expect(await t.db.select().from(custodyEvents).where(eq(custodyEvents.lotId, lotId))).toHaveLength(1);
    expect(await custodyConsistencyViolations(t.db)).toEqual([]);
  });

  it('a confirmation at another branch\'s or a switched-off locker is refused before any write: no lot, no lot number used, the loan still waits', async () => {
    const b3 = await seedBranch(t.db, 'OB3');
    const otherLocker = (await createLocation(t.db, md.actor, { branchId: b3.id, code: 'X1', name: 'Other branch locker' })).locationId;
    const loan = await importedLoan();
    const lotId = randomUUID();
    const r = await registerOpeningLot(t.db, dev(locker, 'l1'), { loanId: loan.id, lines: LINES, photoKeys: photos(lotId, loan.id) });
    const [before] = await t.db.select().from(counters).where(eq(counters.name, 'gold.lot'));
    await expect(confirmOpeningLot(t.db, dev(oh, 'oh'), { openingId: r.openingId, decision: 'CONFIRM', locationId: otherLocker }))
      .rejects.toThrow(/Choose an active counter or locker of the loan's branch/);
    const [after] = await t.db.select().from(counters).where(eq(counters.name, 'gold.lot'));
    expect(after!.nextValue).toBe(before!.nextValue);
    expect(await t.db.select().from(goldLots).where(eq(goldLots.id, lotId))).toHaveLength(0);
    expect(await t.db.select().from(custodyEvents).where(eq(custodyEvents.lotId, lotId))).toHaveLength(0);
    const [l] = await t.db.select().from(loans).where(eq(loans.id, loan.id));
    expect(l!.goldLotId).toBeNull();
    const [o] = await t.db.select().from(goldLotOpenings).where(eq(goldLotOpenings.id, r.openingId));
    expect(o).toMatchObject({ status: 'PENDING_CONFIRMATION', lotId: null, decidedBy: null });
    // A switched-off locker of the branch is refused the same way.
    const off = (await createLocation(t.db, md.actor, { branchId, code: 'OFF', name: 'Spare locker' })).locationId;
    await setLocationActive(t.db, md.actor, { locationId: off, active: false, expectedVersion: 1 });
    await expect(confirmOpeningLot(t.db, dev(oh, 'oh'), { openingId: r.openingId, decision: 'CONFIRM', locationId: off }))
      .rejects.toThrow(/Choose an active counter or locker of the loan's branch/);
    expect(await t.db.select().from(goldLots).where(eq(goldLots.id, lotId))).toHaveLength(0);
  });

  it('another branch\'s Locker person neither sees nor registers the loan', async () => {
    const b2 = await seedBranch(t.db, 'OB2');
    const other = { ...dev(locker2, 'x2'), branchId: b2.id };
    const loan = await importedLoan();
    expect((await listImportedLoansWithoutLot(t.db, other)).map((c) => c.loanId)).not.toContain(loan.id);
    await expect(registerOpeningLot(t.db, other, { loanId: loan.id, lines: LINES, photoKeys: photos(randomUUID(), loan.id) })).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe('sheetOutcome (custody.openingLots.sheetWeightDifference)', () => {
  it('no sheet weight → nothing differs; a gross or net difference is reported with its sign', () => {
    expect(sheetOutcome({ sheetWeightDifference: 'FREEZE' }, { grossMg: 12_000, netMg: 11_500, sheetGrossMg: null, sheetNetMg: null }).differs).toBe(false);
    // 12.000 g weighed vs 12.050 g on the sheet → −50 mg gross; net equal → 0.
    expect(sheetOutcome({ sheetWeightDifference: 'FREEZE' }, { grossMg: 12_000, netMg: 11_500, sheetGrossMg: 12_050, sheetNetMg: 11_500 }))
      .toMatchObject({ differs: true, grossDiffMg: -50, netDiffMg: 0 });
    expect(sheetOutcome({ sheetWeightDifference: 'IGNORE' }, { grossMg: 12_000, netMg: 11_500, sheetGrossMg: 12_000, sheetNetMg: 11_500 }).differs).toBe(false);
  });
  it('FREEZE: a registration whose sheet weight differs is confirmed into a frozen lot (STAFF_FLAG by the confirmer, with the difference)', async () => {
    await t.db.insert(settings).values({ key: 'custody.openingLots', version: 2, value: { sheetWeightDifference: 'FREEZE' } });
    const loan = await importedLoan();
    const lotId = randomUUID();
    // The import carries no weights today, so the sheet weights are written as a future import would (registration row + lines).
    const openingId = await t.db.transaction(async (tx) => {
      const [o] = await tx.insert(goldLotOpenings).values({
        loanId: loan.id, branchId, grossMg: 12_000, netMg: 11_500, jewelCount: 3, photoKeys: photos(lotId, loan.id), sheetGrossMg: 12_050, sheetNetMg: 11_500,
        registeredBy: locker.id, registeredDeviceId: 'device-l1-0000000000000000',
      }).returning();
      await tx.insert(goldLotOpeningLines).values([
        { openingId: o!.id, lineNo: 1, purityPpt: 916, grossMg: 9_000, netMg: 8_500, jewelCount: 2, description: 'Two chains' },
        { openingId: o!.id, lineNo: 2, purityPpt: 750, grossMg: 3_000, netMg: 3_000, jewelCount: 1, description: 'One bangle' },
      ]);
      return o!.id;
    });
    await confirmOpeningLot(t.db, dev(oh, 'oh'), { openingId, decision: 'CONFIRM', locationId: lockerId });
    const [f] = await t.db.select().from(goldLotFreezes).where(eq(goldLotFreezes.lotId, lotId));
    expect(f).toMatchObject({ cause: 'STAFF_FLAG', raisedBy: oh.id, note: expect.stringMatching(/gross -50 mg/) });
    const [lot] = await t.db.select().from(goldLots).where(eq(goldLots.id, lotId));
    expect(lot!.frozen).toBe(true);
    expect(await custodyConsistencyViolations(t.db)).toEqual([]);
  });
});
