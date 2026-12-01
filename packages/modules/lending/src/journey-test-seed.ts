// Test-only seed helpers for the journey and loan-page tests (track F). Not exported from the package index.
import { createHash, randomUUID as uuid4 } from 'node:crypto';
import { and, appraisalGoldRates, appraisals, desc, customers, eq, goldRates, importBatches, jewels, loanEvents, loans, type Db } from '@mmgc/db';
import { insertTestGoldLot } from '@mmgc/db/testing';
import { todayIST, type AppraisalEligibilitySnapshot } from '@mmgc/domain';

let cidSeq = 100;
export async function seedCustomer(db: Db, branchId: string, fullName = 'Kumaravel Ramasamy'): Promise<{ id: string; cid: string }> {
  const cid = `CID${String(++cidSeq).padStart(4, '0')}`;
  const [c] = await db.insert(customers).values({ cid, branchId, fullName, nameNormalised: fullName.toLowerCase() }).returning();
  return { id: c!.id, cid };
}

export const offer = (
  schemeId: string, over: Partial<AppraisalEligibilitySnapshot['schemes'][number]> = {},
): AppraisalEligibilitySnapshot['schemes'][number] => ({
  schemeId, schemeVersion: 1, code: 'S', name: 'Scheme', eligible: true, reasons: [], eligiblePaise: '10000000', ltvBps: 7000, maxLtvBps: 7500,
  rateBps: 200, interestBasis: 'MONTHLY_RATE', ...over,
});

const valuation = (metalValuePaise: string, rateDate: string, goldRateId: string) => ({
  rateDate,
  byPurity: [{ purityPpt: 916, netMg: 20_000, goldRateId, ratePaisePerGram: '720000', valuePaise: metalValuePaise }],
  totalNetMg: 20_000,
  metalValuePaise,
});

/** The current APPROVED 916 rate of `rateDate`, or a new one (decided by `deciderId`); `fresh` always adds a newer one. */
export async function seedApprovedRate(db: Db, rateDate: string, deciderId: string, opts: { fresh?: boolean; ratePaisePerGram?: bigint } = {}): Promise<string> {
  if (!opts.fresh) {
    const [cur] = await db.select({ id: goldRates.id }).from(goldRates)
      .where(and(eq(goldRates.rateDate, rateDate), eq(goldRates.purity, 916), eq(goldRates.status, 'APPROVED')))
      .orderBy(desc(goldRates.decidedAt), desc(goldRates.proposedAt), desc(goldRates.id)).limit(1);
    if (cur) return cur.id;
  }
  const ratePaisePerGram = opts.ratePaisePerGram ?? 720_000n;
  const [r] = await db.insert(goldRates).values({ rateDate, purity: 916, ratePaisePerGram, status: 'APPROVED', decidedBy: deciderId, decidedAt: new Date() }).returning();
  return r!.id;
}

/**
 * A COMPLETED appraisal with two 916 jewels (20 g net in all) and the given frozen eligibility, valued at a freshly
 * APPROVED 916 rate of `rateDate` (default today, IST), pinned in appraisal_gold_rates.
 */
export async function seedCompletedAppraisal(
  db: Db,
  o: {
    customerId: string; branchId: string; appraiserId: string; eligibility: AppraisalEligibilitySnapshot; status?: 'COMPLETED' | 'USED';
    rateDate?: string;
  },
): Promise<{ id: string; jewelIds: string[]; goldRateId: string; rateDate: string }> {
  const rateDate = o.rateDate ?? todayIST();
  const goldRateId = await seedApprovedRate(db, rateDate, o.appraiserId);
  const [a] = await db.insert(appraisals).values({ customerId: o.customerId, branchId: o.branchId, appraiserStaffId: o.appraiserId }).returning();
  const js = await db.insert(jewels).values([
    { appraisalId: a!.id, lineNo: 1, description: 'Chain', category: 'CHAIN', grossMg: 12_500, stoneMg: 500, netMg: 12_000, testedPurityPpt: 916, purityPpt: 916, testMethod: 'TOUCHSTONE', createdBy: o.appraiserId, photoKeys: [`vault/appraisals/${a!.id}/jewels/x/1.jpg`, `vault/appraisals/${a!.id}/jewels/x/2.png`] },
    { appraisalId: a!.id, lineNo: 2, description: 'Ring', category: 'RING', grossMg: 8_000, stoneMg: 0, netMg: 8_000, testedPurityPpt: 916, purityPpt: 916, testMethod: 'XRF', createdBy: o.appraiserId, huid: 'AB12CD' },
  ]).returning();
  await db.update(appraisals).set({
    status: 'COMPLETED', completedAt: new Date(), rateDate, valuation: valuation('14400000', rateDate, goldRateId), eligibility: o.eligibility,
    totalNetMg: 20_000, metalValuePaise: 14_400_000n,
  }).where(eq(appraisals.id, a!.id));
  await db.insert(appraisalGoldRates).values({ appraisalId: a!.id, purity: 916, goldRateId });
  if (o.status === 'USED') await db.update(appraisals).set({ status: 'USED' }).where(eq(appraisals.id, a!.id));
  return { id: a!.id, jewelIds: js.map((j) => j.id), goldRateId, rateDate };
}

/** A booked-looking NATIVE gold loan: USED appraisal, gold lot with its jewels, DISBURSAL event. */
export async function seedNativeLoan(
  db: Db,
  o: { customerId: string; branchId: string; concernId: string; scheme: { schemeId: string; schemeVersion: number }; staffId: string; subHead: string; loanDate?: string },
): Promise<{ loanId: string; lotId: string; jewelIds: string[]; appraisalId: string }> {
  const { id: appraisalId, jewelIds } = await seedCompletedAppraisal(db, {
    customerId: o.customerId, branchId: o.branchId, appraiserId: o.staffId, status: 'USED',
    eligibility: { schemes: [offer(o.scheme.schemeId)], bestFitRule: null, bestFit: null },
  });
  // Stage 4: the lot with its INTAKE (held by the appraiser of record) and the loan pointing at it, in one transaction.
  let loan: typeof loans.$inferSelect | undefined;
  const lot = await insertTestGoldLot(db, {
    lotNo: `LOT${String(Math.floor(Math.random() * 900_000) + 100_000)}`, ownerKind: 'LOAN', customerId: o.customerId, branchId: o.branchId,
    referenceGrossMg: 20_500, referenceNetMg: 20_000, referencePhotoKeys: ['vault/gold-lots/l/reference/1.webp'],
  }, {
    holderStaffId: o.staffId,
    alsoInTx: async (tx, l) => {
      [loan] = await tx.insert(loans).values({
        customerId: o.customerId, concernId: o.concernId, type: 'GOLD', subHead: o.subHead, principalPaise: 9_000_000n, source: 'NATIVE',
        loanDate: o.loanDate ?? '2026-11-01', ...o.scheme, appraisalId, goldLotId: l.id, createdBy: o.staffId,
      }).returning();
    },
  });
  for (const id of jewelIds) await db.update(jewels).set({ goldLotId: lot.id }).where(eq(jewels.id, id));
  await db.insert(loanEvents).values({
    loanId: loan!.id, seq: 1, kind: 'DISBURSAL', eventDate: o.loanDate ?? '2026-11-01', principalPaise: 9_000_000n, createdBy: o.staffId,
    payload: { requestId: uuid4(), payoutId: uuid4(), mode: 'CASH', ledgerTransactionId: uuid4() },
  });
  return { loanId: loan!.id, lotId: lot.id, jewelIds, appraisalId };
}

/** An IMPORT loan (no scheme) with its OPENING_BALANCE event. */
export async function seedImportedLoan(
  db: Db,
  o: { customerId: string; concernId: string; staffId: string; subHead: string; loanDate?: string | null; status?: 'OPEN' | 'REVIEW' | 'CLOSED' },
): Promise<{ loanId: string }> {
  const sha = createHash('sha256').update(uuid4()).digest('hex');
  const [b] = await db.insert(importBatches).values({ fileName: 'sheet.xlsx', fileSha256: sha, s3Key: `imports/${sha}`, mime: 'application/vnd.ms-excel', sizeBytes: 10, uploadedBy: o.staffId }).returning();
  const [loan] = await db.insert(loans).values({
    customerId: o.customerId, concernId: o.concernId, type: 'GOLD', subHead: o.subHead, principalPaise: 5_000_000n, source: 'IMPORT',
    importBatchId: b!.id, loanDate: o.loanDate === undefined ? '2025-01-15' : o.loanDate, status: o.status ?? 'OPEN', roiBpsPerMonth: 200,
  }).returning();
  await db.insert(loanEvents).values({
    loanId: loan!.id, seq: 1, kind: 'OPENING_BALANCE', eventDate: '2026-10-31', principalPaise: 5_000_000n, interestPaise: 120_000n,
    importBatchId: b!.id, payload: { monthsDue: 2, lastPaidDate: '2026-08-31', lastPaidPaise: '100000' },
  });
  return { loanId: loan!.id };
}
