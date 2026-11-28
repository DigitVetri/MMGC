// Owner: 3a track F. Direct database seeding for the gold-loan journey and loan-page specs (the full journey through
// the other tracks' screens is the integration spec's). Every run uses fresh codes, CIDs and loan numbers.
import { createHash, randomInt, randomUUID } from 'node:crypto';
import {
  appraisals, branches, concerns, createDb, customers, documentTemplateVersions, documents, eq, generatedDocuments, goldLots, jewels,
  loanEvents, loans, schemeVersions, schemes, staff,
} from '@mmgc/db';
import { E2E_DATABASE_URL } from './env';
import { E2E } from './fixtures';

/** A complete scheme config v2 (same as @mmgc/db/testing TEST_SCHEME_CONFIG_V2). */
const SCHEME_V2 = {
  schemaVersion: 2, interestBasis: 'MONTHLY_RATE', rateBps: 200, monthlyToDaily: 'DIV_30', annualToDaily: null, minimumDays: 15,
  graceDays: 7, penalRateBps: 200, penalBasis: 'OVERDUE_INTEREST', penalStart: 'AFTER_INTEREST_DUE', penalFrom: 'GRACE_END',
  partMonthAsFull: null, monthCounting: 'CALENDAR_FROM_LOAN_DATE', interestDueCycle: { kind: 'MONTHLY_ON_LOAN_DAY' }, roundingMode: 'PAISA',
  roundingTieBreak: 'HALF_UP', roundingApplies: 'PER_BREAKDOWN_LINE', allocationOrder: ['INTEREST', 'PENAL', 'PRINCIPAL'],
  loanPerGramPaise: { '916': '500000' }, maxLtvBps: 7500, tenure: { unit: 'MONTHS', count: 12 }, minAmountPaise: null, maxAmountPaise: null,
  emiMethod: null,
};

export interface GoldLoanSeed {
  run: string;
  customerId: string;
  cid: string;
  customerName: string;
  appraisalId: string;
  schemeA: string;
  schemeB: string;
  loanId: string;
  subHead: string;
  otherLoanDocumentId: string;
}

// A tiny PNG (1×1) and PDF for the file routes.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');

export async function seedGoldLoan(): Promise<GoldLoanSeed> {
  const run = randomUUID().slice(0, 6).toUpperCase().replace(/[^A-Z0-9]/g, 'X');
  const { db, pool } = createDb(E2E_DATABASE_URL, { max: 2 });
  try {
    const [ho] = await db.select().from(branches).where(eq(branches.code, 'HO'));
    const [grc] = await db.select().from(concerns).where(eq(concerns.code, 'GRC'));
    const [appraiser] = await db.select().from(staff).where(eq(staff.mobile, E2E.appraiser.mobile));
    const [ops] = await db.select().from(staff).where(eq(staff.mobile, E2E.operations.mobile));
    const scheme = async (code: string, name: string) => {
      const [s] = await db.insert(schemes).values({ code, name, concernId: grc!.id, loanType: 'GOLD' }).returning();
      await db.insert(schemeVersions).values({ schemeId: s!.id, version: 1, config: SCHEME_V2 });
      return s!.id;
    };
    const schemeA = await scheme(`E2EA${run}`, `Gold Plus ${run}`);
    const schemeB = await scheme(`E2EB${run}`, `Gold Saver ${run}`);
    const cid = `CID${randomInt(10_000_000, 99_999_999)}`;
    const customerName = `Murugan Selvam ${run}`;
    const [c] = await db.insert(customers).values({ cid, branchId: ho!.id, fullName: customerName, nameNormalised: customerName.toLowerCase() }).returning();

    const offer = (schemeId: string, over: object) => ({
      schemeId, schemeVersion: 1, code: '', name: '', eligible: true, reasons: [], eligiblePaise: '10000000', ltvBps: 6944, maxLtvBps: 7500,
      rateBps: 200, interestBasis: 'MONTHLY_RATE', ...over,
    });
    const eligibility = {
      schemes: [
        offer(schemeA, { code: `E2EA${run}`, name: `Gold Plus ${run}` }),
        offer(schemeB, { code: `E2EB${run}`, name: `Gold Saver ${run}`, eligible: false, reasons: ['LTV_EXCEEDED'], eligiblePaise: '0' }),
      ],
      bestFitRule: 'HIGHEST_ELIGIBLE_AMOUNT',
      bestFit: { schemeId: schemeA, schemeVersion: 1, reason: { code: 'HIGHEST_ELIGIBLE_AMOUNT', params: {} } },
    };
    const appraisal = async (status: 'COMPLETED' | 'USED') => {
      const [a] = await db.insert(appraisals).values({ customerId: c!.id, branchId: ho!.id, appraiserStaffId: appraiser!.id, requestedBy: ops!.id }).returning();
      const js = await db.insert(jewels).values([
        { appraisalId: a!.id, lineNo: 1, description: 'Rope chain', category: 'CHAIN', grossMg: 12_500, stoneMg: 500, netMg: 12_000, testedPurityPpt: 916, purityPpt: 916, testMethod: 'XRF', createdBy: appraiser!.id, photoKeys: [`vault/appraisals/${a!.id}/jewels/j1/1.png`] },
        { appraisalId: a!.id, lineNo: 2, description: 'Stud earrings', category: 'EARRING', grossMg: 8_000, stoneMg: 0, netMg: 8_000, testedPurityPpt: 916, purityPpt: 916, testMethod: 'TOUCHSTONE', createdBy: appraiser!.id, huid: 'AB12CD' },
      ]).returning();
      await db.update(appraisals).set({
        status: 'COMPLETED', completedAt: new Date(), rateDate: '2026-11-28', totalNetMg: 20_000, metalValuePaise: 14_400_000n, eligibility,
        valuation: { rateDate: '2026-11-28', byPurity: [{ purityPpt: 916, netMg: 20_000, goldRateId: randomUUID(), ratePaisePerGram: '720000', valuePaise: '14400000' }], totalNetMg: 20_000, metalValuePaise: '14400000' },
      }).where(eq(appraisals.id, a!.id));
      if (status === 'USED') await db.update(appraisals).set({ status: 'USED' }).where(eq(appraisals.id, a!.id));
      return { id: a!.id, jewels: js };
    };
    const open = await appraisal('COMPLETED');

    // A booked-looking loan on a second (used) appraisal: gold lot, jewels, DISBURSAL event, agreement PDF.
    const used = await appraisal('USED');
    const [lot] = await db.insert(goldLots).values({
      lotNo: `LOT${randomInt(100_000_000, 999_999_999)}`, ownerKind: 'LOAN', customerId: c!.id, branchId: ho!.id, referenceGrossMg: 20_500,
      referenceNetMg: 20_000, referencePhotoKeys: [`vault/gold-lots/e2e-${run}/reference/1.png`],
    }).returning();
    for (const j of used.jewels) await db.update(jewels).set({ goldLotId: lot!.id }).where(eq(jewels.id, j.id));
    const subHead = `GRC E${run}`;
    const [loan] = await db.insert(loans).values({
      customerId: c!.id, concernId: grc!.id, type: 'GOLD', subHead, principalPaise: 9_000_000n, source: 'NATIVE', loanDate: '2026-11-02',
      schemeId: schemeA, schemeVersion: 1, appraisalId: used.id, goldLotId: lot!.id, createdBy: ops!.id,
    }).returning();
    await db.insert(loanEvents).values({
      loanId: loan!.id, seq: 1, kind: 'DISBURSAL', eventDate: '2026-11-02', principalPaise: 9_000_000n, createdBy: ops!.id,
      payload: { requestId: randomUUID(), payoutId: randomUUID(), mode: 'CASH', ledgerTransactionId: randomUUID() },
    });
    const [tpl] = await db.select().from(documentTemplateVersions).where(eq(documentTemplateVersions.kind, 'LOAN_AGREEMENT')).limit(1);
    const docKey = `vault/customers/${c!.id}/generated/e2e-${run}.pdf`;
    const [doc] = await db.insert(documents).values({
      customerId: c!.id, loanId: loan!.id, type: 'LOAN_AGREEMENT', category: 'LOAN_AGREEMENT', s3Key: docKey,
      sha256: createHash('sha256').update(PDF).digest('hex'), mime: 'application/pdf', sizeBytes: PDF.length, uploadedBy: ops!.id,
    }).returning();
    await db.insert(generatedDocuments).values({ documentId: doc!.id, kind: 'LOAN_AGREEMENT', templateVersionId: tpl!.id, isDraft: true, dataSha256: 'b'.repeat(64) });

    // Another loan of the same customer with its own document (must never be served through the first loan).
    const [other] = await db.insert(loans).values({
      customerId: c!.id, concernId: grc!.id, type: 'GOLD', subHead: `GRC F${run}`, principalPaise: 100n, source: 'NATIVE', loanDate: '2026-10-01',
      schemeId: schemeA, schemeVersion: 1, createdBy: ops!.id,
    }).returning();
    const [otherDoc] = await db.insert(documents).values({
      customerId: c!.id, loanId: other!.id, type: 'PAYOUT_RECEIPT', category: 'PAYMENT', s3Key: `vault/customers/${c!.id}/generated/e2e-${run}-other.pdf`,
      sha256: 'c'.repeat(64), mime: 'application/pdf', sizeBytes: 10, uploadedBy: ops!.id,
    }).returning();

    const { ensureBucket, filesBucket, putObject, s3FromEnv } = await import('@mmgc/platform');
    const s3 = s3FromEnv();
    await ensureBucket(s3, filesBucket());
    await putObject(s3, filesBucket(), docKey, new Uint8Array(PDF), 'application/pdf');
    await putObject(s3, filesBucket(), `vault/gold-lots/e2e-${run}/reference/1.png`, new Uint8Array(PNG), 'image/png');
    await putObject(s3, filesBucket(), `vault/appraisals/${used.id}/jewels/j1/1.png`, new Uint8Array(PNG), 'image/png');

    return {
      run, customerId: c!.id, cid, customerName, appraisalId: open.id, schemeA, schemeB, loanId: loan!.id, subHead, otherLoanDocumentId: otherDoc!.id,
    };
  } finally {
    await pool.end();
  }
}
