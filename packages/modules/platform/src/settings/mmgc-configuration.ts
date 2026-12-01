// MMGC's configuration (product owner, "MMGC answers" 1 Dec 2026 — docs/decisions-2026-11-28-later-stages.md). These are
// MMGC's CHOSEN values for required settings, saved by the bootstrap (pnpm db:seed) and used by the dev / E2E seeds.
// They are not code defaults: the registry keeps every one required with no default, an MD can change each in Settings,
// and the bootstrap never overwrites a value an MD already saved.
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
  /** Answer 1.2: the customer chooses credit or a refund for an overpayment; the counter asks every time. */
  'payments.overpayment': 'CUSTOMER_CHOOSES_CREDIT_OR_REFUND',
  /** Answer 1.3: interest need not be cleared first; a top-up pays out net of the interest due. */
  'servicing.interestClearing.topUp': 'DEDUCT_FROM_TOPUP',
  /** Answer 1.4: the remaining gold stays within the scheme's maximum LTV at today's approved rate (3a eligibility). */
  'servicing.partRelease': { rule: 'REMAINING_ELIGIBLE_COVERS_OUTSTANDING' },
  /** Answer 1.5: unpaid interest is paid before renewal, never capitalised. */
  'servicing.renewal.unpaidInterest': 'MUST_PAY',
  /** Answer 1.6: a renewal gets a new loan number linked to the old one. */
  'servicing.renewal.numbering': 'NEW_SUB_HEAD',
} as const satisfies { [K in RequiredSettingKey]?: NonNullable<SettingValue<K>> };
export type MmgcAnsweredSettingKey = keyof typeof MMGC_ANSWERED_SETTINGS;

/**
 * Saves each of MMGC's answered settings that is not set yet (version 1), as `actorStaffId` (the bootstrapping MD),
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
        reason: 'MMGC answers, 1 Dec 2026',
      });
      saved.push(key);
    });
  }
  return saved;
}
