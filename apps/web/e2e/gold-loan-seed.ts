// Owner: 3a track F. Direct database seeding for the gold-loan journey and loan-page specs (the full journey through
// the other tracks' screens is the integration spec's). Every run uses fresh codes, CIDs and loan numbers.
// Isolation from the other specs on the shared E2E database: everything sits under a concern of its own (EGLF). It is
// switched on while a spec runs (G-1: no lending under an inactive concern) and switched off again, with the run's
// schemes, after use (retireGoldLoanSeed), so appraisals in other specs never see them as candidates. The appraisals
// are pinned to the approved 916 rate of today (G-2), so a submit on them passes the gold-rate checks.
import { createHash, randomInt, randomUUID } from 'node:crypto';
import {
  and, appraisalGoldRates, appraisals, approvalChainVersions, branches, concerns, createDb, desc, goldRates, customers, documentTemplateVersions, documents, eq, generatedDocuments, inArray, jewels,
  loanEvents, loans, max, requests, schemeVersions, schemes, settings, staff,
} from '@mmgc/db';
import { TEST_SCHEME_CONFIG_V2, insertTestGoldLot } from '@mmgc/db/testing';
import { todayIST } from '@mmgc/domain';
import { E2E_DATABASE_URL } from './env';
import { ensureFinalAgreement } from './agreement-seed';
import { E2E } from './fixtures';

/** The concern the gold-loan specs seed under (never one the other specs use). */
// Letters only: loan.series names concerns by a 2–6 letter code (a submit needs the concern's series, final review I2).
const CONCERN = { code: 'EGLF', name: 'E2E gold-loan specs' };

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
  /** A second customer: an appraisal with no recommendation whose first scheme cannot be chosen, and one still held by a returned request. */
  second: { customerId: string; noBestAppraisalId: string; heldAppraisalId: string; heldRequestId: string; heldRequestRef: string };
}

// A tiny PNG (1×1) and PDF for the file routes.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');

export async function seedGoldLoan(): Promise<GoldLoanSeed> {
  const run = randomUUID().slice(0, 6).toUpperCase().replace(/[^A-Z0-9]/g, 'X');
  const { db, pool } = createDb(E2E_DATABASE_URL, { max: 2 });
  try {
    const [ho] = await db.select().from(branches).where(eq(branches.code, 'HO'));
    await db.insert(concerns).values({ ...CONCERN, active: true }).onConflictDoNothing();
    await db.update(concerns).set({ active: true }).where(eq(concerns.code, CONCERN.code));
    const [concern] = await db.select().from(concerns).where(eq(concerns.code, CONCERN.code));
    const [md] = await db.select().from(staff).where(eq(staff.mobile, E2E.md1.mobile));
    await ensureFinalAgreement(db, md!.id); // decision Q4: submit and booking need a FINAL agreement
    // Booking set-up checked at submit (final review I2): this concern's loan number series (test values), appended.
    const [series] = await db.select().from(settings).where(eq(settings.key, 'loan.series')).orderBy(desc(settings.version)).limit(1);
    const list = (series?.value ?? []) as { concernCode: string }[];
    if (!list.some((x) => x.concernCode === CONCERN.code)) {
      await db.insert(settings).values({
        key: 'loan.series', version: (series?.version ?? 0) + 1, createdBy: md!.id,
        value: [...list, { concernCode: CONCERN.code, loanType: 'GOLD', prefix: 'EGLF', nextNumber: 1, padding: 5 }],
      });
    }
    const [appraiser] = await db.select().from(staff).where(eq(staff.mobile, E2E.appraiser.mobile));
    const [ops] = await db.select().from(staff).where(eq(staff.mobile, E2E.operations.mobile));
    const scheme = async (code: string, name: string) => {
      const [s] = await db.insert(schemes).values({ code, name, concernId: concern!.id, loanType: 'GOLD' }).returning();
      await db.insert(schemeVersions).values({ schemeId: s!.id, version: 1, config: TEST_SCHEME_CONFIG_V2 });
      return s!.id;
    };
    const schemeA = await scheme(`E2EA${run}`, `Gold Plus ${run}`);
    const schemeB = await scheme(`E2EB${run}`, `Gold Saver ${run}`);
    const cid = `CID${randomInt(10_000_000, 99_999_999)}`;
    const customerName = `Murugan Selvam ${run}`;
    const [c] = await db.insert(customers).values({ cid, branchId: ho!.id, fullName: customerName, nameNormalised: customerName.toLowerCase() }).returning();

    const offer = (schemeId: string, over: object) => ({
      schemeId, schemeVersion: 1, code: '', name: '', eligible: true, reasons: [], eligiblePaise: '10000000', ltvBps: 6944, maxLtvBps: 7500,
      rateBps: TEST_SCHEME_CONFIG_V2.rateBps, interestBasis: 'MONTHLY_RATE', ...over,
    });
    const eligibility = {
      schemes: [
        offer(schemeA, { code: `E2EA${run}`, name: `Gold Plus ${run}` }),
        offer(schemeB, { code: `E2EB${run}`, name: `Gold Saver ${run}`, eligible: false, reasons: ['LTV_EXCEEDED'], eligiblePaise: '0' }),
      ],
      bestFitRule: 'HIGHEST_ELIGIBLE_AMOUNT',
      bestFit: { schemeId: schemeA, schemeVersion: 1, reason: { code: 'HIGHEST_ELIGIBLE_AMOUNT', params: {} } },
    };
    const rateDate = todayIST();
    // G-2: today's approved 916 rate (the latest decision), or a new approved one.
    const [current] = await db.select({ id: goldRates.id }).from(goldRates)
      .where(and(eq(goldRates.rateDate, rateDate), eq(goldRates.purity, 916), eq(goldRates.status, 'APPROVED')))
      .orderBy(desc(goldRates.decidedAt), desc(goldRates.proposedAt), desc(goldRates.id)).limit(1);
    const goldRateId = current?.id ?? (await db.insert(goldRates).values({
      rateDate, purity: 916, ratePaisePerGram: 720_000n, status: 'APPROVED', decidedBy: md!.id, decidedAt: new Date(), // proposer ≠ decider: no proposer row
    }).returning())[0]!.id;
    const appraisal = async (status: 'COMPLETED' | 'USED', customerId: string = c!.id, elig: object = eligibility) => {
      const [a] = await db.insert(appraisals).values({ customerId, branchId: ho!.id, appraiserStaffId: appraiser!.id, requestedBy: ops!.id }).returning();
      const js = await db.insert(jewels).values([
        { appraisalId: a!.id, lineNo: 1, description: 'Rope chain', category: 'CHAIN', grossMg: 12_500, stoneMg: 500, netMg: 12_000, testedPurityPpt: 916, purityPpt: 916, testMethod: 'XRF', createdBy: appraiser!.id, photoKeys: [`vault/appraisals/${a!.id}/jewels/j1/1.png`] },
        { appraisalId: a!.id, lineNo: 2, description: 'Stud earrings', category: 'EARRING', grossMg: 8_000, stoneMg: 0, netMg: 8_000, testedPurityPpt: 916, purityPpt: 916, testMethod: 'TOUCHSTONE', createdBy: appraiser!.id, huid: 'AB12CD' },
      ]).returning();
      await db.update(appraisals).set({
        status: 'COMPLETED', completedAt: new Date(), rateDate, totalNetMg: 20_000, metalValuePaise: 14_400_000n, eligibility: elig,
        valuation: { rateDate, byPurity: [{ purityPpt: 916, netMg: 20_000, goldRateId, ratePaisePerGram: '720000', valuePaise: '14400000' }], totalNetMg: 20_000, metalValuePaise: '14400000' },
      }).where(eq(appraisals.id, a!.id));
      await db.insert(appraisalGoldRates).values({ appraisalId: a!.id, purity: 916, goldRateId });
      if (status === 'USED') await db.update(appraisals).set({ status: 'USED' }).where(eq(appraisals.id, a!.id));
      return { id: a!.id, jewels: js };
    };
    const open = await appraisal('COMPLETED');

    // Second customer. No recommendation (MD rule unset) with the ineligible scheme listed first: the scheme step's error
    // focus must skip its disabled radio. And an appraisal freed while its request is sent back (still held by it).
    const name2 = `Selvi Arumugam ${run}`;
    const [c2] = await db.insert(customers).values({
      cid: `CID${randomInt(10_000_000, 99_999_999)}`, branchId: ho!.id, fullName: name2, nameNormalised: name2.toLowerCase(),
    }).returning();
    const noBest = await appraisal('COMPLETED', c2!.id, { schemes: [...eligibility.schemes].reverse(), bestFitRule: null, bestFit: null });
    const held = await appraisal('COMPLETED', c2!.id);
    const [chain] = await db.select({ v: max(approvalChainVersions.version) }).from(approvalChainVersions).where(eq(approvalChainVersions.requestType, 'GOLD_LOAN'));
    const [heldRequest] = await db.insert(requests).values({
      ref: `REQ9${randomInt(10_000_000, 99_999_999)}`, type: 'GOLD_LOAN', chainVersion: chain!.v!, customerId: c2!.id, branchId: ho!.id,
      status: 'RETURNED', appraisalId: held.id, amountPaise: 7_200_000n, raisedBy: ops!.id, data: {},
    }).returning();

    // A booked-looking loan on a second (used) appraisal: gold lot, jewels, DISBURSAL event, agreement PDF.
    const used = await appraisal('USED');
    // Stage 4: the lot with its INTAKE (at the HO counter, held by the appraiser) and the loan pointing at it, in one transaction.
    const subHead = `E2EF E${run}`;
    let loan: typeof loans.$inferSelect | undefined;
    const lot = await insertTestGoldLot(db, {
      lotNo: `LOT${randomInt(100_000_000, 999_999_999)}`, ownerKind: 'LOAN', customerId: c!.id, branchId: ho!.id, referenceGrossMg: 20_500,
      referenceNetMg: 20_000, referencePhotoKeys: [`vault/gold-lots/e2e-${run}/reference/1.png`],
    }, {
      holderStaffId: appraiser!.id,
      alsoInTx: async (tx, l) => {
        [loan] = await tx.insert(loans).values({
          customerId: c!.id, concernId: concern!.id, type: 'GOLD', subHead, principalPaise: 9_000_000n, source: 'NATIVE', loanDate: '2026-11-02',
          schemeId: schemeA, schemeVersion: 1, appraisalId: used.id, goldLotId: l.id, createdBy: ops!.id,
        }).returning();
      },
    });
    for (const j of used.jewels) await db.update(jewels).set({ goldLotId: lot.id }).where(eq(jewels.id, j.id));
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
      customerId: c!.id, concernId: concern!.id, type: 'GOLD', subHead: `E2EF F${run}`, principalPaise: 100n, source: 'NATIVE', loanDate: '2026-10-01',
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
      second: { customerId: c2!.id, noBestAppraisalId: noBest.id, heldAppraisalId: held.id, heldRequestId: heldRequest!.id, heldRequestRef: heldRequest!.ref },
    };
  } finally {
    await pool.end();
  }
}

/** Switches the run's schemes off once its specs are done, so no later appraisal offers them. */
export async function retireGoldLoanSeed(seed: GoldLoanSeed | undefined): Promise<void> {
  if (!seed) return;
  const { db, pool } = createDb(E2E_DATABASE_URL, { max: 1 });
  try {
    await db.update(schemes).set({ active: false }).where(inArray(schemes.id, [seed.schemeA, seed.schemeB]));
    await db.update(concerns).set({ active: false }).where(eq(concerns.code, CONCERN.code));
    // Its loan series goes too: the settings screen offers only active concerns, so a series of a switched-off concern
    // would break the next save there (settings.spec).
    const [series] = await db.select().from(settings).where(eq(settings.key, 'loan.series')).orderBy(desc(settings.version)).limit(1);
    const list = (series?.value ?? []) as { concernCode: string }[];
    if (series && list.some((x) => x.concernCode === CONCERN.code)) {
      const [md] = await db.select().from(staff).where(eq(staff.mobile, E2E.md1.mobile));
      await db.insert(settings).values({
        key: 'loan.series', version: series.version + 1, createdBy: md!.id, value: list.filter((x) => x.concernCode !== CONCERN.code),
      });
    }
  } finally {
    await pool.end();
  }
}
