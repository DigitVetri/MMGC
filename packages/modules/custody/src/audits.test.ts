// Track B: surprise locker audits (real DB) — scheduling (unset setting, idempotent per branch and period, the seeded
// sample re-derivable from the revealed seed), the hidden list, start, cancel, the two-person countersign rule and the
// watch's items. The weigh / missing / countersign / complete path (kernel part 2) is in audits.run.test.ts.
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { actionItems, and, auditLog, counters, eq, isNull, lockerAuditItems, lockerAudits, settings } from '@mmgc/db';
import { createTestDb, insertTestGoldLot, moveTestGoldLot, type TestDb } from '@mmgc/db/testing';
import { AUDIT_REF_COUNTER, auditSeedHash, selectSample, type AuditSetting } from '@mmgc/domain';
import { ForbiddenError, NotFoundError, TwoPersonViolation, ValidationError, type Actor } from '@mmgc/platform';
import { makeStaff, seedBranch, type TestStaff } from '@mmgc/platform/testing';
import {
  auditSeedFor, cancelAudit, countersignAudit, getAudit, listAudits, raiseDueAudits, rederiveAuditSample, scheduleAudits, scheduleAuditsWith, startAudit,
  type AuditSampleSnapshot,
} from './audits';
import { runAuditWatch } from './audit-watch';
import { DEFAULT_AUDIT_REPORT_LABELS, auditPopulation, auditReportSheets } from './b-audit-report';
import { createLocation } from './locations';

let t: TestDb;
let md: TestStaff;
let oh: TestStaff;
let compliance: TestStaff;
let locker: TestStaff;
let lockerOh: TestStaff;
let branchId: string;
let lockerA: string;
let lockerB: string;
const lotsA: string[] = [];
const lotsB: string[] = [];
let lotSeq = 710_000;
const dev = (s: TestStaff, d: string): Actor => ({ ...s.actor, deviceId: `device-${d}-0000000000000000` });

/** Weekly; 50 % per locker, at least 1; window 09:00–18:00 IST; 8 h; OH or Compliance countersigns. */
const SETTING: AuditSetting = {
  frequency: 'WEEKLY', sample: { kind: 'PERCENT_OF_LOTS', value: 50, minimumLots: 1 }, startWindow: { from: '09:00', to: '18:00' },
  completeWithinHours: 8, secondPersonRoles: ['OH', 'COMPLIANCE'],
};

async function lotIn(lockerId: string | null) {
  const lot = await insertTestGoldLot(t.db, { lotNo: `LOT${++lotSeq}`, ownerKind: 'STOCK', branchId, referenceGrossMg: 10_250, referenceNetMg: 10_000 },
    { holderStaffId: md.id });
  if (lockerId) await moveTestGoldLot(t.db, lot.id, { locationId: lockerId, staffId: locker.id }, { giverStaffId: md.id });
  return lot.id;
}
const ids = (n: number) => () => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const first = { randomInt: () => 0 };

beforeAll(async () => {
  t = await createTestDb();
  branchId = (await seedBranch(t.db, 'HO')).id;
  md = await makeStaff(t.db, { roles: ['MD'] });
  oh = await makeStaff(t.db, { roles: ['OH'] });
  compliance = await makeStaff(t.db, { roles: ['COMPLIANCE'] });
  locker = await makeStaff(t.db, { roles: ['LOCKER'] });
  lockerOh = await makeStaff(t.db, { roles: ['LOCKER', 'OH'] });
  lockerA = (await createLocation(t.db, md.actor, { branchId, code: 'LA', name: 'Locker A' })).locationId;
  lockerB = (await createLocation(t.db, md.actor, { branchId, code: 'LB', name: 'Locker B' })).locationId;
  for (let i = 0; i < 3; i++) lotsA.push(await lotIn(lockerA));
  lotsB.push(await lotIn(lockerB));
  await lotIn(null); // at the counter: never sampled
});
afterAll(async () => { await t.drop(); });

describe('scheduleAudits while custody.audit is unset', () => {
  it('creates nothing and raises one MD item (deduped)', async () => {
    expect(await scheduleAudits(t.db, new Date('2026-12-01T04:30:00Z'))).toEqual({ created: 0, existing: 0, waitingForSettings: true });
    await scheduleAudits(t.db, new Date('2026-12-01T05:30:00Z'));
    const items = await t.db.select().from(actionItems).where(and(eq(actionItems.kind, 'custody.settingsMissing'), isNull(actionItems.doneAt)));
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ assigneeRole: 'MD', dedupeKey: 'custody.settingsMissing:custody.audit', params: { setting: 'the surprise audit rules' } });
    expect(await t.db.select().from(lockerAudits)).toHaveLength(0);
  });
});

describe('scheduleAudits', () => {
  let auditId: string;
  beforeAll(async () => {
    await t.db.insert(settings).values({ key: 'custody.audit', version: 1, value: SETTING });
  });
  it('one audit for the branch (lockers only), sample per locker, seed hash committed, seed not stored', async () => {
    // now = 10:00 IST Tue 1 Dec 2026 (2026-W49). Locker A: 3 lots × 50 % = 1.5 → ⌈1.5⌉ = 2; locker B: 1 × 50 % = 0.5 → 1 (and ≥ 1).
    // Sample = 3 of the 4 lots in lockers; the lot at the counter is not in scope.
    const r = await scheduleAuditsWith(t.db, new Date('2026-12-01T04:30:00Z'), { ...first, newAuditId: ids(1) });
    expect(r).toEqual({ created: 1, existing: 0, waitingForSettings: false });
    const [a] = await t.db.select().from(lockerAudits);
    auditId = a!.id;
    expect(a).toMatchObject({
      id: ids(1)(), ref: expect.stringMatching(/^AUD\d{6}$/), branchId, periodKey: '2026-W49', status: 'SCHEDULED', lotsInScope: 4, sampleSize: 3, seed: null,
      // randomInt → 0: the first day with window left (1 Dec) at its first minute (10:00 IST, as now); due 8 h later.
      windowFrom: new Date('2026-12-01T04:30:00Z'), windowTo: new Date('2026-12-01T12:30:00Z'), dueAt: new Date('2026-12-01T12:30:00Z'),
    });
    const seed = auditSeedFor(a!.id);
    expect(a!.seedHash).toBe(auditSeedHash(seed));
    const items = await t.db.select().from(lockerAuditItems).where(eq(lockerAuditItems.auditId, a!.id));
    // Anyone with the revealed seed re-derives the same sample from the stored population (selectSample per locker).
    const snap = a!.sampleRule as AuditSampleSnapshot;
    expect(snap.setting).toEqual(SETTING);
    expect(snap.lockersOnly).toBe(true);
    expect(rederiveAuditSample(snap, seed).sort()).toEqual(items.map((i) => i.lotId).sort());
    expect(selectSample(lotsA, seed, 2).every((id) => items.some((i) => i.lotId === id && i.locationId === lockerA))).toBe(true);
    expect(items.some((i) => i.lotId === lotsB[0] && i.locationId === lockerB)).toBe(true);
    // The scheduling audit row names no lot (the sample stays hidden).
    const [row] = await t.db.select().from(auditLog).where(and(eq(auditLog.entityId, a!.id), eq(auditLog.action, 'custody.audit_scheduled')));
    expect(JSON.stringify(row!.after)).not.toContain(lotsA[0]!);
  });
  it('idempotent per branch and period: a second run in the same week creates nothing', async () => {
    expect(await scheduleAuditsWith(t.db, new Date('2026-12-03T06:00:00Z'), { ...first, newAuditId: ids(2) })).toEqual({ created: 0, existing: 1, waitingForSettings: false });
    expect(await t.db.select().from(lockerAudits)).toHaveLength(1);
  });
  it('a branch with no lot in a locker gets no audit', async () => {
    await seedBranch(t.db, 'EMP');
    const r = await scheduleAuditsWith(t.db, new Date('2026-12-02T06:00:00Z'), { ...first, newAuditId: ids(3) });
    expect(r.created).toBe(0);
  });

  it('the list is hidden from everyone but the MD until the audit starts; before its window only the MD sees it at all', async () => {
    // A future audit (2099-W02, window not open): the Locker person and the OH cannot see it; the MD sees it with its items.
    const future = await scheduleAuditsWith(t.db, new Date('2099-01-06T04:30:00Z'), { ...first, newAuditId: ids(4) });
    expect(future.created).toBe(1);
    await expect(getAudit(t.db, locker.actor, ids(4)())).rejects.toBeInstanceOf(NotFoundError);
    await expect(getAudit(t.db, oh.actor, ids(4)())).rejects.toBeInstanceOf(NotFoundError);
    expect((await getAudit(t.db, md.actor, ids(4)())).items).toHaveLength(3);
    expect((await listAudits(t.db, locker.actor)).map((a) => a.id)).toEqual([auditId]);
    expect((await listAudits(t.db, md.actor)).map((a) => a.id)).toEqual([ids(4)(), auditId]);
    // The open-window audit: the Locker person sees "due by", but no lots.
    const d = await getAudit(t.db, locker.actor, auditId);
    expect(d).toMatchObject({ status: 'SCHEDULED', items: null, seed: null, dueAt: new Date('2026-12-01T12:30:00Z') });
    expect((await getAudit(t.db, compliance.actor, auditId)).items).toBeNull();
    // And a future audit cannot be started.
    await expect(startAudit(t.db, dev(locker, 'l1'), { auditId: ids(4)() })).rejects.toBeInstanceOf(NotFoundError);
  });

  it('start: the Locker person on their phone; the list is revealed; nobody else can start it again', async () => {
    await expect(startAudit(t.db, locker.actor, { auditId })).rejects.toThrow(/Sign in again on this phone/);
    await expect(startAudit(t.db, oh.actor, { auditId })).rejects.toBeInstanceOf(ForbiddenError);
    const d = await startAudit(t.db, dev(locker, 'l1'), { auditId });
    expect(d.status).toBe('IN_PROGRESS');
    expect(d.items).toHaveLength(3);
    expect((await getAudit(t.db, oh.actor, auditId)).items).toHaveLength(3);
    expect(d.startedByName).toBeTruthy();
    await expect(startAudit(t.db, dev(lockerOh, 'l2'), { auditId })).rejects.toThrow(/already started/);
    const [row] = await t.db.select().from(lockerAudits).where(eq(lockerAudits.id, auditId));
    expect(row).toMatchObject({ startedBy: locker.id, startedDeviceId: 'device-l1-0000000000000000' });
  });

  it('countersign: refused before every lot is recorded; never by the auditor (service) — the DB refuses it too', async () => {
    await expect(countersignAudit(t.db, dev(oh, 'oh'), { auditId })).rejects.toThrow(/weighed, marked missing or recorded as moved/);
    await expect(countersignAudit(t.db, dev(locker, 'l9'), { auditId })).rejects.toBeInstanceOf(ForbiddenError);
    // An audit started by someone holding both roles: they still cannot countersign their own audit.
    const both = await scheduleAuditsWith(t.db, new Date('2026-11-17T04:30:00Z'), { ...first, newAuditId: ids(5) });
    expect(both.created).toBe(1);
    await startAudit(t.db, dev(lockerOh, 'lo'), { auditId: ids(5)() });
    await expect(countersignAudit(t.db, dev(lockerOh, 'l3'), { auditId: ids(5)() })).rejects.toBeInstanceOf(TwoPersonViolation);
    const raw = await t.db.update(lockerAudits).set({ secondPersonId: lockerOh.id, secondPersonDeviceId: 'device-xx-0000000000000000', countersignedAt: new Date() })
      .where(eq(lockerAudits.id, ids(5)())).then(() => '', (e: { cause?: Error }) => e.cause?.message ?? '');
    expect(raw).toMatch(/locker_audits_two_people/);
  });

  it('cancel: MD only, with a reason; the seed is revealed and matches the committed hash; a cancelled audit cannot start', async () => {
    await expect(cancelAudit(t.db, oh.actor, { auditId: ids(4)(), reason: 'Branch closed' })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(cancelAudit(t.db, md.actor, { auditId: ids(4)(), reason: '' })).rejects.toBeInstanceOf(ValidationError);
    await cancelAudit(t.db, md.actor, { auditId: ids(4)(), reason: 'Branch closed for the festival' });
    const [a] = await t.db.select().from(lockerAudits).where(eq(lockerAudits.id, ids(4)()));
    expect(a).toMatchObject({ status: 'CANCELLED', cancelledBy: md.id, cancelReason: 'Branch closed for the festival', seed: auditSeedFor(ids(4)()) });
    expect(auditSeedHash(a!.seed!)).toBe(a!.seedHash);
    await expect(startAudit(t.db, dev(locker, 'l1'), { auditId: ids(4)() })).rejects.toThrow(/cancelled/);
    await expect(cancelAudit(t.db, md.actor, { auditId: ids(4)(), reason: 'Again' })).rejects.toThrow(/already closed/);
    // The DB refuses a seed that does not hash to the committed one.
    const raw = await t.db.update(lockerAudits).set({ status: 'CANCELLED', cancelledBy: md.id, cancelledAt: new Date(), cancelReason: 'x', seed: 'not-the-seed-0000000' })
      .where(eq(lockerAudits.id, ids(5)())).then(() => '', (e: { cause?: Error }) => e.cause?.message ?? '');
    expect(raw).toMatch(/does not match the committed seed hash/);
  });
});

describe('I3: the population behind the revealed seed', () => {
  it('after the reveal: every lot each locker held at creation, its sha256(seed:lot id) rank, whether sampled; the sample re-derives', async () => {
    // ids(4) was cancelled above (seed revealed): 4 lots in scope (3 in locker A, 1 in locker B), 3 sampled.
    const pop = await auditPopulation(t.db, md.actor, ids(4)());
    expect(pop).not.toBeNull();
    expect(pop!.seed).toBe(auditSeedFor(ids(4)()));
    expect(pop!.matches).toBe(true);
    expect(pop!.lots).toHaveLength(4);
    for (const l of pop!.lots) expect(l.rank).toBe(createHash('sha256').update(`${pop!.seed}:${l.lotId}`).digest('hex'));
    expect(pop!.lots.filter((l) => l.sampled)).toHaveLength(3);
    // Within each locker the lots are listed by rank; the sampled ones are the lowest ranks (locker A: 2 of 3).
    const a = pop!.lots.filter((l) => l.locationName === 'Locker A');
    expect(a.map((l) => l.rank)).toEqual([...a.map((l) => l.rank)].sort());
    expect(a.map((l) => l.sampled)).toEqual([true, true, false]);
    const sheets = auditReportSheets(await getAudit(t.db, md.actor, ids(4)()), pop, DEFAULT_AUDIT_REPORT_LABELS);
    expect(sheets.map((x) => x.sheet)).toEqual(['Report', 'Population']);
    expect(sheets[1]!.data).toHaveLength(1 + 4);
  });
  it('before the reveal there is no population for anyone, not even the MD (it would narrow the hidden sample)', async () => {
    expect(await auditPopulation(t.db, md.actor, ids(1)())).toBeNull();
    const sheets = auditReportSheets(await getAudit(t.db, md.actor, ids(1)()), null, DEFAULT_AUDIT_REPORT_LABELS);
    expect(sheets.map((x) => x.sheet)).toEqual(['Report']);
  });
});

describe('runAuditWatch', () => {
  it('due → the branch Locker staff once the window opens; overdue → the OH; idempotent', async () => {
    // At 21:00 IST on 1 Dec (15:30 UTC): audit 1 (due 18:00 IST) is in progress and overdue.
    const r1 = await runAuditWatch(t.db, new Date('2026-12-01T15:30:00Z'));
    expect(r1.waitingForSettings).toEqual([]);
    const overdue = await t.db.select().from(actionItems).where(eq(actionItems.kind, 'custody.auditOverdue'));
    expect(overdue.map((i) => i.assigneeRole)).toContain('OH');
    const r2 = await runAuditWatch(t.db, new Date('2026-12-01T15:30:00Z'));
    expect(r2.raised).toBe(0);
    // custody.audit is set now: its settingsMissing item was closed.
    const open = await t.db.select().from(actionItems)
      .where(and(eq(actionItems.dedupeKey, 'custody.settingsMissing:custody.audit'), isNull(actionItems.doneAt)));
    expect(open).toHaveLength(0);
  });
  it('raises custody.auditDue for a scheduled audit whose window has opened', async () => {
    const r = await scheduleAuditsWith(t.db, new Date('2026-11-24T04:30:00Z'), { ...first, newAuditId: ids(6) });
    expect(r.created).toBe(1);
    await runAuditWatch(t.db, new Date('2026-11-24T04:29:00Z')); // a minute before the window: nothing due yet
    expect(await t.db.select().from(actionItems).where(eq(actionItems.dedupeKey, `custody.auditDue:${ids(6)()}`))).toHaveLength(0);
    await runAuditWatch(t.db, new Date('2026-11-24T04:31:00Z'));
    const [due] = await t.db.select().from(actionItems).where(eq(actionItems.dedupeKey, `custody.auditDue:${ids(6)()}`));
    expect(due).toMatchObject({ kind: 'custody.auditDue', assigneeRole: 'LOCKER', branchId, href: `/custody/audits/${ids(6)()}` });
    await startAudit(t.db, dev(locker, 'l1'), { auditId: ids(6)() });
    const [after] = await t.db.select().from(actionItems).where(eq(actionItems.dedupeKey, `custody.auditDue:${ids(6)()}`));
    expect(after!.doneAt).not.toBeNull();
  });
});

describe('races (separate connections)', () => {
  it('two job runs at once create one audit per branch and period; two people starting it at once: one starts, the other is told', async () => {
    // Tue 3 Nov 2026, 10:00 IST (2026-W45): no audit yet for this period.
    const at = new Date('2026-11-03T04:30:00Z');
    const [before] = await t.db.select().from(counters).where(eq(counters.name, AUDIT_REF_COUNTER));
    const runs = await Promise.all([
      scheduleAuditsWith(t.db, at, { ...first, newAuditId: ids(7) }), scheduleAuditsWith(t.db, at, { ...first, newAuditId: ids(8) }),
    ]);
    expect(runs.map((r) => r.created).sort()).toEqual([0, 1]);
    expect(runs.map((r) => r.existing).sort()).toEqual([0, 1]);
    // The losing run took no audit number (no gap in AUD numbers).
    const [after] = await t.db.select().from(counters).where(eq(counters.name, AUDIT_REF_COUNTER));
    expect(after!.nextValue - before!.nextValue).toBe(1);
    const w45 = await t.db.select().from(lockerAudits).where(eq(lockerAudits.periodKey, '2026-W45'));
    expect(w45).toHaveLength(1);
    const items = await t.db.select().from(lockerAuditItems).where(eq(lockerAuditItems.auditId, w45[0]!.id));
    expect(items).toHaveLength(w45[0]!.sampleSize);
    expect(await t.db.select().from(auditLog).where(and(eq(auditLog.action, 'custody.audit_scheduled'), eq(auditLog.entityId, w45[0]!.id)))).toHaveLength(1);

    const starts = await Promise.allSettled([
      startAudit(t.db, dev(locker, 'r1'), { auditId: w45[0]!.id }), startAudit(t.db, dev(lockerOh, 'r2'), { auditId: w45[0]!.id }),
    ]);
    expect(starts.filter((s) => s.status === 'fulfilled')).toHaveLength(1);
    expect((starts.find((s) => s.status === 'rejected') as PromiseRejectedResult).reason.message).toMatch(/already started/);
    expect(await t.db.select().from(auditLog).where(and(eq(auditLog.action, 'custody.audit_started'), eq(auditLog.entityId, w45[0]!.id)))).toHaveLength(1);
  });
});

describe('the watch against a concurrent start', () => {
  it('a due alert is not raised for an audit started while the watch was reading it (no item left open for good)', async () => {
    const r = await scheduleAuditsWith(t.db, new Date('2026-10-27T04:30:00Z'), { ...first, newAuditId: ids(9) }); // 2026-W44
    expect(r.created).toBe(1);
    let release!: () => void;
    const gate = new Promise<void>((res) => { release = res; });
    let locked!: () => void;
    const holding = new Promise<void>((res) => { locked = res; });
    // Another connection starts the audit and holds its transaction open while the watch runs.
    const start = t.db.transaction(async (tx) => {
      await tx.select().from(lockerAudits).where(eq(lockerAudits.id, ids(9)())).for('update');
      await tx.update(lockerAudits).set({ status: 'IN_PROGRESS', startedBy: locker.id, startedAt: new Date(), startedDeviceId: 'device-zz-0000000000000000' })
        .where(eq(lockerAudits.id, ids(9)()));
      locked();
      await gate;
    });
    await holding;
    const watch = raiseDueAudits(t.db, new Date('2026-10-27T05:00:00Z'));
    await new Promise((res) => setTimeout(res, 300));
    release();
    await start;
    await watch;
    expect(await t.db.select().from(actionItems).where(eq(actionItems.dedupeKey, `custody.auditDue:${ids(9)()}`))).toHaveLength(0);
  });
});

describe('scheduling runs that overlap', () => {
  it('the losing run takes no audit number, even when both runs reach the counter together', async () => {
    const at = new Date('2026-09-29T04:30:00Z'); // Tue 29 Sep 2026, 10:00 IST (2026-W40)
    let release!: () => void;
    const gate = new Promise<void>((res) => { release = res; });
    let locked!: () => void;
    const holding = new Promise<void>((res) => { locked = res; });
    // Another connection holds the AUD counter so both runs get as far as taking a number before either commits.
    const hold = t.db.transaction(async (tx) => {
      await tx.select().from(counters).where(eq(counters.name, AUDIT_REF_COUNTER)).for('update');
      locked();
      await gate;
    });
    await holding;
    const [before] = await t.db.select().from(counters).where(eq(counters.name, AUDIT_REF_COUNTER));
    const runs = Promise.all([
      scheduleAuditsWith(t.db, at, { ...first, newAuditId: ids(10) }), scheduleAuditsWith(t.db, at, { ...first, newAuditId: ids(11) }),
    ]);
    await new Promise((res) => setTimeout(res, 400));
    release();
    await hold;
    expect((await runs).map((r) => r.created).sort()).toEqual([0, 1]);
    const [after] = await t.db.select().from(counters).where(eq(counters.name, AUDIT_REF_COUNTER));
    expect(after!.nextValue - before!.nextValue).toBe(1);
    expect(await t.db.select().from(lockerAudits).where(eq(lockerAudits.periodKey, '2026-W40'))).toHaveLength(1);
  });
});
