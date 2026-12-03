// Track B: lockers per branch (real DB). The COUNTER comes with the branch; lockers are created, renamed and switched off
// only when empty (service and DB); lotsAtLocation is the Stage 8 daily close's input.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { auditLog, custodyLocations, eq, and, desc } from '@mmgc/db';
import { createTestDb, insertTestGoldLot, moveTestGoldLot, type TestDb } from '@mmgc/db/testing';
import { ForbiddenError, NotFoundError, StaleEditError, ValidationError } from '@mmgc/platform';
import { makeStaff, seedBranch, type TestStaff } from '@mmgc/platform/testing';
import { createLocation, listLocations, lotsAtLocation, renameLocation, setLocationActive } from './locations';

let t: TestDb;
let md: TestStaff;
let locker: TestStaff;
let runner: TestStaff;
let ho: { id: string };
let b2: { id: string };
let lotSeq = 700_000;
const nextLotNo = () => `LOT${++lotSeq}`;

beforeAll(async () => {
  t = await createTestDb();
  ho = await seedBranch(t.db, 'HO');
  b2 = await seedBranch(t.db, 'BL2');
  md = await makeStaff(t.db, { roles: ['MD'] });
  locker = await makeStaff(t.db, { roles: ['LOCKER'] });
  runner = await makeStaff(t.db, { roles: ['FIELD_RUNNER'] });
});
afterAll(async () => { await t.drop(); });

async function lotIn(lockerId: string, grossMg = 10_250, netMg = 10_000) {
  const lot = await insertTestGoldLot(t.db, { lotNo: nextLotNo(), ownerKind: 'STOCK', branchId: ho.id, referenceGrossMg: grossMg, referenceNetMg: netMg },
    { holderStaffId: md.id });
  await moveTestGoldLot(t.db, lot.id, { locationId: lockerId, staffId: locker.id }, { giverStaffId: md.id });
  return lot;
}

describe('createLocation', () => {
  it('an MD adds a locker to a branch (code in capitals, audited); the same code again is refused in plain words', async () => {
    const { locationId } = await createLocation(t.db, md.actor, { branchId: ho.id, code: 'l1', name: 'Main locker' });
    const [row] = await t.db.select().from(custodyLocations).where(eq(custodyLocations.id, locationId));
    expect(row).toMatchObject({ branchId: ho.id, kind: 'LOCKER', code: 'L1', name: 'Main locker', active: true, createdBy: md.id, version: 1 });
    const [a] = await t.db.select().from(auditLog).where(and(eq(auditLog.entityId, locationId), eq(auditLog.action, 'custody.location_created')));
    expect(a).toBeTruthy();
    await expect(createLocation(t.db, md.actor, { branchId: ho.id, code: 'L1', name: 'Again' })).rejects.toThrow(/already has a locker with the code L1/);
  });
  it('refuses a Locker person (custody.locations.manage is MD / OH) and a bad code', async () => {
    await expect(createLocation(t.db, locker.actor, { branchId: ho.id, code: 'L9', name: 'x' })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(createLocation(t.db, md.actor, { branchId: ho.id, code: 'bad code!', name: 'x' })).rejects.toBeInstanceOf(ValidationError);
  });
});

describe('renameLocation / setLocationActive', () => {
  it('renames with the version the editor saw; an older version is refused', async () => {
    const { locationId } = await createLocation(t.db, md.actor, { branchId: ho.id, code: 'L2', name: 'Second' });
    await renameLocation(t.db, md.actor, { locationId, name: 'Strong room', expectedVersion: 1 });
    const [row] = await t.db.select().from(custodyLocations).where(eq(custodyLocations.id, locationId));
    expect(row).toMatchObject({ name: 'Strong room', version: 2 });
    await expect(renameLocation(t.db, md.actor, { locationId, name: 'Old', expectedVersion: 1 })).rejects.toBeInstanceOf(StaleEditError);
  });
  it('a locker holding a lot cannot be switched off (service and DB); an empty one can, and back on', async () => {
    const { locationId } = await createLocation(t.db, md.actor, { branchId: ho.id, code: 'L3', name: 'Third' });
    await lotIn(locationId);
    await expect(setLocationActive(t.db, md.actor, { locationId, active: false, expectedVersion: 1 })).rejects.toThrow(/Move every lot out of this locker/);
    // DB backstop (a raw write, as a service bug would do it).
    const raw = await t.db.update(custodyLocations).set({ active: false }).where(eq(custodyLocations.id, locationId)).then(() => '', (e: { cause?: Error }) => e.cause?.message ?? '');
    expect(raw).toMatch(/move every lot out of this locker/);
    const empty = await createLocation(t.db, md.actor, { branchId: ho.id, code: 'L4', name: 'Fourth' });
    await setLocationActive(t.db, md.actor, { locationId: empty.locationId, active: false, expectedVersion: 1 });
    await setLocationActive(t.db, md.actor, { locationId: empty.locationId, active: true, expectedVersion: 2 });
    const [row] = await t.db.select().from(custodyLocations).where(eq(custodyLocations.id, empty.locationId));
    expect(row).toMatchObject({ active: true, version: 3 });
    const audits = await t.db.select().from(auditLog).where(eq(auditLog.entityId, empty.locationId)).orderBy(desc(auditLog.seq));
    expect(audits.map((a) => a.action)).toEqual(['custody.location_active_changed', 'custody.location_active_changed', 'custody.location_created']);
  });
  it('the branch counter is never switched off', async () => {
    const [counter] = await t.db.select().from(custodyLocations).where(and(eq(custodyLocations.branchId, ho.id), eq(custodyLocations.kind, 'COUNTER')));
    await expect(setLocationActive(t.db, md.actor, { locationId: counter!.id, active: false, expectedVersion: counter!.version }))
      .rejects.toThrow(/counter is always in use/);
  });
});

describe('listLocations / lotsAtLocation', () => {
  it('lists the counter first, then lockers by code, with lot counts; a Locker person sees only their branch', async () => {
    const { locationId } = await createLocation(t.db, md.actor, { branchId: b2.id, code: 'X1', name: 'B2 locker' });
    const all = await listLocations(t.db, md.actor);
    expect(all.some((l) => l.id === locationId)).toBe(true);
    const hoOnly = await listLocations(t.db, md.actor, { branchId: ho.id });
    expect(hoOnly[0]).toMatchObject({ kind: 'COUNTER', branchId: ho.id });
    expect(hoOnly.filter((l) => l.kind === 'LOCKER').map((l) => l.code)).toEqual([...hoOnly.filter((l) => l.kind === 'LOCKER').map((l) => l.code)].sort());
    expect(hoOnly.find((l) => l.code === 'L3')?.lotCount).toBe(1);
    const mine = await listLocations(t.db, locker.actor);
    expect(mine.every((l) => l.branchId === locker.actor.branchId)).toBe(true);
    expect(mine.some((l) => l.id === locationId)).toBe(false);
  });
  it('lotsAtLocation: each lot with its reference weights, frozen flag and holder, by lot number', async () => {
    const { locationId } = await createLocation(t.db, md.actor, { branchId: ho.id, code: 'L5', name: 'Fifth' });
    const a = await lotIn(locationId, 20_500, 20_000);
    const b = await lotIn(locationId, 5_000, 4_800);
    const rows = await lotsAtLocation(t.db, locker.actor, locationId);
    expect(rows).toEqual([
      { lotId: a.id, lotNo: a.lotNo, referenceGrossMg: 20_500, referenceNetMg: 20_000, frozen: false, status: 'UNDER_LOAN', holderStaffId: locker.id },
      { lotId: b.id, lotNo: b.lotNo, referenceGrossMg: 5_000, referenceNetMg: 4_800, frozen: false, status: 'UNDER_LOAN', holderStaffId: locker.id },
    ]);
  });
  it('another branch reads as not found for a branch-only role; a runner may not list a locker', async () => {
    const [other] = await t.db.select().from(custodyLocations).where(and(eq(custodyLocations.branchId, b2.id), eq(custodyLocations.kind, 'COUNTER')));
    await expect(lotsAtLocation(t.db, locker.actor, other!.id)).rejects.toBeInstanceOf(NotFoundError);
    const [counter] = await t.db.select().from(custodyLocations).where(and(eq(custodyLocations.branchId, ho.id), eq(custodyLocations.kind, 'COUNTER')));
    await expect(lotsAtLocation(t.db, runner.actor, counter!.id)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(listLocations(t.db, runner.actor)).rejects.toBeInstanceOf(ForbiddenError);
  });
});
