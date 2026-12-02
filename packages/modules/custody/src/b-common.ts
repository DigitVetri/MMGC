// Track B shared helpers: the custody.settingsMissing item, the device-id rule and the "runner sees only their own
// gold" rule for location reads. Small on purpose — the settings themselves are read only through custodySettings().
import type { DbOrTx } from '@mmgc/db';
import { createActionItem, completeActionItemsByDedupeKey, ForbiddenError, ValidationError, rolesWith, type Actor, type Permission } from '@mmgc/platform';

/** The two settings track B waits for, with the plain label the MD item shows ("An MD must set {setting} in Settings"). */
export const B_SETTING_LABELS = {
  'custody.audit': 'the surprise audit rules',
  'custody.openingLots': 'what happens when an opening weighing differs from the sheet',
} as const;
export type BSettingKey = keyof typeof B_SETTING_LABELS;

const settingsMissingKey = (key: BSettingKey) => `custody.settingsMissing:${key}`;

/** Raises (once — deduped per key) the MDs' "an MD must set … in Settings" item. True when a new item was raised. */
export async function raiseSettingsMissing(db: DbOrTx, key: BSettingKey): Promise<boolean> {
  const r = await createActionItem(db, {
    kind: 'custody.settingsMissing', assigneeRole: 'MD', href: '/admin/settings', dedupeKey: settingsMissingKey(key),
    params: { setting: B_SETTING_LABELS[key] },
  });
  return r !== null;
}

/** Closes that item once the setting is saved. Returns how many were closed. */
export const closeSettingsMissing = (db: DbOrTx, key: BSettingKey) => completeActionItemsByDedupeKey(db, settingsMissingKey(key));

/** Custody two-person steps need the server-made device id of this session (never a request value). */
export function requireDevice(actor: Actor): string {
  if (!actor.deviceId) throw new ValidationError('Sign in again on this phone before you do this, so the app knows which device you are using.');
  return actor.deviceId;
}

/** A person whose only role granting `p` is FIELD_RUNNER sees only the gold they carry (track C) — not a whole locker. */
export function assertNotRunnerOnly(actor: Actor, p: Permission): void {
  const granting = actor.roles.filter((r) => rolesWith(p).includes(r));
  if (granting.length > 0 && granting.every((r) => r === 'FIELD_RUNNER')) throw new ForbiddenError();
}
