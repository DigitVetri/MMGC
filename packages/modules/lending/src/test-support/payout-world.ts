// Test support for track D (payout + booking). Not exported from the package index.
import { appraisalGoldRates, appraisals, customers, eq, goldRates, jewels, kycSecrets, requests, type Db, type DbOrTx } from '@mmgc/db';
import { insertTestScheme } from '@mmgc/db/testing';
import { DEFAULT_GOLD_LOAN_CHAIN_VERSION, addDays, todayIST } from '@mmgc/domain';
import { ensureAccount, ensureBranchCashAccount } from '@mmgc/ledger';
import { updateSetting } from '@mmgc/platform';
import { publishFinalAgreementForTests } from './final-agreement';
import { makeStaff, seedBranch, seedConcern, type TestStaff } from '@mmgc/platform/testing';
import { nextRequestRef } from '@mmgc/workflow';

export const BOOK_DATE = todayIST();
export const RATE_DATE = addDays(BOOK_DATE, -1);

export interface PayoutWorld {
  branchId: string;
  concernId: string;
  ops: TestStaff;
  appraiser: TestStaff;
  acc1: TestStaff;
  acc2: TestStaff;
  oh: TestStaff;
  md: TestStaff;
  customerId: string;
  scheme: { schemeId: string; schemeVersion: number };
  cashAccountId: string;
  bankAccountId: string;
  bankSecretId: string;
  /** Decision Q5: the customer's saved UPI id (vault). */
  upiSecretId: string;
  rateId: string;
}

export async function setupPayoutWorld(db: Db, opts: { maxRateAgeDays?: number | null } = {}): Promise<PayoutWorld> {
  const branchId = (await seedBranch(db)).id;
  const concernId = (await seedConcern(db)).id;
  const [ops, appraiser, acc1, acc2, oh, md] = await Promise.all([
    makeStaff(db, { roles: ['OPERATIONS'], name: 'Ops One' }), makeStaff(db, { roles: ['APPRAISER'], name: 'Appraiser One' }),
    makeStaff(db, { roles: ['ACCOUNTS'], name: 'Accounts One' }), makeStaff(db, { roles: ['ACCOUNTS'], name: 'Accounts Two' }),
    makeStaff(db, { roles: ['OH'], name: 'OH One' }), makeStaff(db, { roles: ['MD'], name: 'MD One' }),
  ]);
  await updateSetting(db, md.actor, 'loan.series', [{ concernCode: 'GRC', loanType: 'GOLD', prefix: 'GRC', nextNumber: 1, padding: 4 }]);
  if (opts.maxRateAgeDays !== null) await updateSetting(db, md.actor, 'appraisal.maxRateAgeDays', opts.maxRateAgeDays ?? 3);
  const [c] = await db.insert(customers).values({ cid: `CID${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`, branchId, fullName: 'Kumar S', nameNormalised: 'kumar s' }).returning();
  const [sec] = await db.insert(kycSecrets).values({ customerId: c!.id, kind: 'BANK_ACCOUNT', ciphertext: 'v2.x', last4: '4321', lookupHash: 'e'.repeat(64) }).returning();
  const [upi] = await db.insert(kycSecrets).values({ customerId: c!.id, kind: 'UPI_ID', ciphertext: 'v2.u', last4: 'umar', upiHandle: 'okaxis', lookupHash: 'd'.repeat(64) }).returning();
  const scheme = await insertTestScheme(db, concernId);
  const [rate] = await db.insert(goldRates).values({
    rateDate: RATE_DATE, purity: 916, ratePaisePerGram: 700_000n, status: 'APPROVED', proposedBy: acc1.id, decidedBy: md.id, decidedAt: new Date(),
  }).returning();
  await publishFinalAgreementForTests(db, md.actor); // decision Q4: booking needs a FINAL agreement
  const cash = await ensureBranchCashAccount(db, branchId);
  const bank = await ensureAccount(db, { code: 'BANK:MAIN', name: 'Main bank', type: 'ASSET', kind: 'BANK', bankName: 'IOB', bankAccountLast4: '9876' });
  return {
    branchId, concernId, ops, appraiser, acc1, acc2, oh, md, customerId: c!.id, scheme, cashAccountId: cash.id, bankAccountId: bank.id,
    bankSecretId: sec!.id, upiSecretId: upi!.id, rateId: rate!.id,
  };
}

/** A GOLD_LOAN request waiting at PAYOUT_PREPARE (earlier steps decided), on a USED appraisal with two jewels. */
export async function goldLoanAtPayout(
  db: DbOrTx,
  w: PayoutWorld,
  opts: { amountPaise?: bigint; rateDate?: string; rateId?: string; customerId?: string; raisedBy?: string } = {},
): Promise<{ requestId: string; appraisalId: string; version: number; ref: string }> {
  const customerId = opts.customerId ?? w.customerId;
  const amount = opts.amountPaise ?? 1_500_000n;
  const [a] = await db.insert(appraisals).values({ customerId, branchId: w.branchId, appraiserStaffId: w.appraiser.id, requestedBy: w.ops.id }).returning();
  await db.insert(jewels).values([
    { appraisalId: a!.id, lineNo: 1, description: 'Chain', category: 'CHAIN', grossMg: 10_500, stoneMg: 500, netMg: 10_000, testedPurityPpt: 916, purityPpt: 916, testMethod: 'TOUCHSTONE', createdBy: w.appraiser.id, photoKeys: [`vault/appraisals/${a!.id}/jewels/x/1.jpg`] },
    { appraisalId: a!.id, lineNo: 2, description: 'Ring', category: 'RING', grossMg: 4_000, stoneMg: 0, netMg: 4_000, testedPurityPpt: 916, purityPpt: 916, testMethod: 'XRF', createdBy: w.appraiser.id },
  ]);
  await db.insert(appraisalGoldRates).values({ appraisalId: a!.id, purity: 916, goldRateId: opts.rateId ?? w.rateId });
  await db.update(appraisals).set({
    status: 'COMPLETED', completedAt: new Date(), rateDate: opts.rateDate ?? RATE_DATE, valuation: {}, eligibility: {}, totalNetMg: 14_000, metalValuePaise: 9_800_000n,
  }).where(eq(appraisals.id, a!.id));
  await db.update(appraisals).set({ status: 'USED' }).where(eq(appraisals.id, a!.id));
  const ref = await nextRequestRef(db);
  const [r] = await db.insert(requests).values({
    ref, type: 'GOLD_LOAN', chainVersion: DEFAULT_GOLD_LOAN_CHAIN_VERSION, customerId, branchId: w.branchId, currentStep: 'PAYOUT_PREPARE',
    assigneeRole: 'ACCOUNTS', stepStartedAt: new Date(), amountPaise: amount, appraisalId: a!.id, raisedBy: opts.raisedBy ?? w.ops.id,
    data: {
      appraisalId: a!.id, concernId: w.concernId, schemeId: w.scheme.schemeId, schemeVersion: w.scheme.schemeVersion, schemeChoiceReason: null,
      amountPaise: amount.toString(), eligiblePaise: '7000000',
      checklist: [{ itemCode: 'AADHAAR', status: 'WITH_US', note: null }, { itemCode: 'PHOTO', status: 'NOT_MARKED', note: null }],
    },
  }).returning();
  return { requestId: r!.id, appraisalId: a!.id, version: r!.version, ref };
}
