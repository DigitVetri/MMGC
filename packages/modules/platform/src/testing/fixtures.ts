import { branches, concerns, desc, eq, settings, staff, staffRoles, type Db } from '@mmgc/db';
import type { Role } from '@mmgc/domain';
import { hashPin } from '../auth/pin';
import { encryptSecret } from '../crypto';
import type { Actor } from '../permissions';
import { SETTINGS, STAGE3B_REQUIRED_SETTING_KEYS, STAGE5_REQUIRED_SETTING_KEYS, parseSettingValue } from '../settings/registry';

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

export type Stage5RequiredSettingKey = (typeof STAGE5_REQUIRED_SETTING_KEYS)[number];

/**
 * Stage 5: a TEST value for every required takeover setting (none is an MMGC rule — MMGC has not answered; spec §7).
 * Tests and the E2E seed (seedStage5Settings) save them explicitly; a spec that changes one restores it.
 */
export const STAGE5_TEST_SETTINGS: Record<Stage5RequiredSettingKey, unknown> = {
  'takeover.lenderTypes': { allowed: ['BANK', 'NBFC', 'PAWN_BROKER', 'PRIVATE_MONEYLENDER', 'OTHER'], privateMoneylenderNeedsMd: true },
  'takeover.eligibility': { who: { kind: 'ANY_KYC_COMPLETE' }, overdueWithMmgc: 'MD_APPROVAL', loanInRelativeName: 'NOT_ALLOWED' },
  'takeover.approvalLimits': {
    takeover: { ohMaxPaise: '20000000', oneMdMaxPaise: '100000000' }, funded: { kind: 'SAME' }, paymentCorrection: { accountsHeadAndOhMaxPaise: '1000000' },
  },
  'takeover.moneyLimits': {
    perCaseMin: { kind: 'NO_LIMIT' }, perCaseMax: { kind: 'MAX', paise: '500000000' }, perCustomerOpen: { kind: 'MAX', paise: '500000000' },
    allOpen: { kind: 'NO_LIMIT' }, allFunded: { kind: 'NO_LIMIT' }, perNewLender: { kind: 'NO_LIMIT' }, reserveNeverUsedPaise: '0',
  },
  'takeover.branchCashAllowed': 'NOT_USED',
  'takeover.loanTerms': { kind: 'NORMAL_SCHEMES' },
  'takeover.estimate': { countPercentBps: 9500, stoneDeductionBps: 500, purityBasis: 'PURITY_916', minCoverBps: 10000 },
  'takeover.shortfall': { gap: { kind: 'MD_EXCEPTION' }, extraCash: { kind: 'AFTER_REAPPRAISAL_ONLY' } },
  'takeover.fee': { fee: { kind: 'NONE' }, gstBps: 1800, takenFrom: 'NEW_LOAN_PAYOUT', refundIfCancelledBeforePayment: { kind: 'FULL' } },
  'takeover.gapDaysInterest': { rule: { kind: 'NONE' }, sameOnSale: false },
  'takeover.lenderCharges': { bearer: 'CUSTOMER_ADDED', bufferPaise: '0' },
  'takeover.overpayTolerance': { maxPaise: '100000', maxBps: 100, lenderRefund: 'REDUCES_CUSTOMER_AMOUNT' },
  'takeover.paymentModes': { modes: ['BANK', 'UPI'], cashMaxPaise: null },
  'takeover.collection': { collectorRoles: ['FIELD_RUNNER'], namedStaffIds: [], customerGoesAlong: 'WHEN_LENDER_REQUIRES' },
  'takeover.transitSafety': { twoStaffAbovePaise: '100000000', runnerCashMaxPaise: '0' },
  'takeover.collectionTolerance': { mg: 1000, bps: 200, portableScaleAtLender: true, ohMayAcceptUpToPaise: '500000' },
  'takeover.escalation': { completeWithinHours: 48, ownerAfterHours: 4, departmentHeadAfterHours: 8, ohAfterHours: 24, mdsAfterHours: 48 },
  'takeover.backOut': { interestBpsPerMonth: 200, charges: { kind: 'NONE' }, unpaid: { kind: 'COURT_ORDER_ONLY' }, lenderReturnsMoney: { kind: 'NOTHING' } },
  'takeover.lossApproval': 'BOTH_MDS',
  'takeover.aiReadReceipts': true,
  'takeover.referralCommission': { partners: { kind: 'NONE' } },
  'takeoverFunding.enabled': true,
  'takeoverFunding.charge': { charge: { kind: 'PERCENT', bps: 100 }, gstBps: 1800 },
  'takeoverFunding.chargePayer': { kind: 'CUSTOMER' },
  'takeoverFunding.commitment': { required: { kind: 'ALWAYS' }, handOver: 'AFTER_PAYMENT_IN_BANK' },
  'takeoverFunding.lateHandling': { afterDaysLate: 3, action: { kind: 'MD_DECIDES' }, excessRefundWithinDays: 7 },
};

/** Stage 5: TEST checklists for TAKEOVER / TAKEOVER_FUNDING (SL 5#6 — required; no entry → lender payout refused). */
export const STAGE5_TEST_CHECKLISTS = [
  { requestType: 'TAKEOVER', label: 'Takeover', items: [
    { code: 'AADHAAR', label: 'Aadhaar', documentType: 'AADHAAR', required: true },
    { code: 'LENDER_RECEIPT', label: 'Lender receipt photo', documentType: 'LENDER_RECEIPT', required: true },
  ] },
  { requestType: 'TAKEOVER_FUNDING', label: 'Takeover funding', items: [
    { code: 'AADHAAR', label: 'Aadhaar', documentType: 'AADHAAR', required: true },
    { code: 'NEW_LENDER_COMMITMENT', label: 'New lender commitment', documentType: 'NEW_LENDER_COMMITMENT', required: true },
  ] },
] as const;

/**
 * Saves every Stage 5 required setting (a new version only when the value differs) and adds the TEST takeover checklists
 * to documents.checklists, as `staffId`. `overrides` replaces values; a `null` override skips that key.
 */
export async function saveStage5TestSettings(
  db: Db, staffId: string, overrides: Partial<Record<Stage5RequiredSettingKey, unknown | null>> = {},
): Promise<void> {
  const save = async (key: Parameters<typeof parseSettingValue>[0], value: unknown) => {
    parseSettingValue(key, value);
    const [cur] = await db.select().from(settings).where(eq(settings.key, key)).orderBy(desc(settings.version)).limit(1);
    if (cur && JSON.stringify(cur.value) === JSON.stringify(value)) return;
    await db.insert(settings).values({ key, version: (cur?.version ?? 0) + 1, value, createdBy: staffId });
  };
  for (const key of STAGE5_REQUIRED_SETTING_KEYS) {
    const value = key in overrides ? overrides[key] : STAGE5_TEST_SETTINGS[key];
    if (value === null || value === undefined) continue;
    await save(key, value);
  }
  const [cur] = await db.select().from(settings).where(eq(settings.key, 'documents.checklists')).orderBy(desc(settings.version)).limit(1);
  const lists = ((cur?.value ?? SETTINGS['documents.checklists'].default) as { requestType: string }[])
    .filter((c) => c.requestType !== 'TAKEOVER' && c.requestType !== 'TAKEOVER_FUNDING');
  await save('documents.checklists', [...lists, ...STAGE5_TEST_CHECKLISTS]);
}
