// Owner: 3a track D. Idempotent E2E seeds for the payout and ledger screens (no UI exists yet to raise a gold-loan
// request in this branch — tracks B/C/F — so requests are put straight at their payout step).
import {
  and, appraisalGoldRates, appraisals, approvals, createDb, customers, desc, eq, goldRates, jewels, ledgerTransactions, payouts, requests,
  schemeVersions, schemes, settings, sql, staff, type Db,
} from '@mmgc/db';
import { TEST_SCHEME_CONFIG_V2 } from '@mmgc/db/testing';
import { DEFAULT_GOLD_LOAN_CHAIN_VERSION, addDays, todayIST } from '@mmgc/domain';
import { ensureAccount, ensureBranchCashAccount, post } from '@mmgc/ledger';
import { nextRequestRef } from '@mmgc/workflow';
import { E2E_DATABASE_URL } from './env';
import { E2E } from './fixtures';
import { ensureFinalAgreement } from './agreement-seed';

// Track A's full v2 rule set (integration: the contract-time config lacked dayCount and friends, so it was not bookable).
const SCHEME_CONFIG = TEST_SCHEME_CONFIG_V2;

export function e2eDb() {
  return createDb(E2E_DATABASE_URL, { max: 2 });
}

const staffId = async (db: Db, mobile: string) => (await db.select({ id: staff.id, branchId: staff.branchId }).from(staff).where(eq(staff.mobile, mobile)))[0]!;

async function ensureSetting(db: Db, key: string, value: unknown, by: string) {
  const [cur] = await db.select().from(settings).where(eq(settings.key, key)).orderBy(desc(settings.version)).limit(1);
  if (cur) return;
  await db.insert(settings).values({ key, version: 1, value, createdBy: by });
}

export interface SeedWorld {
  branchId: string;
  concernId: string;
  customerId: string;
  schemeId: string;
  rateId: string;
  rateDate: string;
  ops: string;
  appraiser: string;
  accounts1: string;
}

export async function seedWorld(db: Db): Promise<SeedWorld> {
  const md = await staffId(db, E2E.md1.mobile);
  const ops = await staffId(db, E2E.operations.mobile);
  const appraiser = await staffId(db, E2E.appraiser.mobile);
  const accounts1 = await staffId(db, E2E.accounts1.mobile);
  const [concern] = await db.execute<{ id: string }>(sql`SELECT id FROM concerns WHERE code = 'GRC'`).then((r) => r.rows);
  // GRC's series, added to whatever other specs saved (the gold-loan specs add and remove their own concern's series).
  const [series] = await db.select().from(settings).where(eq(settings.key, 'loan.series')).orderBy(desc(settings.version)).limit(1);
  const list = (series?.value ?? []) as { concernCode: string; loanType: string }[];
  if (!list.some((x) => x.concernCode === 'GRC' && x.loanType === 'GOLD')) {
    await db.insert(settings).values({
      key: 'loan.series', version: (series?.version ?? 0) + 1, createdBy: md.id,
      value: [...list, { concernCode: 'GRC', loanType: 'GOLD', prefix: 'GRC', nextNumber: 1, padding: 4 }],
    });
  }
  await ensureSetting(db, 'appraisal.maxRateAgeDays', 3, md.id);
  await ensureFinalAgreement(db, md.id);
  let [c] = await db.select({ id: customers.id }).from(customers).where(eq(customers.cid, 'CID00090001'));
  c ??= (await db.insert(customers).values({ cid: 'CID00090001', branchId: ops.branchId, fullName: 'Selvam Payout', nameNormalised: 'selvam payout', preferredLanguage: 'en' }).returning())[0];
  let [s] = await db.select({ id: schemes.id }).from(schemes).where(eq(schemes.code, 'E2EGOLD'));
  if (!s) {
    s = (await db.insert(schemes).values({ code: 'E2EGOLD', name: 'E2E gold', concernId: concern!.id, loanType: 'GOLD' }).returning())[0]!;
    await db.insert(schemeVersions).values({ schemeId: s.id, version: 1, config: SCHEME_CONFIG });
  }
  const rateDate = addDays(todayIST(), -1);
  let [rate] = await db.select({ id: goldRates.id }).from(goldRates)
    .where(and(eq(goldRates.rateDate, rateDate), eq(goldRates.purity, 916), eq(goldRates.status, 'APPROVED'))).orderBy(desc(goldRates.decidedAt));
  rate ??= (await db.insert(goldRates).values({
    rateDate, purity: 916, ratePaisePerGram: 700_000n, status: 'APPROVED', proposedBy: accounts1.id, decidedBy: md.id, decidedAt: new Date(),
  }).returning())[0];
  await ensureBranchCashAccount(db, ops.branchId);
  await ensureAccount(db, { code: 'BANK:E2EMAIN', name: 'Current account', type: 'ASSET', kind: 'BANK', bankName: 'IOB', bankAccountLast4: '9876' });
  return {
    branchId: ops.branchId, concernId: concern!.id, customerId: c!.id, schemeId: s.id, rateId: rate!.id, rateDate, ops: ops.id, appraiser: appraiser.id,
    accounts1: accounts1.id,
  };
}

/** A GOLD_LOAN request at PAYOUT_PREPARE on a used appraisal with one jewel. */
export async function seedRequestAtPrepare(db: Db, w: SeedWorld, amountPaise = 1_500_000n): Promise<{ requestId: string; ref: string }> {
  const [a] = await db.insert(appraisals).values({ customerId: w.customerId, branchId: w.branchId, appraiserStaffId: w.appraiser, requestedBy: w.ops }).returning();
  await db.insert(jewels).values({
    appraisalId: a!.id, lineNo: 1, description: 'Chain', category: 'CHAIN', grossMg: 10_500, stoneMg: 500, netMg: 10_000, testedPurityPpt: 916,
    // Stage 4: a completed appraisal's jewels have photos (completeAppraisal requires them); booking's INTAKE needs one.
    purityPpt: 916, testMethod: 'TOUCHSTONE', createdBy: w.appraiser, photoKeys: [`vault/appraisals/${a!.id}/jewels/j1/1.jpg`],
  });
  await db.insert(appraisalGoldRates).values({ appraisalId: a!.id, purity: 916, goldRateId: w.rateId });
  await db.update(appraisals).set({ status: 'COMPLETED', completedAt: new Date(), rateDate: w.rateDate, valuation: {}, eligibility: {}, totalNetMg: 10_000, metalValuePaise: 7_000_000n }).where(eq(appraisals.id, a!.id));
  await db.update(appraisals).set({ status: 'USED' }).where(eq(appraisals.id, a!.id));
  const ref = await nextRequestRef(db);
  const [r] = await db.insert(requests).values({
    ref, type: 'GOLD_LOAN', chainVersion: DEFAULT_GOLD_LOAN_CHAIN_VERSION, customerId: w.customerId, branchId: w.branchId, currentStep: 'PAYOUT_PREPARE',
    assigneeRole: 'ACCOUNTS', stepStartedAt: new Date(), amountPaise, appraisalId: a!.id, raisedBy: w.ops,
    data: {
      appraisalId: a!.id, concernId: w.concernId, schemeId: w.schemeId, schemeVersion: 1, schemeChoiceReason: null, amountPaise: amountPaise.toString(),
      eligiblePaise: '5000000', checklist: [],
    },
  }).returning();
  return { requestId: r!.id, ref };
}

/** A request whose cash payout accounts1 already prepared (waiting for the check). */
export async function seedPreparedByAccounts1(db: Db, w: SeedWorld): Promise<{ requestId: string; ref: string; payoutId: string }> {
  const r = await seedRequestAtPrepare(db, w, 1_200_000n);
  const cash = await ensureBranchCashAccount(db, w.branchId);
  const [p] = await db.insert(payouts).values({
    requestId: r.requestId, purpose: 'LOAN_DISBURSAL', beneficiaryType: 'CUSTOMER', customerId: w.customerId, branchId: w.branchId, amountPaise: 1_200_000n,
    mode: 'CASH', sourceAccountId: cash.id, preparedBy: w.accounts1,
  }).returning();
  await db.insert(approvals).values({
    requestId: r.requestId, round: 1, stepCode: 'PAYOUT_PREPARE', stepKind: 'PAYOUT_PREPARE', decision: 'APPROVED', decidedBy: w.accounts1, raiserStaffId: w.ops,
  });
  await db.update(requests).set({ currentStep: 'PAYOUT_CHECK', version: 2, stepStartedAt: new Date() }).where(eq(requests.id, r.requestId));
  return { ...r, payoutId: p!.id };
}

/** One manual ADJUSTMENT posting (narration given), created once. */
export async function seedPosting(db: Db, narration: string): Promise<string> {
  const [existing] = await db.select({ id: ledgerTransactions.id }).from(ledgerTransactions).where(eq(ledgerTransactions.narration, narration));
  if (existing) return existing.id;
  const w = await seedWorld(db);
  await ensureAccount(db, { code: 'SUSPENSE', name: 'Suspense', type: 'LIABILITY', kind: 'SUSPENSE' });
  const cash = await ensureBranchCashAccount(db, w.branchId);
  const r = await post(db, null, {
    kind: 'ADJUSTMENT', businessDate: todayIST(), narration, branchId: w.branchId,
    entries: [{ accountCode: cash.code, side: 'DR', amountPaise: 50_000n }, { accountCode: 'SUSPENSE', side: 'CR', amountPaise: 50_000n }],
  });
  return r.transactionId;
}
