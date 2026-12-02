// Owner: 3b track C. E2E seed: a booked-looking gold loan under the provisional standard scheme (TEST_SCHEME_CONFIG_V2_MMGC),
// booked 5 days ago for ₹90,000 on a chain (12 g net) and a ring (8 g net) of 916, its lot at the HO counter, and an
// approved 916 rate of ₹7,200 a gram today — the worked examples' figures (close ₹91,350.00; release the chain ₹50,450.00).
// Fresh codes per call, so specs and viewports never collide.
import { randomInt, randomUUID } from 'node:crypto';
import { appraisals, branches, concerns, customerChecklistItems, customers, desc, eq, goldRates, jewels, loanEvents, loans, settings, staff, type Db } from '@mmgc/db';
import { TEST_SCHEME_CONFIG_V2_MMGC, insertTestGoldLot, insertTestScheme } from '@mmgc/db/testing';
import { addDays, todayIST } from '@mmgc/domain';
import { E2E } from './fixtures';

const staffOf = async (db: Db, mobile: string) => (await db.select().from(staff).where(eq(staff.mobile, mobile)))[0]!;

export interface ServicingLoanSeed { loanId: string; subHead: string; lotId: string; lotNo: string; chainId: string; ringId: string; customerName: string }

export async function seedServicingLoan(db: Db): Promise<ServicingLoanSeed> {
  const run = randomUUID().replace(/-/g, '').slice(0, 6).toUpperCase();
  const [ho] = await db.select().from(branches).where(eq(branches.code, 'HO'));
  const [grc] = await db.select().from(concerns).where(eq(concerns.code, 'GRC'));
  const appraiser = await staffOf(db, E2E.appraiser.mobile);
  const md = await staffOf(db, E2E.md1.mobile);
  const ops = await staffOf(db, E2E.operations.mobile);
  const [age] = await db.select().from(settings).where(eq(settings.key, 'appraisal.maxRateAgeDays')).orderBy(desc(settings.version)).limit(1);
  if (!age) await db.insert(settings).values({ key: 'appraisal.maxRateAgeDays', version: 1, value: 3, createdBy: md.id });
  const today = todayIST();
  await db.insert(goldRates).values({ rateDate: today, purity: 916, ratePaisePerGram: 720_000n, status: 'APPROVED', decidedBy: md.id, decidedAt: new Date() });
  const scheme = await insertTestScheme(db, grc!.id, TEST_SCHEME_CONFIG_V2_MMGC);
  const fullName = `Release Seed ${run}`;
  const [c] = await db.insert(customers).values({ cid: `CID${randomInt(10_000_000, 99_999_999)}`, branchId: ho!.id, fullName, nameNormalised: fullName.toLowerCase() }).returning();
  const [a] = await db.insert(appraisals).values({ customerId: c!.id, branchId: ho!.id, appraiserStaffId: appraiser.id }).returning();
  const js = await db.insert(jewels).values([
    { appraisalId: a!.id, lineNo: 1, description: 'Chain', category: 'CHAIN', grossMg: 12_500, stoneMg: 500, netMg: 12_000, testedPurityPpt: 916, purityPpt: 916, testMethod: 'XRF', createdBy: appraiser.id, photoKeys: [`vault/appraisals/${a!.id}/jewels/j1/1.png`] },
    { appraisalId: a!.id, lineNo: 2, description: 'Ring', category: 'RING', grossMg: 8_000, stoneMg: 0, netMg: 8_000, testedPurityPpt: 916, purityPpt: 916, testMethod: 'XRF', createdBy: appraiser.id, photoKeys: [`vault/appraisals/${a!.id}/jewels/j2/1.png`] },
  ]).returning();
  await db.update(appraisals).set({ status: 'COMPLETED', completedAt: new Date(), rateDate: today, valuation: {}, eligibility: {}, totalNetMg: 20_000, metalValuePaise: 14_400_000n }).where(eq(appraisals.id, a!.id));
  await db.update(appraisals).set({ status: 'USED' }).where(eq(appraisals.id, a!.id));
  const loanDate = addDays(today, -5);
  const subHead = `GRC C${run}`;
  let loanId = '';
  const lot = await insertTestGoldLot(db, {
    lotNo: `LOT${randomInt(100_000_000, 999_999_999)}`, ownerKind: 'LOAN', customerId: c!.id, branchId: ho!.id, referenceGrossMg: 20_500, referenceNetMg: 20_000,
    referencePhotoKeys: [`vault/gold-lots/e2e-${run}/reference/1.png`], createdBy: appraiser.id,
  }, {
    holderStaffId: appraiser.id,
    alsoInTx: async (tx, l) => {
      const [loan] = await tx.insert(loans).values({
        customerId: c!.id, concernId: grc!.id, type: 'GOLD', subHead, principalPaise: 9_000_000n, source: 'NATIVE', loanDate, ...scheme, appraisalId: a!.id,
        goldLotId: l.id, createdBy: appraiser.id,
      }).returning();
      loanId = loan!.id;
    },
  });
  for (const j of js) await db.update(jewels).set({ goldLotId: lot.id }).where(eq(jewels.id, j.id));
  await db.insert(loanEvents).values({
    loanId, seq: 1, kind: 'DISBURSAL', eventDate: loanDate, principalPaise: 9_000_000n, createdBy: appraiser.id,
    payload: { requestId: randomUUID(), payoutId: randomUUID(), mode: 'CASH', ledgerTransactionId: randomUUID() },
  });
  await db.insert(customerChecklistItems).values({ customerId: c!.id, requestType: 'GOLD_LOAN', itemCode: 'AADHAAR', loanId, status: 'WITH_US', markedBy: ops.id, markedAt: new Date() });
  return { loanId, subHead, lotId: lot.id, lotNo: lot.lotNo, chainId: js[0]!.id, ringId: js[1]!.id, customerName: fullName };
}
