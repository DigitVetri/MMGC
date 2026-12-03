// Stage 3b track B: what the top-up / renewal specs start from — a customer with three gold loans on their own lots
// (written as booking leaves them: appraisal used, lot with its INTAKE, DISBURSAL), under a seeded scheme whose eligibility
// moves with the gold rate (TEST values, not MMGC's rules), today's approved 916 rate, every 3b setting saved (test values),
// a FINAL agreement and a FINAL top-up addendum. Loans: one booked today (top-up, nothing due), one booked today (renewal,
// nothing to pay first — A's payment and C's closing are stubs until integration H), one 12 months − 3 days old (renewals due).
import { randomUUID } from 'node:crypto';
import {
  and, appraisalGoldRates, appraisals, createDb, customers, desc, documentTemplateVersions, eq, goldRates, jewels, loanEvents, loans, schemeVersions,
  schemes, settings, sql, staff, type Db,
} from '@mmgc/db';
import { TEST_SCHEME_CONFIG_V2_MMGC, insertTestGoldLot } from '@mmgc/db/testing';
import { addDays, todayIST } from '@mmgc/domain';
import { E2E_DATABASE_URL } from './env';
import { E2E } from './fixtures';
import { ensureFinalAgreement } from './agreement-seed';
import { seedStage3bSettings } from './stage3b-seed';

export const TOPUP_CID = 'CID9611';
export const TOPUP_SCHEME_CODE = 'E2ETOPUP';
/** 3 % a month, LTV 75 %, ₹10,000 a gram for 916 — TEST values. */
const CONFIG = { ...TEST_SCHEME_CONFIG_V2_MMGC, loanPerGramPaise: { '916': '1000000' } };
const ADDENDUM = '## Top-up addendum (E2E test wording)\n\nLoan {{loanNo}} of {{customerName}} is topped up by {{topUpAmount}} on {{topUpDate}}.\n\n{{schemeTerms}}';

export interface TopUpSeed {
  customerId: string;
  topUpLoanId: string;
  topUpSubHead: string;
  renewLoanId: string;
  renewSubHead: string;
  dueLoanId: string;
  dueSubHead: string;
}

export function topUpDb() {
  return createDb(E2E_DATABASE_URL, { max: 2 });
}

const idOf = async (db: Db, mobile: string) => (await db.select({ id: staff.id, branchId: staff.branchId }).from(staff).where(eq(staff.mobile, mobile)))[0]!;

async function seedLoan(db: Db, o: { customerId: string; branchId: string; concernId: string; schemeId: string; staffId: string; rateId: string; subHead: string; principalPaise: bigint; loanDate: string }) {
  const [existing] = await db.select({ id: loans.id }).from(loans).where(and(eq(loans.subHead, o.subHead), eq(loans.concernId, o.concernId)));
  if (existing) return existing.id;
  const today = todayIST();
  const [a] = await db.insert(appraisals).values({ customerId: o.customerId, branchId: o.branchId, appraiserStaffId: o.staffId }).returning();
  const js = await db.insert(jewels).values([
    { appraisalId: a!.id, lineNo: 1, description: 'Chain', category: 'CHAIN', grossMg: 10_500, stoneMg: 500, netMg: 10_000, testedPurityPpt: 916, purityPpt: 916, testMethod: 'XRF', createdBy: o.staffId },
    { appraisalId: a!.id, lineNo: 2, description: 'Ring', category: 'RING', grossMg: 4_000, stoneMg: 0, netMg: 4_000, testedPurityPpt: 916, purityPpt: 916, testMethod: 'XRF', createdBy: o.staffId },
  ]).returning();
  await db.insert(appraisalGoldRates).values({ appraisalId: a!.id, purity: 916, goldRateId: o.rateId });
  await db.update(appraisals).set({
    status: 'COMPLETED', completedAt: new Date(), rateDate: today, totalNetMg: 14_000, metalValuePaise: 10_500_000n,
    valuation: { rateDate: today, byPurity: [{ purityPpt: 916, netMg: 14_000, goldRateId: o.rateId, ratePaisePerGram: '750000', valuePaise: '10500000' }], totalNetMg: 14_000, metalValuePaise: '10500000' },
    eligibility: { schemes: [], bestFitRule: null, bestFit: null },
  }).where(eq(appraisals.id, a!.id));
  await db.update(appraisals).set({ status: 'USED' }).where(eq(appraisals.id, a!.id));
  let loanId = '';
  const lot = await insertTestGoldLot(db, {
    lotNo: `LOT${String(Math.floor(Math.random() * 900_000) + 100_000)}`, ownerKind: 'LOAN', customerId: o.customerId, branchId: o.branchId,
    referenceGrossMg: 14_500, referenceNetMg: 14_000, referencePhotoKeys: ['vault/gold-lots/e2e/reference/1.webp'],
  }, {
    holderStaffId: o.staffId,
    alsoInTx: async (tx, l) => {
      const [loan] = await tx.insert(loans).values({
        customerId: o.customerId, concernId: o.concernId, type: 'GOLD', subHead: o.subHead, principalPaise: o.principalPaise, source: 'NATIVE', roiBpsPerMonth: 300,
        loanDate: o.loanDate, schemeId: o.schemeId, schemeVersion: 1, appraisalId: a!.id, goldLotId: l.id, createdBy: o.staffId,
      }).returning();
      loanId = loan!.id;
    },
  });
  for (const j of js) await db.update(jewels).set({ goldLotId: lot.id }).where(eq(jewels.id, j.id));
  // The disbursal posted as booking posts it (DR loan principal / CR branch cash), so the books match the engine: the
  // renewal refuses a loan whose books do not clear (3b final review M2 I-14).
  const { ensureBranchCashAccount, ensureLoanAccounts, post, postDisbursal } = await import('@mmgc/ledger');
  const cash = await ensureBranchCashAccount(db, o.branchId);
  await ensureLoanAccounts(db, { concernId: o.concernId, concernCode: 'GRC', loanType: 'GOLD' });
  const posted = await post(db, null, postDisbursal({
    loanId, subHead: o.subHead, concernId: o.concernId, concernCode: 'GRC', loanType: 'GOLD', branchId: o.branchId, businessDate: o.loanDate,
    amountPaise: o.principalPaise, sourceAccountCode: cash.code, payoutId: randomUUID(),
  }));
  await db.insert(loanEvents).values({
    loanId, seq: 1, kind: 'DISBURSAL', eventDate: o.loanDate, principalPaise: o.principalPaise, createdBy: o.staffId,
    payload: { requestId: randomUUID(), payoutId: randomUUID(), mode: 'CASH', ledgerTransactionId: posted.transactionId },
  });
  return loanId;
}

export async function seedTopUpRenewal(db: Db): Promise<TopUpSeed> {
  const md = await idOf(db, E2E.md1.mobile);
  const ops = await idOf(db, E2E.operations.mobile);
  const [concern] = await db.execute<{ id: string }>(sql`SELECT id FROM concerns WHERE code = 'GRC'`).then((r) => r.rows);
  await ensureFinalAgreement(db, md.id);
  await seedStage3bSettings(db);
  // The oldest gold rate a loan may use (required, no default) — a TEST value when no spec set one.
  const [age] = await db.select().from(settings).where(eq(settings.key, 'appraisal.maxRateAgeDays')).orderBy(desc(settings.version)).limit(1);
  if (!age || age.value === null) await db.insert(settings).values({ key: 'appraisal.maxRateAgeDays', version: (age?.version ?? 0) + 1, value: 3, createdBy: md.id });
  const [series] = await db.select().from(settings).where(eq(settings.key, 'loan.series')).orderBy(desc(settings.version)).limit(1);
  const list = (series?.value ?? []) as { concernCode: string; loanType: string }[];
  if (!list.some((x) => x.concernCode === 'GRC' && x.loanType === 'GOLD')) {
    await db.insert(settings).values({ key: 'loan.series', version: (series?.version ?? 0) + 1, createdBy: md.id, value: [...list, { concernCode: 'GRC', loanType: 'GOLD', prefix: 'GRC', nextNumber: 9000, padding: 4 }] });
  }
  const [addendum] = await db.select().from(documentTemplateVersions)
    .where(and(eq(documentTemplateVersions.kind, 'TOPUP_ADDENDUM'), eq(documentTemplateVersions.language, 'en'))).orderBy(desc(documentTemplateVersions.version)).limit(1);
  if (!addendum || addendum.isDraft) {
    await db.insert(documentTemplateVersions).values({ kind: 'TOPUP_ADDENDUM', language: 'en', version: (addendum?.version ?? 0) + 1, body: ADDENDUM, isDraft: false, note: 'E2E final wording', createdBy: md.id });
  }
  let [s] = await db.select({ id: schemes.id }).from(schemes).where(eq(schemes.code, TOPUP_SCHEME_CODE));
  if (!s) {
    [s] = await db.insert(schemes).values({ code: TOPUP_SCHEME_CODE, name: 'Top-up test scheme', concernId: concern!.id, loanType: 'GOLD' }).returning({ id: schemes.id });
    await db.insert(schemeVersions).values({ schemeId: s!.id, version: 1, config: CONFIG });
  }
  const today = todayIST();
  const [rate] = await db.insert(goldRates).values({ rateDate: today, purity: 916, ratePaisePerGram: 750_000n, status: 'APPROVED', decidedBy: md.id, decidedAt: new Date() }).returning();
  let [c] = await db.select({ id: customers.id }).from(customers).where(eq(customers.cid, TOPUP_CID));
  if (!c) {
    [c] = await db.insert(customers).values({ cid: TOPUP_CID, branchId: ops.branchId, fullName: 'Selvi Topup', nameNormalised: 'selvi topup', preferredLanguage: 'en' }).returning({ id: customers.id });
  }
  const base = { customerId: c!.id, branchId: ops.branchId, concernId: concern!.id, schemeId: s!.id, staffId: ops.id, rateId: rate!.id };
  const topUpLoanId = await seedLoan(db, { ...base, subHead: 'GRC-T1', principalPaise: 6_000_000n, loanDate: today });
  const renewLoanId = await seedLoan(db, { ...base, subHead: 'GRC-R1', principalPaise: 5_000_000n, loanDate: today });
  const dueLoanId = await seedLoan(db, { ...base, subHead: 'GRC-D1', principalPaise: 3_000_000n, loanDate: addDays(today, -362) });
  return { customerId: c!.id, topUpLoanId, topUpSubHead: 'GRC-T1', renewLoanId, renewSubHead: 'GRC-R1', dueLoanId, dueSubHead: 'GRC-D1' };
}
