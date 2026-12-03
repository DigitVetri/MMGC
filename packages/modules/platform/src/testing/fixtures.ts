import { branches, concerns, desc, eq, settings, staff, staffRoles, type Db } from '@mmgc/db';
import type { Role } from '@mmgc/domain';
import { hashPin } from '../auth/pin';
import { encryptSecret } from '../crypto';
import type { Actor } from '../permissions';
import { STAGE3B_REQUIRED_SETTING_KEYS, parseSettingValue } from '../settings/registry';

export async function seedBranch(db: Db, code = 'HO') {
  const [created] = await db.insert(branches).values({ code, name: `${code} branch` }).onConflictDoNothing().returning();
  if (created) return created;
  const [existing] = await db.select().from(branches).where(eq(branches.code, code));
  return existing!;
}

export async function seedConcern(db: Db, code = 'GRC') {
  const [created] = await db.insert(concerns).values({ code, name: `${code} concern` }).onConflictDoNothing().returning();
  if (created) return created;
  const [existing] = await db.select().from(concerns).where(eq(concerns.code, code));
  return existing!;
}

export interface TestStaff {
  id: string;
  mobile: string;
  pin: string;
  actor: Actor;
}

const randomMobile = () => `9${Math.floor(100_000_000 + Math.random() * 899_999_999)}`;

/** Creates a staff member for tests. Default PIN 482915 (test value only). */
export async function makeStaff(
  db: Db,
  opts: { roles: Role[]; pin?: string; starter?: boolean; totpSecret?: string; name?: string; active?: boolean },
): Promise<TestStaff> {
  const branch = await seedBranch(db);
  const pin = opts.pin ?? '482915';
  const mobile = randomMobile();
  const [s] = await db
    .insert(staff)
    .values({
      name: opts.name ?? `Staff ${mobile.slice(-4)}`,
      mobile,
      pinHash: await hashPin(pin),
      pinIsStarter: opts.starter ?? false,
      branchId: branch.id,
      department: 'OPERATIONS',
      active: opts.active ?? true,
      totpSecretEnc: opts.totpSecret ? encryptSecret(opts.totpSecret) : null,
      totpEnabledAt: opts.totpSecret ? new Date() : null,
    })
    .returning();
  await db.insert(staffRoles).values(opts.roles.map((role) => ({ staffId: s!.id, role })));
  return { id: s!.id, mobile, pin, actor: { staffId: s!.id, roles: opts.roles, branchId: branch.id, ip: null } };
}

export type Stage3bRequiredSettingKey = (typeof STAGE3B_REQUIRED_SETTING_KEYS)[number];

/**
 * Stage 3b: a TEST value for every required 3b setting (each is still TBC with MMGC, so none is an MMGC rule). Tests and the E2E seed (seedStage3bSettings) save them explicitly; a spec that changes
 * one restores it.
 */
export const STAGE3B_TEST_SETTINGS: Record<Stage3bRequiredSettingKey, unknown> = {
  'payments.backdate': { maxDaysBack: 3 },
  'payments.upiVpa': 'mmgc.test@okbank',
  'servicing.topUp': { tenure: 'KEEP_MATURITY', minimumDaysOnTopUp: 'NOT_APPLY' },
  'servicing.renewal.scheme': 'ANY_ACTIVE',
  'servicing.renewal.oldLoanClosingRules': 'NOT_APPLY',
  'servicing.renewal.renewalDayInterest': 'BOTH_LOANS',
  'servicing.openingCorrection': 'CATCH_UP_DUE_ON_CORRECTION_DATE',
  'closing.roundingTolerancePaise': '99', // TEST value (C's overnight ₹1 rule: under ₹1)
  'purchase.deductions': {
    STONE_WEIGHT: { kind: 'PERCENT_OF_VALUE', bps: 100 },
    PURITY_ADJUSTMENT: { kind: 'PERCENT_OF_VALUE', bps: 50 },
    MELTING_LOSS: { kind: 'PERCENT_OF_VALUE', bps: 200 },
    TESTING_CHARGE: { kind: 'FIXED', paise: '10000' },
  },
  'purchase.shortfall': 'REFUSE',
  'purchase.deductionAccounting': 'PRICE_REDUCTION',
  'purchase.rateBasis': 'APPROVED_GOLD_RATE',
  'ledger.interestRecognition': 'ON_SETTLEMENT_ONLY',
};

/**
 * Saves every Stage 3b required setting (a new version only when the value differs from the current one) as `staffId`.
 * `overrides` replaces values; a `null` override skips that key (it stays as it is — the settings table is append-only).
 */
export async function saveStage3bTestSettings(
  db: Db, staffId: string, overrides: Partial<Record<Stage3bRequiredSettingKey, unknown | null>> = {},
): Promise<void> {
  for (const key of STAGE3B_REQUIRED_SETTING_KEYS) {
    const value = key in overrides ? overrides[key] : STAGE3B_TEST_SETTINGS[key];
    if (value === null || value === undefined) continue;
    parseSettingValue(key, value); // a wrong test value fails here, loudly (review m9)
    const [cur] = await db.select().from(settings).where(eq(settings.key, key)).orderBy(desc(settings.version)).limit(1);
    if (cur && JSON.stringify(cur.value) === JSON.stringify(value)) continue;
    await db.insert(settings).values({ key, version: (cur?.version ?? 0) + 1, value, createdBy: staffId });
  }
}
