import { desc, eq, isUniqueViolation, settings, sql, staff, type Db, type DbOrTx } from '@mmgc/db';
import { recordAudit } from '../audit';
import { ConflictError, NotFoundError, parseInput } from '../errors';
import { assertCan, type Actor } from '../permissions';
import { SETTINGS, SETTING_KEYS, type SettingKey, type SettingValue } from './registry';

export async function getSetting<K extends SettingKey>(db: DbOrTx, key: K): Promise<SettingValue<K>> {
  const [row] = await db
    .select({ value: settings.value })
    .from(settings)
    .where(eq(settings.key, key))
    .orderBy(desc(settings.version))
    .limit(1);
  const d = SETTINGS[key];
  return (row ? d.schema.parse(row.value) : structuredClone(d.default)) as SettingValue<K>;
}

export async function listSettings(db: DbOrTx) {
  const rows = await db.execute(sql`
    SELECT DISTINCT ON (s.key) s.key, s.version, s.value, s.created_at AS "updatedAt", st.name AS "updatedBy"
    FROM settings s LEFT JOIN staff st ON st.id = s.created_by
    ORDER BY s.key, s.version DESC`);
  const saved = new Map((rows.rows as { key: string; version: number; value: unknown; updatedAt: Date; updatedBy: string | null }[]).map((r) => [r.key, r]));
  return SETTING_KEYS.map((key) => {
    const r = saved.get(key);
    return {
      key,
      version: r?.version ?? 0,
      value: r ? SETTINGS[key].schema.parse(r.value) : structuredClone(SETTINGS[key].default),
      updatedAt: r ? new Date(r.updatedAt) : null,
      updatedBy: r?.updatedBy ?? null,
    };
  });
}

export async function updateSetting<K extends SettingKey>(
  db: Db,
  actor: Actor,
  key: K,
  value: unknown,
  reason?: string,
): Promise<{ version: number }> {
  assertCan(actor, 'settings.manage');
  const d = SETTINGS[key];
  if (!d) throw new NotFoundError('Unknown setting.');
  const parsed = parseInput(d.schema as never, value) as SettingValue<K>;
  try {
    return await db.transaction(async (tx) => {
      const [cur] = await tx
        .select()
        .from(settings)
        .where(eq(settings.key, key))
        .orderBy(desc(settings.version))
        .limit(1);
      const version = (cur?.version ?? 0) + 1;
      await tx.insert(settings).values({ key, version, value: parsed, createdBy: actor.staffId });
      await recordAudit(tx, {
        actorStaffId: actor.staffId,
        action: 'settings.updated',
        entityType: 'setting',
        entityId: key,
        before: cur?.value ?? d.default,
        after: parsed,
        reason: reason?.trim() || null,
      });
      return { version };
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw new ConflictError('Someone else just changed this setting. Reload and try again.');
    throw e;
  }
}

export async function settingHistory(db: DbOrTx, key: SettingKey) {
  return db
    .select({ version: settings.version, value: settings.value, createdAt: settings.createdAt, createdByName: staff.name })
    .from(settings)
    .leftJoin(staff, eq(staff.id, settings.createdBy))
    .where(eq(settings.key, key))
    .orderBy(desc(settings.version));
}
