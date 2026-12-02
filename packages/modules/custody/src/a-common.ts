// Track A shared helpers: who may see a lot (custody.view scope), the person's device, the MD's "setting missing" item
// for A's settings, the GPS rule of a leg (custody.runnerLocation), staff look-ups and hand-over references. Small on
// purpose — settings are read only through the kernel's custodySettings().
import {
  and, counters, custodyHandovers, custodyLocations, eq, goldLots, inArray, isNull, or, sql, staff, staffRoles, type DbOrTx,
} from '@mmgc/db';
import { HANDOVER_REF_COUNTER, formatHandoverRef, type GeoInput, type HandoverLeg, type Role } from '@mmgc/domain';
import {
  ALL_BRANCH_ROLES, ForbiddenError, SETTINGS, ValidationError, branchScope, completeActionItemsByDedupeKey, createActionItem, rolesWith,
  type Actor, type Permission,
} from '@mmgc/platform';
import type { CustodySettings } from './types';

/** A SQL condition (drizzle's SQL, without depending on drizzle-orm here). */
export type SQL = NonNullable<ReturnType<typeof and>>;

/** The settings track A waits for, with the plain label the MD item shows ("An MD must set {setting} in Settings"). */
export const A_SETTING_LABELS = {
  'custody.handoverAlert': 'when unreceived hand-overs are escalated',
  'custody.counterToLocker': 'when gold at the counter is overdue for the locker',
  'custody.unfreeze': 'the unfreeze rules',
  // Integration (E): the tolerance reads 0 mg while unset (decision 28 Nov) — every difference freezes — so the MDs are
  // asked to choose it, like every other custody setting (closed once saved).
  'custody.weightToleranceMg': 'the weight tolerance (until it is set, any weight difference freezes the lot)',
} as const;
export type ASettingKey = keyof typeof A_SETTING_LABELS;

const settingsMissingKey = (key: ASettingKey) => `custody.settingsMissing:${key}`;

/** Raises (once — deduped per key) the MDs' "an MD must set … in Settings" item. True when a new item was raised. */
export async function raiseSettingsMissing(db: DbOrTx, key: ASettingKey): Promise<boolean> {
  const r = await createActionItem(db, {
    kind: 'custody.settingsMissing', assigneeRole: 'MD', href: '/admin/settings', dedupeKey: settingsMissingKey(key),
    params: { setting: A_SETTING_LABELS[key] },
  });
  return r !== null;
}

/** Closes that item once the setting is saved. Returns how many were closed. */
export const closeSettingsMissing = (db: DbOrTx, key: ASettingKey) => completeActionItemsByDedupeKey(db, settingsMissingKey(key));

/** The plain refusal while an A setting is unset (the registry's notSetMessage). */
export function settingNotSet(key: ASettingKey | 'custody.runnerLocation'): ValidationError {
  return new ValidationError(SETTINGS[key].notSetMessage ?? `An MD must set ${key} in Settings.`);
}

/** Custody steps need the server-made device id of this session (never a request value). */
export function requireDevice(actor: Actor): string {
  if (!actor.deviceId) {
    throw new ValidationError('Sign out and sign in again on this phone before recording gold custody (this sign-in has no device id).');
  }
  return actor.deviceId;
}

/** The roles of `actor` that grant `p`. */
const grantingRoles = (actor: Actor, p: Permission) => actor.roles.filter((r) => rolesWith(p).includes(r));

/** A person whose only role granting `p` is FIELD_RUNNER sees and gives only the gold they carry (or are due to receive). */
export function isRunnerOnly(actor: Actor, p: Permission): boolean {
  const g = grantingRoles(actor, p);
  return g.length > 0 && g.every((r) => r === 'FIELD_RUNNER');
}

/**
 * Hand-overs waiting for this person: named to them, or to one of their roles at a counter / locker they may act at
 * (their branch, or any branch for an all-branch role). Never ones they started themselves.
 */
export function pendingForMe(actor: Actor): SQL {
  const roles = grantingRoles(actor, 'custody.handover.receive');
  const anyBranch = roles.filter((r) => ALL_BRANCH_ROLES.has(r));
  const branchRoles = roles.filter((r) => !ALL_BRANCH_ROLES.has(r));
  const byRole: SQL[] = [];
  if (anyBranch.length) byRole.push(and(isNull(custodyHandovers.toStaffId), inArray(custodyHandovers.toRole, anyBranch))!);
  if (branchRoles.length) {
    byRole.push(and(
      isNull(custodyHandovers.toStaffId), inArray(custodyHandovers.toRole, branchRoles),
      sql`${custodyHandovers.toLocationId} IN (SELECT id FROM custody_locations WHERE branch_id = ${actor.branchId})`,
    )!);
  }
  return and(
    eq(custodyHandovers.status, 'PENDING_RECEIPT'),
    sql`${custodyHandovers.fromStaffId} <> ${actor.staffId}`,
    or(eq(custodyHandovers.toStaffId, actor.staffId), ...byRole)!,
  )!;
}

/**
 * custody.view scope over gold_lots: all-branch roles see every lot; others see the lots of their branch, the lots at a
 * counter / locker of their branch, the lots they hold and the lots on their way to them. A field runner (only) sees
 * the lots they hold and the lots on their way to them (plan §3.5).
 */
export function lotScope(actor: Actor): SQL | undefined {
  if (grantingRoles(actor, 'custody.view').length === 0) throw new ForbiddenError();
  if (branchScope(actor, 'custody.view') === null) return undefined;
  const mine = or(
    eq(goldLots.holderStaffId, actor.staffId),
    sql`EXISTS (SELECT 1 FROM ${custodyHandovers} WHERE ${custodyHandovers.lotId} = ${goldLots.id} AND ${pendingForMe(actor)})`,
  )!;
  if (isRunnerOnly(actor, 'custody.view')) return mine;
  return or(
    eq(goldLots.branchId, actor.branchId),
    sql`${goldLots.locationId} IN (SELECT id FROM ${custodyLocations} WHERE ${custodyLocations.branchId} = ${actor.branchId})`,
    mine,
  );
}

/** True when the lot is inside the actor's custody.view scope (NotFound for the caller otherwise — never "forbidden"). */
export async function lotVisible(db: DbOrTx, actor: Actor, lotId: string): Promise<boolean> {
  const [r] = await db.select({ id: goldLots.id }).from(goldLots).where(and(eq(goldLots.id, lotId), lotScope(actor)));
  return Boolean(r);
}

export interface StaffInfo {
  id: string;
  name: string;
  branchId: string;
  active: boolean;
  roles: Role[];
}

export async function staffInfo(db: DbOrTx, ids: readonly (string | null | undefined)[]): Promise<Map<string, StaffInfo>> {
  const list = [...new Set(ids.filter((x): x is string => Boolean(x)))];
  const out = new Map<string, StaffInfo>();
  if (!list.length) return out;
  const rows = await db.select({ id: staff.id, name: staff.name, branchId: staff.branchId, active: staff.active, role: staffRoles.role })
    .from(staff).leftJoin(staffRoles, eq(staffRoles.staffId, staff.id)).where(inArray(staff.id, list));
  for (const r of rows) {
    const s = out.get(r.id) ?? { id: r.id, name: r.name, branchId: r.branchId, active: r.active, roles: [] };
    if (r.role) s.roles.push(r.role);
    out.set(r.id, s);
  }
  return out;
}

/** Whether a person (by their roles and branch) may receive at a place of `branchId` (null = a person, any branch). */
export function mayReceiveAt(s: StaffInfo, branchId: string | null): boolean {
  const roles = s.roles.filter((r) => rolesWith('custody.handover.receive').includes(r));
  if (!s.active || roles.length === 0) return false;
  return branchId === null || s.branchId === branchId || roles.some((r) => ALL_BRANCH_ROLES.has(r));
}

/** Next hand-over reference (HO000001) from the seeded `custody.handover` counter. Call inside the starting transaction. */
export async function nextHandoverRef(db: DbOrTx): Promise<string> {
  const [r] = await db.update(counters).set({ nextValue: sql`${counters.nextValue} + 1` }).where(eq(counters.name, HANDOVER_REF_COUNTER))
    .returning({ issued: sql<number>`${counters.nextValue} - 1` });
  if (!r) throw new Error('The hand-over number counter is missing');
  return formatHandoverRef(Number(r.issued));
}

/**
 * The GPS rule of one side of a leg (PDF §9.3: location is recorded on legs with a person carrying the gold). A leg
 * with no STAFF side records nothing (NOT_REQUIRED). Otherwise custody.runnerLocation decides: unset → refused (the
 * MD must choose); a position (OK) is always fine; DENIED / UNAVAILABLE → REFUSE refuses, ALLOW_WITH_REASON_AND_ALERT
 * needs the person's reason and the OH is told (custody.locationUnavailable). Returns the geo to record and whether to
 * alert.
 */
export function checkGeo(leg: HandoverLeg, geo: GeoInput, s: Pick<CustodySettings, 'runnerLocation'>): { geo: GeoInput; alert: boolean } {
  if (!leg.gpsRequired) return { geo: { status: 'NOT_REQUIRED' }, alert: false };
  if (!s.runnerLocation) throw settingNotSet('custody.runnerLocation');
  if (geo.status === 'OK') return { geo, alert: false };
  if (geo.status === 'NOT_REQUIRED' || s.runnerLocation.whenUnavailable === 'REFUSE') {
    throw new ValidationError('This step needs your phone\'s location. Turn on location for this app and try again.', { geo: 'Turn on location' });
  }
  if (!geo.reason || geo.reason.trim().length < 3) {
    throw new ValidationError('Your phone has no location: say why (at least 3 characters).', { geo: 'Say why there is no location' });
  }
  return { geo, alert: true };
}

/** Raises the OH's "moved without a phone location" item for a lot (one per hand-over side). */
export async function raiseLocationUnavailable(
  db: DbOrTx, lot: { id: string; lotNo: string; branchId: string }, handoverId: string, side: 'start' | 'receive',
): Promise<void> {
  await createActionItem(db, {
    kind: 'custody.locationUnavailable', assigneeRole: 'OH', branchId: lot.branchId, entityType: 'gold_lot', entityId: lot.id,
    href: `/custody/lots/${lot.id}`, params: { lotNo: lot.lotNo }, dedupeKey: `custody.locationUnavailable:${handoverId}:${side}`,
  });
}

/** The constraint name of the first unique violation (23505) in the cause chain, if any. */
export function uniqueConstraint(e: unknown): string | undefined {
  let cur: unknown = e;
  for (let depth = 0; depth < 5 && typeof cur === 'object' && cur !== null; depth++) {
    if ((cur as { code?: unknown }).code === '23505') return (cur as { constraint?: string }).constraint;
    cur = (cur as { cause?: unknown }).cause;
  }
  return undefined;
}

/** Postgres unique violation (23505) anywhere in the cause chain. */
export function isUniqueViolation(e: unknown): boolean {
  let cur: unknown = e;
  for (let depth = 0; depth < 5 && typeof cur === 'object' && cur !== null; depth++) {
    if ((cur as { code?: unknown }).code === '23505') return true;
    cur = (cur as { cause?: unknown }).cause;
  }
  return false;
}
