// Track B: what the audit screens need beyond getAudit — the auditor's run sheet (each sampled lot's reference weight,
// for the live "difference vs reference" readout; hidden exactly like the list), the population behind the revealed
// seed (so anyone can re-derive the sample), and the report as .xlsx.
import { createHash } from 'node:crypto';
import writeXlsxFile, { type Sheet } from 'write-excel-file/node';
import { branches, custodyLocations, eq, goldLots, inArray, lockerAuditItems, lockerAudits, staff, type DbOrTx } from '@mmgc/db';
import { can, recordAudit, type Actor } from '@mmgc/platform';
import { auditMovedLots, getAudit, rederiveAuditSample, type AuditMovedLot, type AuditSampleSnapshot } from './audits';
import { custodySettings } from './core';
import { todayIST, type AuditItemResult, type Role } from '@mmgc/domain';
import type { AuditDetail } from './types';

export interface AuditRunLot {
  itemId: string;
  referenceGrossMg: number;
  referenceNetMg: number;
  /** Where the custody record puts the lot when it is no longer at a counter / locker of the audit's branch (null = here). */
  movedTo: { kind: 'COUNTER' | 'LOCKER' | 'STAFF' | 'INSTITUTION' | 'CUSTOMER' | 'EXTERNAL_LENDER' | 'EXTERNAL_BUYER'; locationName: string | null; branchCode: string | null; staffName: string | null } | null;
  /**
   * Where the custody record puts the lot when it is still at a counter / locker of the audit's branch but not the one it
   * was sampled in (moved to the counter or re-shelved after the audit was planned): the auditor weighs it there. Null when
   * it is where it was sampled, or when it has left the branch (movedTo).
   */
  nowAt: { kind: 'COUNTER' | 'LOCKER'; locationName: string } | null;
}

export interface AuditRunSheet {
  lots: AuditRunLot[];
  toleranceMg: number;
  /** custody.weightToleranceMg not set: any difference freezes (show the banner). */
  toleranceUnset: boolean;
}

/** The reference weights of an audit's sampled lots — only when getAudit shows the actor the items (null otherwise). */
export async function auditRunSheet(db: DbOrTx, actor: Actor, auditId: string): Promise<AuditRunSheet | null> {
  const a = await getAudit(db, actor, auditId);
  if (!a.items) return null;
  const rows = a.items.length
    ? await db.select({
      itemId: lockerAuditItems.id, referenceGrossMg: goldLots.referenceGrossMg, referenceNetMg: goldLots.referenceNetMg, location: goldLots.location,
      sampledLocationId: lockerAuditItems.locationId, locationId: goldLots.locationId,
      locationName: custodyLocations.name, locationKind: custodyLocations.kind, branchId: custodyLocations.branchId, branchCode: branches.code, staffName: staff.name,
    })
      .from(lockerAuditItems).innerJoin(goldLots, eq(goldLots.id, lockerAuditItems.lotId))
      .leftJoin(custodyLocations, eq(custodyLocations.id, goldLots.locationId))
      .leftJoin(branches, eq(branches.id, custodyLocations.branchId))
      .leftJoin(staff, eq(staff.id, goldLots.holderStaffId))
      .where(inArray(lockerAuditItems.id, a.items.map((i) => i.id)))
    : [];
  const s = await custodySettings(db);
  const lots = rows.map((r) => {
    // At a counter / locker of the audit's branch (the kind), or null when the record puts it anywhere else.
    const hereAt = (r.location === 'COUNTER' || r.location === 'LOCKER') && r.branchId === a.branchId ? r.location : null;
    return {
      itemId: r.itemId, referenceGrossMg: r.referenceGrossMg, referenceNetMg: r.referenceNetMg,
      movedTo: hereAt ? null : { kind: r.location, locationName: r.locationName, branchCode: r.branchCode, staffName: r.staffName },
      nowAt: hereAt && r.locationId !== r.sampledLocationId ? { kind: hereAt, locationName: r.locationName ?? '—' } : null,
    };
  });
  return { lots, toleranceMg: s.weightToleranceMg, toleranceUnset: !s.toleranceSet };
}

/** One lot of the population an audit's sample was drawn from (per locker, at creation). */
export interface AuditPopulationLot {
  locationName: string;
  lotNo: string;
  lotId: string;
  /** sha256(`${seed}:${lotId}`), hex: each locker's lots in ascending rank, the first n were sampled. */
  rank: string;
  sampled: boolean;
}

export interface AuditPopulation {
  seed: string;
  /** The sample re-derived from the seed and this population (rederiveAuditSample) is exactly the audit's sampled lots. */
  matches: boolean;
  /** Per locker (by name), each locker's lots by rank. */
  lots: AuditPopulationLot[];
}

/**
 * The population behind a revealed seed — only once the audit is completed or cancelled (before that it would narrow the
 * hidden sample, so it is null for everyone, the MD included). Visibility as getAudit.
 */
export async function auditPopulation(db: DbOrTx, actor: Actor, auditId: string): Promise<AuditPopulation | null> {
  const a = await getAudit(db, actor, auditId);
  if (!a.seed) return null;
  const seed = a.seed;
  const [row] = await db.select({ sampleRule: lockerAudits.sampleRule }).from(lockerAudits).where(eq(lockerAudits.id, auditId));
  const snapshot = row!.sampleRule as AuditSampleSnapshot;
  const lotIds = snapshot.population.flatMap((p) => p.lotIds);
  const lotNos = new Map(lotIds.length
    ? (await db.select({ id: goldLots.id, lotNo: goldLots.lotNo }).from(goldLots).where(inArray(goldLots.id, lotIds))).map((l) => [l.id, l.lotNo] as const)
    : []);
  const locIds = snapshot.population.map((p) => p.locationId);
  const locNames = new Map(locIds.length
    ? (await db.select({ id: custodyLocations.id, name: custodyLocations.name }).from(custodyLocations).where(inArray(custodyLocations.id, locIds)))
      .map((l) => [l.id, l.name] as const)
    : []);
  const sampled = new Set((await db.select({ lotId: lockerAuditItems.lotId }).from(lockerAuditItems).where(eq(lockerAuditItems.auditId, auditId))).map((i) => i.lotId));
  const rederived = rederiveAuditSample(snapshot, seed);
  const matches = rederived.length === sampled.size && rederived.every((id) => sampled.has(id));
  const rank = (lotId: string) => createHash('sha256').update(`${seed}:${lotId}`).digest('hex');
  const lots = snapshot.population
    .map((p) => ({ name: locNames.get(p.locationId) ?? '—', lots: [...new Set(p.lotIds)].map((lotId) => ({ lotId, rank: rank(lotId) })) }))
    .sort((x, y) => x.name.localeCompare(y.name))
    .flatMap((p) => p.lots.sort((x, y) => (x.rank < y.rank ? -1 : x.rank > y.rank ? 1 : 0)).map((l) => ({
      locationName: p.name, lotNo: lotNos.get(l.lotId) ?? '—', lotId: l.lotId, rank: l.rank, sampled: sampled.has(l.lotId),
    })));
  return { seed, matches, lots };
}

/** The report's words (the route passes them from messages/en/audits.json; English defaults for tests and scripts). */
export interface AuditReportLabels {
  sheetReport: string;
  sheetPopulation: string;
  audit: string;
  period: string;
  status: string;
  statuses: Record<AuditDetail['status'], string>;
  inScope: string;
  sampled: string;
  seedHash: string;
  seed: string;
  seedHidden: string;
  startedBy: string;
  countersignedBy: string;
  rederived: string;
  rederivedYes: string;
  rederivedNo: string;
  lot: string;
  locker: string;
  result: string;
  results: Record<AuditItemResult | 'NONE', string>;
  differenceMg: string;
  countersigned: string;
  movedSection: string;
  sampledIn: string;
  whereNow: string;
  /** The date column of the MOVED section: the last custody event of the lot (AuditMovedLot.lastEventAt). */
  lastEventOn: string;
  /** Short month names, January first (the dates in the report: "1 Dec 2026"). */
  months: readonly string[];
  /** Where a MOVED lot is now: a counter / locker (with its branch), a person, the customer, an institution. */
  place: { at: string; with: string; customer: string; institution: string };
  lotId: string;
  rank: string;
  inSample: string;
  yes: string;
  no: string;
}

export const DEFAULT_AUDIT_REPORT_LABELS: AuditReportLabels = {
  sheetReport: 'Report', sheetPopulation: 'Population', audit: 'Audit', period: 'Period', status: 'Status',
  statuses: { SCHEDULED: 'Due', IN_PROGRESS: 'In progress', AWAITING_COUNTERSIGN: 'To countersign', COMPLETED: 'Completed', CANCELLED: 'Cancelled' },
  inScope: 'Lots in the lockers', sampled: 'Lots sampled', seedHash: 'Seed hash (sha256, committed when the audit was created)', seed: 'Seed (revealed)',
  seedHidden: 'Not revealed yet', startedBy: 'Audited by', countersignedBy: 'Countersigned by',
  rederived: 'Sample re-derived from the seed', rederivedYes: 'Matches the lots audited', rederivedNo: 'Does NOT match the lots audited',
  lot: 'Lot', locker: 'Locker', result: 'Result',
  results: { MATCH: 'Matches', MISMATCH: 'Differs — frozen', MISSING: 'Not found — frozen', MOVED: 'Moved since planned', NONE: 'Not recorded' },
  differenceMg: 'Difference (mg)', countersigned: 'Countersigned', movedSection: 'Moved since the audit was planned', sampledIn: 'Sampled in',
  whereNow: 'Where it is now (custody record)', lastEventOn: 'Last custody event',
  months: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
  place: { at: '{name} ({branch})', with: 'With {name}', customer: 'Returned to the customer', institution: 'At an institution' }, lotId: 'Lot id', rank: 'sha256(seed:lot id)', inSample: 'Sampled', yes: 'Yes', no: 'No',
};

/** "1 Dec 2026" (IST), with the month names the caller passes (the route's, from messages). */
export function istDayLabel(at: Date, months: readonly string[] = DEFAULT_AUDIT_REPORT_LABELS.months): string {
  const [y, m, d] = todayIST(at).split('-').map(Number) as [number, number, number];
  return `${d} ${months[m - 1] ?? m} ${y}`;
}

/** Where a MOVED lot is now, in words ({name} / {branch} filled from the record). */
export function movedPlaceText(m: Pick<AuditMovedLot, 'toKind' | 'toLocationName' | 'toBranchCode' | 'toStaffName'>, l: AuditReportLabels['place']): string {
  const fill = (tpl: string, v: Record<string, string>) => tpl.replace(/\{(\w+)\}/g, (_, k: string) => v[k] ?? '');
  if (m.toKind === 'LOCATION') return fill(l.at, { name: m.toLocationName ?? '—', branch: m.toBranchCode ?? '—' });
  if (m.toKind === 'STAFF') return fill(l.with, { name: m.toStaffName ?? '—' });
  if (m.toKind === 'CUSTOMER') return l.customer;
  return l.institution;
}

/**
 * The workbook: the report sheet (with the MOVED lots in their own section), and — once the seed is revealed — the
 * population sheet. Pure (tested directly).
 */
export function auditReportSheets(
  a: AuditDetail, pop: AuditPopulation | null, l: AuditReportLabels, moved: readonly AuditMovedLot[] = [],
): Sheet<Buffer>[] {
  const bold = (value: string) => ({ value, fontWeight: 'bold' as const });
  const head = (label: string, value: string | number) => [bold(label), { value }];
  const report = [
    head(l.audit, a.ref),
    head(l.period, a.periodKey),
    head(l.status, l.statuses[a.status]),
    head(l.inScope, a.lotsInScope),
    head(l.sampled, a.sampleSize),
    head(l.seedHash, a.seedHash),
    head(l.seed, a.seed ?? l.seedHidden),
    ...(pop ? [head(l.rederived, pop.matches ? l.rederivedYes : l.rederivedNo)] : []),
    head(l.startedBy, a.startedByName ?? '—'),
    head(l.countersignedBy, a.secondPersonName ?? '—'),
    [],
    [l.lot, l.locker, l.result, l.differenceMg, l.countersigned].map(bold),
    ...(a.items ?? []).map((i) => [
      { value: i.lotNo }, { value: i.locationName }, { value: l.results[i.result ?? 'NONE'] },
      i.differenceMg === null ? { value: '' } : { value: i.differenceMg, type: Number }, { value: i.countersigned ? l.yes : l.no },
    ]),
    ...(moved.length ? [
      [],
      [bold(l.movedSection)],
      [l.lot, l.sampledIn, l.whereNow, l.lastEventOn].map(bold),
      ...moved.map((m) => [{ value: m.lotNo }, { value: m.sampledAt }, { value: movedPlaceText(m, l.place) }, { value: istDayLabel(m.lastEventAt, l.months) }]),
    ] : []),
  ];
  const sheets: Sheet<Buffer>[] = [{ data: report, sheet: l.sheetReport, columns: [{ width: 28 }, { width: 22 }, { width: 26 }, { width: 16 }, { width: 14 }] }];
  if (pop) {
    sheets.push({
      sheet: l.sheetPopulation,
      columns: [{ width: 22 }, { width: 14 }, { width: 38 }, { width: 66 }, { width: 10 }],
      data: [
        [l.locker, l.lot, l.lotId, l.rank, l.inSample].map(bold),
        ...pop.lots.map((x) => [{ value: x.locationName }, { value: x.lotNo }, { value: x.lotId }, { value: x.rank }, { value: x.sampled ? l.yes : l.no }]),
      ],
    });
  }
  return sheets;
}

/** The audit's report as .xlsx (report + population once revealed). Visibility as getAudit. Audited. */
export async function exportAuditReport(
  db: DbOrTx, actor: Actor, auditId: string, labels: AuditReportLabels = DEFAULT_AUDIT_REPORT_LABELS,
): Promise<{ fileName: string; bytes: Uint8Array }> {
  const a = await getAudit(db, actor, auditId);
  const pop = await auditPopulation(db, actor, auditId);
  const moved = await auditMovedLots(db, actor, auditId);
  const bytes = new Uint8Array(await writeXlsxFile(auditReportSheets(a, pop, labels, moved)).toBuffer());
  await recordAudit(db, {
    actorStaffId: actor.staffId, action: 'custody.audit_exported', entityType: 'locker_audit', entityId: a.id, after: { ref: a.ref }, ip: actor.ip,
  });
  return { fileName: `${a.ref}.xlsx`, bytes };
}

/** What the audit page may offer this person (the services re-check every one of these). */
export interface AuditActions {
  canStart: boolean;
  /** This person started the audit (they record its lots). */
  isAuditor: boolean;
  /** …and is on the phone they started it on. */
  onAuditDevice: boolean;
  canCountersign: boolean;
  canCancel: boolean;
  /** The session has no device id (signed in before Stage 4): custody steps ask to sign in again. */
  deviceMissing: boolean;
}

export async function auditActions(db: DbOrTx, actor: Actor, auditId: string, now = new Date()): Promise<AuditActions> {
  const [a] = await db.select({
    status: lockerAudits.status, branchId: lockerAudits.branchId, startedBy: lockerAudits.startedBy, startedDeviceId: lockerAudits.startedDeviceId,
    windowFrom: lockerAudits.windowFrom, sampleRule: lockerAudits.sampleRule,
  }).from(lockerAudits).where(eq(lockerAudits.id, auditId));
  const none = { canStart: false, isAuditor: false, onAuditDevice: false, canCountersign: false, canCancel: false, deviceMissing: !actor.deviceId };
  if (!a) return none;
  const roles = (a.sampleRule as AuditSampleSnapshot).setting.secondPersonRoles as readonly Role[];
  return {
    ...none,
    canStart: a.status === 'SCHEDULED' && a.windowFrom <= now && can(actor, 'custody.audit.run', { branchId: a.branchId }),
    isAuditor: a.status === 'IN_PROGRESS' && a.startedBy === actor.staffId,
    onAuditDevice: !!actor.deviceId && a.startedDeviceId === actor.deviceId,
    canCountersign: a.status === 'AWAITING_COUNTERSIGN' && a.startedBy !== actor.staffId && can(actor, 'custody.audit.countersign', { branchId: a.branchId })
      && actor.roles.some((r) => roles.includes(r)),
    canCancel: (a.status === 'SCHEDULED' || a.status === 'IN_PROGRESS' || a.status === 'AWAITING_COUNTERSIGN') && can(actor, 'custody.audit.schedule', { branchId: a.branchId }),
  };
}
