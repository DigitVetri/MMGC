import { desc, eq, isUniqueViolation, settings, staff, type DbOrTx } from '@mmgc/db';
import { completeActionItemsByDedupeKey } from '../action-items';
import { recordAudit } from '../audit';
import { ConflictError, DomainError, NotFoundError, StaleEditError } from '../errors';
import { assertCan, type Actor } from '../permissions';
import {
  CUSTODY_SETTING_KEYS, SETTINGS, SETTING_KEYS, isSettingKey, parseSettingValue, settingSchema, type RequiredSettingKey, type SettingKey, type SettingValue,
} from './registry';

function assertKnown(key: unknown): asserts key is SettingKey {
  if (!isSettingKey(key)) throw new NotFoundError('Unknown setting.');
}

/** Stored value if it still passes the current rules; otherwise the default (never breaks reads). */
function readStored<K extends SettingKey>(key: K, version: number, value: unknown): SettingValue<K> {
  const r = settingSchema(key).safeParse(value);
  if (r.success) return r.data;
  console.warn(`Setting "${key}" version ${version} no longer passes validation; using the default.`);
  return structuredClone(SETTINGS[key].default) as SettingValue<K>;
}

export async function getSetting<K extends SettingKey>(db: DbOrTx, key: K): Promise<SettingValue<K>> {
  assertKnown(key);
  const [row] = await db
    .select({ value: settings.value, version: settings.version })
    .from(settings)
    .where(eq(settings.key, key))
    .orderBy(desc(settings.version))
    .limit(1);
  return row ? readStored(key, row.version, row.value) : (structuredClone(SETTINGS[key].default) as SettingValue<K>);
}

/** A stored setting no longer passes its rules, and the caller must not fall back to the default (D6). */
export class SettingUnreadableError extends DomainError {
  constructor(public readonly key: SettingKey) {
    super('SETTING_UNREADABLE', `The "${key}" setting cannot be read. Ask an MD to open Settings and save it again.`);
  }
}

/**
 * Like getSetting, but fails closed: a stored value that no longer passes the rules throws SettingUnreadableError
 * instead of silently using the default. Use for limits that guard money (approval.limits, cash.limits — D6).
 */
export async function getSettingStrict<K extends SettingKey>(db: DbOrTx, key: K): Promise<SettingValue<K>> {
  assertKnown(key);
  const [row] = await db
    .select({ value: settings.value })
    .from(settings)
    .where(eq(settings.key, key))
    .orderBy(desc(settings.version))
    .limit(1);
  if (!row) return structuredClone(SETTINGS[key].default) as SettingValue<K>;
  const r = settingSchema(key).safeParse(row.value);
  if (!r.success) throw new SettingUnreadableError(key);
  return r.data;
}

/** A required setting (no default) has not been saved by an MD yet; the feature that needs it waits for it. */
export class SettingNotSetError extends DomainError {
  constructor(public readonly key: SettingKey) {
    super('SETTING_NOT_SET', SETTINGS[key].notSetMessage ?? `An MD must choose the "${key}" setting in Settings before this can be used.`);
  }
}

/**
 * A required setting (registry `required`, no default): the saved value, read like getSettingStrict (an unreadable
 * stored value throws SettingUnreadableError), or SettingNotSetError while no MD has saved it.
 */
export async function getRequiredSetting<K extends RequiredSettingKey>(db: DbOrTx, key: K): Promise<NonNullable<SettingValue<K>>> {
  const v = await getSettingStrict(db, key);
  if (v === null || v === undefined) throw new SettingNotSetError(key);
  return v as NonNullable<SettingValue<K>>;
}

export async function listSettings(db: DbOrTx) {
  const rows = await db
    .selectDistinctOn([settings.key], {
      key: settings.key,
      version: settings.version,
      value: settings.value,
      updatedAt: settings.createdAt,
      updatedBy: staff.name,
    })
    .from(settings)
    .leftJoin(staff, eq(staff.id, settings.createdBy))
    .orderBy(settings.key, desc(settings.version));
  const saved = new Map(rows.map((r) => [r.key, r]));
  return SETTING_KEYS.map((key) => {
    const r = saved.get(key);
    return {
      key,
      version: r?.version ?? 0,
      value: r ? readStored(key, r.version, r.value) : (structuredClone(SETTINGS[key].default) as SettingValue<SettingKey>),
      updatedAt: r?.updatedAt ?? null,
      updatedBy: r?.updatedBy ?? null,
    };
  });
}

export async function updateSetting<K extends SettingKey>(
  db: DbOrTx,
  actor: Actor,
  key: K,
  value: unknown,
  reason?: string,
  /** The version the editor was showing (0 = default). If given and no longer current, the save is refused. */
  expectedVersion?: number,
): Promise<{ version: number }> {
  assertCan(actor, 'settings.manage');
  assertKnown(key);
  const d = SETTINGS[key];
  const parsed = parseSettingValue(key, value);
  try {
    return await db.transaction(async (tx) => {
      const [cur] = await tx
        .select()
        .from(settings)
        .where(eq(settings.key, key))
        .orderBy(desc(settings.version))
        .limit(1);
      if (expectedVersion !== undefined && (cur?.version ?? 0) !== expectedVersion) throw new StaleEditError();
      const version = (cur?.version ?? 0) + 1;
      await tx.insert(settings).values({ key, version, value: parsed, createdBy: actor.staffId });
      // Stage 4 (final review minor 1): the MDs' "set it in Settings" item closes as soon as the MD saves it, not at the
      // next watch run (and insurance.check's "cannot be read" one, since the new value reads). Before the audit row.
      if ((CUSTODY_SETTING_KEYS as readonly string[]).includes(key)) {
        await completeActionItemsByDedupeKey(tx, `custody.settingsMissing:${key}`, actor.staffId);
        if (key === 'insurance.check') await completeActionItemsByDedupeKey(tx, 'insurance.checkBlocked:SETTING', actor.staffId);
      }
      await recordAudit(tx, {
        actorStaffId: actor.staffId,
        action: 'settings.updated',
        entityType: 'setting',
        entityId: key,
        before: cur?.value ?? d.default,
        after: parsed,
        reason: reason?.trim() || null,
        ip: actor.ip,
      });
      return { version };
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw new ConflictError('Someone else just changed this setting. Reload and try again.');
    throw e;
  }
}

export async function settingHistory(db: DbOrTx, key: SettingKey) {
  assertKnown(key);
  return db
    .select({ version: settings.version, value: settings.value, createdAt: settings.createdAt, createdByName: staff.name })
    .from(settings)
    .leftJoin(staff, eq(staff.id, settings.createdBy))
    .where(eq(settings.key, key))
    .orderBy(desc(settings.version));
}
