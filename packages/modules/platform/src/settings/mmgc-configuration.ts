// MMGC configuration (the product owner's provisional answers of 1 Dec 2026, waiting for MMGC — docs/decisions-2026-11-28-later-stages.md, answers 2.5
// and 2.7, which say "set it in the seed / bootstrap configuration"). These are the chosen (provisional) values for required
// settings, saved by the bootstrap (pnpm db:seed) and used by the dev / E2E seeds. They are not code defaults: the
// registry keeps each required with no default, an MD can change each in Settings, and the bootstrap never overwrites a
// value an MD already saved. (The provisional servicing rules — 1.2 to 1.6 — are not settings at all.) 2 Dec 2026: these
// answers are the product owner's provisional answers; MMGC has still to confirm them.
import { desc, eq, settings, type DbOrTx } from '@mmgc/db';
import { recordAudit } from '../audit';
import { parseSettingValue, type RequiredSettingKey, type SettingValue } from './registry';

export const MMGC_ANSWERED_SETTINGS = {
  /**
   * Answer 2.5. MD → Management (LEADERSHIP); OH and Branch Manager (OPERATIONS) → Operations; Appraiser → Appraisal;
   * Accounts Executive / Head (ACCOUNTS) → Accounts; Compliance; Banker / Pledge; Locker; Collection; Investment;
   * HR / Admin; IT Administrator → IT; Marketing. Field Runner is not in MMGC's list (2.6: roles to be confirmed), so it
   * has no department until MMGC says (escalation level 2 is then blocked for it, as today, never guessed).
   */
  'org.roleDepartments': {
    MD: 'LEADERSHIP', OH: 'OPERATIONS', OPERATIONS: 'OPERATIONS', APPRAISER: 'APPRAISAL', ACCOUNTS: 'ACCOUNTS', COMPLIANCE: 'COMPLIANCE',
    BANKER: 'BANKER', LOCKER: 'LOCKER', COLLECTION: 'COLLECTION', INVESTMENT: 'INVESTMENT', HR_ADMIN: 'HR_ADMIN', IT_ADMIN: 'IT', MARKETING: 'MARKETING',
  },
  /** Answer 2.7: flagged customers (KYC incomplete or not verified) — new loans are blocked. */
  'customers.flaggedLoanPolicy': 'BLOCK',
} as const satisfies { [K in RequiredSettingKey]?: NonNullable<SettingValue<K>> };
export type MmgcAnsweredSettingKey = keyof typeof MMGC_ANSWERED_SETTINGS;

/**
 * Saves each provisionally answered setting (1 Dec 2026, waiting for MMGC) that is not set yet (version 1), as `actorStaffId` (the bootstrapping MD),
 * audited 'settings.mmgc_configuration'. A value an MD already saved is never overwritten. Returns the keys saved.
 */
export async function applyMmgcConfiguration(db: DbOrTx, actorStaffId: string | null): Promise<MmgcAnsweredSettingKey[]> {
  const saved: MmgcAnsweredSettingKey[] = [];
  for (const key of Object.keys(MMGC_ANSWERED_SETTINGS) as MmgcAnsweredSettingKey[]) {
    const value = parseSettingValue(key, MMGC_ANSWERED_SETTINGS[key]);
    await db.transaction(async (tx) => {
      const [cur] = await tx.select({ version: settings.version }).from(settings).where(eq(settings.key, key)).orderBy(desc(settings.version)).limit(1);
      if (cur) return;
      await tx.insert(settings).values({ key, version: 1, value, createdBy: actorStaffId });
      await recordAudit(tx, {
        actorStaffId, action: 'settings.mmgc_configuration', entityType: 'setting', entityId: key, before: null, after: value,
        reason: 'Provisional answers (product owner, 1 Dec 2026), waiting for MMGC',
      });
      saved.push(key);
    });
  }
  return saved;
}
