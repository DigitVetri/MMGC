// Track C shared helpers: the three settings track C waits for (custody.settingsMissing raise / close), the runner-
// location rule (custody.runnerLocation, Q10) as one pure decision plus its OH alert, and the runner-only checks.
// Settings themselves are read only through the kernel's custodySettings() — one mechanism.
import type { DbOrTx } from '@mmgc/db';
import type { GeoInput, RunnerLocationSetting } from '@mmgc/domain';
import { ForbiddenError, SETTINGS, completeActionItemsByDedupeKey, createActionItem, type Actor } from '@mmgc/platform';

/** The settings track C waits for, with the plain label the MD item shows ("An MD must set {setting} in Settings"). */
export const C_SETTING_LABELS = {
  'custody.transitAlert': 'when gold in transit is escalated',
  'custody.runnerLocation': 'what happens when a runner\'s phone has no location',
  'custody.syncConflict': 'whether an offline sync conflict freezes the lot',
} as const;
export type CSettingKey = keyof typeof C_SETTING_LABELS;
export const C_SETTING_KEYS = Object.keys(C_SETTING_LABELS) as CSettingKey[];

const settingsMissingKey = (key: CSettingKey) => `custody.settingsMissing:${key}`;

/** Raises (once — deduped per key, MD role) the "An MD must set … in Settings" item. True when a new item was raised. */
export async function raiseSettingsMissing(db: DbOrTx, key: CSettingKey): Promise<boolean> {
  const r = await createActionItem(db, {
    kind: 'custody.settingsMissing', assigneeRole: 'MD', href: '/admin/settings', dedupeKey: settingsMissingKey(key),
    params: { setting: C_SETTING_LABELS[key] },
  });
  return r !== null;
}

/** Closes that item once the setting is saved. Returns how many were closed. */
export const closeSettingsMissing = (db: DbOrTx, key: CSettingKey): Promise<number> => completeActionItemsByDedupeKey(db, settingsMissingKey(key));

/** Field steps (the /field app, offline sync) are the runner's own steps (Q9 answer (a)): only a FIELD_RUNNER takes them. */
export function assertFieldRunner(actor: Actor): void {
  if (!actor.roles.includes('FIELD_RUNNER')) throw new ForbiddenError();
}

/** A person whose only custody.view role is FIELD_RUNNER sees only the gold they carry (contract §3: custody.view). */
export const isRunnerOnly = (actor: Actor): boolean => actor.roles.length > 0 && actor.roles.every((r) => r === 'FIELD_RUNNER');

export type RunnerLocationDecision =
  | { ok: true; alert: false }
  | { ok: true; alert: true; reason: string }
  | { ok: false; code: 'SETTING_NOT_SET' | 'LOCATION_REFUSED' | 'LOCATION_REASON_MISSING' | 'LOCATION_NOT_TAKEN'; message: string };

/** The least a typed "why there is no location" must say (the same minimum as every other custody note). */
export const LOCATION_REASON_MIN = 3;

/**
 * custody.runnerLocation for one side of a leg (Q10). `gpsRequired` comes from HANDOVER_LEGS (any leg with a person
 * side). While the setting is unset every such leg is refused (plan §3.6), whatever the phone sent. With a location the
 * leg goes ahead. Without one: REFUSE refuses; ALLOW_WITH_REASON_AND_ALERT needs a typed reason and alerts the OH.
 * A leg that needs a location but was sent as NOT_REQUIRED was never located: refused (the phone must try).
 */
export function runnerLocationDecision(rule: RunnerLocationSetting | null, gpsRequired: boolean, geo: GeoInput): RunnerLocationDecision {
  if (!gpsRequired) return { ok: true, alert: false };
  if (!rule) return { ok: false, code: 'SETTING_NOT_SET', message: SETTINGS['custody.runnerLocation'].notSetMessage! };
  if (geo.status === 'OK') return { ok: true, alert: false };
  if (geo.status === 'NOT_REQUIRED') {
    return { ok: false, code: 'LOCATION_NOT_TAKEN', message: 'This step needs the phone\'s location. Allow location for this app and try again.' };
  }
  if (rule.whenUnavailable === 'REFUSE') {
    return { ok: false, code: 'LOCATION_REFUSED', message: 'Turn on location on this phone (and allow it for this app), then try again. Gold cannot move without it.' };
  }
  const reason = geo.reason?.trim() ?? '';
  if (reason.length < LOCATION_REASON_MIN) {
    return { ok: false, code: 'LOCATION_REASON_MISSING', message: `Say why the phone has no location (at least ${LOCATION_REASON_MIN} characters).` };
  }
  return { ok: true, alert: true, reason };
}

/**
 * The OH alert for a runner leg recorded without a location (ALLOW_WITH_REASON_AND_ALERT): custody.locationUnavailable
 * for the lot's branch OH (a person closes it after checking), deduped per step.
 */
export async function raiseLocationUnavailable(
  db: DbOrTx, input: { lotId: string; lotNo: string; branchId: string; dedupeSuffix: string },
): Promise<void> {
  await createActionItem(db, {
    kind: 'custody.locationUnavailable', assigneeRole: 'OH', branchId: input.branchId, entityType: 'gold_lot', entityId: input.lotId,
    href: `/custody/transit`, params: { lotNo: input.lotNo }, dedupeKey: `custody.locationUnavailable:${input.dedupeSuffix}`,
  });
}

/** The first Postgres error code in an error's cause chain (drizzle wraps pg errors). */
export function pgCode(e: unknown): string | undefined {
  let cur: unknown = e;
  for (let depth = 0; depth < 6 && typeof cur === 'object' && cur !== null; depth++) {
    const code = (cur as { code?: unknown }).code;
    if (typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code)) return code;
    cur = (cur as { cause?: unknown }).cause;
  }
  return undefined;
}

/** The constraint named by a Postgres error in the cause chain (unique / check violations). */
export function pgConstraint(e: unknown): string | undefined {
  let cur: unknown = e;
  for (let depth = 0; depth < 6 && typeof cur === 'object' && cur !== null; depth++) {
    const c = (cur as { constraint?: unknown }).constraint;
    if (typeof c === 'string') return c;
    cur = (cur as { cause?: unknown }).cause;
  }
  return undefined;
}
