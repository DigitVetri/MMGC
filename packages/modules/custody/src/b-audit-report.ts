// Track B: what the audit screens need beyond getAudit — the auditor's run sheet (each sampled lot's reference weight,
// for the live "difference vs reference" readout; hidden exactly like the list) and the report as .xlsx.
import writeXlsxFile from 'write-excel-file/node';
import { eq, goldLots, inArray, lockerAuditItems, lockerAudits, type DbOrTx } from '@mmgc/db';
import type { Role } from '@mmgc/domain';
import { can, recordAudit, type Actor } from '@mmgc/platform';
import { getAudit, type AuditSampleSnapshot } from './audits';
import { custodySettings } from './core';

export interface AuditRunLot {
  itemId: string;
  referenceGrossMg: number;
  referenceNetMg: number;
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
    ? await db.select({ itemId: lockerAuditItems.id, referenceGrossMg: goldLots.referenceGrossMg, referenceNetMg: goldLots.referenceNetMg })
      .from(lockerAuditItems).innerJoin(goldLots, eq(goldLots.id, lockerAuditItems.lotId))
      .where(inArray(lockerAuditItems.id, a.items.map((i) => i.id)))
    : [];
  const s = await custodySettings(db);
  return { lots: rows, toleranceMg: s.weightToleranceMg, toleranceUnset: !s.toleranceSet };
}

const RESULT_LABEL = { MATCH: 'Matches', MISMATCH: 'Does not match — frozen', MISSING: 'Not found — frozen' } as const;

/** The completed (or cancelled) audit's report as .xlsx: the plan, the revealed seed, every sampled lot. Audited. */
export async function exportAuditReport(db: DbOrTx, actor: Actor, auditId: string): Promise<{ fileName: string; bytes: Uint8Array }> {
  const a = await getAudit(db, actor, auditId);
  const head = (label: string, value: string | number) => [{ value: label, fontWeight: 'bold' as const }, { value }];
  const data = [
    head('Audit', a.ref),
    head('Period', a.periodKey),
    head('Status', a.status),
    head('Lots in the lockers', a.lotsInScope),
    head('Lots sampled', a.sampleSize),
    head('Seed hash (sha256, committed when the audit was created)', a.seedHash),
    head('Seed (revealed)', a.seed ?? 'Not revealed yet'),
    head('Started by', a.startedByName ?? '—'),
    head('Countersigned by', a.secondPersonName ?? '—'),
    [],
    ['Lot', 'Locker', 'Result', 'Difference (mg)', 'Countersigned'].map((value) => ({ value, fontWeight: 'bold' as const })),
    ...(a.items ?? []).map((i) => [
      { value: i.lotNo }, { value: i.locationName }, { value: i.result ? RESULT_LABEL[i.result] : 'Not recorded' },
      i.differenceMg === null ? { value: '' } : { value: i.differenceMg, type: Number }, { value: i.countersigned ? 'Yes' : 'No' },
    ]),
  ];
  const bytes = new Uint8Array(await writeXlsxFile(data, { columns: [{ width: 28 }, { width: 22 }, { width: 26 }, { width: 16 }, { width: 14 }] }).toBuffer());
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
