import sharp from 'sharp';
import { getDocumentProxy } from 'unpdf';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  appraisals, concerns, customers, documents, eq, generatedDocuments, goldLots, jewels, ledgerAccounts, ledgerEntries, ledgerTransactions, loans,
  payouts, requests,
} from '@mmgc/db';
import { createTestDb, insertTestScheme, type TestDb } from '@mmgc/db/testing';
import { DEFAULT_GOLD_LOAN_CHAIN_VERSION } from '@mmgc/domain';
import { currentTemplate } from '@mmgc/pdf';
import { ValidationError, filesBucket, getObjectBytes, putObject, s3FromEnv, ensureBucket } from '@mmgc/platform';
import { makeStaff, seedBranch } from '@mmgc/platform/testing';
import { jewelPhotoS3Key } from './files-3a';
import { generateLoanDocuments } from './loan-documents';

let t: TestDb;
let ops: Awaited<ReturnType<typeof makeStaff>>;
let appraiser: Awaited<ReturnType<typeof makeStaff>>;
let acc1: Awaited<ReturnType<typeof makeStaff>>;
let acc2: Awaited<ReturnType<typeof makeStaff>>;
let branchId: string;
let concernId: string;
let customerId: string;
let scheme: { schemeId: string; schemeVersion: number };
let cash: string;
let principal: string;
let agreementV2: string;
let seq = 0;

async function pdfText(bytes: Uint8Array): Promise<string> {
  const doc = await getDocumentProxy(new Uint8Array(bytes), { verbosity: 0 });
  let text = '';
  for (let i = 1; i <= doc.numPages; i++) {
    for (const item of (await (await doc.getPage(i)).getTextContent()).items) if ('str' in item) text += `${item.str}${item.hasEOL ? ' ' : ''}`;
  }
  return text.replace(/\s+/g, ' ');
}

/** A booked gold loan: completed + used appraisal with photographed jewels, gold lot, loan, paid cash payout with its ledger posting. */
async function bookedLoan(opts: { paid?: boolean } = {}) {
  const n = ++seq;
  const [a] = await t.db.insert(appraisals).values({ customerId, branchId, appraiserStaffId: appraiser.id }).returning();
  const s3 = s3FromEnv();
  await ensureBucket(s3, filesBucket());
  const png = await sharp({ create: { width: 800, height: 600, channels: 3, background: '#c9a227' } }).png().toBuffer();
  const webp = await sharp({ create: { width: 640, height: 480, channels: 3, background: '#b8892b' } }).webp().toBuffer();
  const lines = [
    { lineNo: 1, description: 'Chain', category: 'CHAIN', grossMg: 24_350, stoneMg: 0, purity: 916, testMethod: 'XRF' as const, huid: 'AB12CD', photo: { bytes: png, mime: 'image/png' } },
    { lineNo: 2, description: 'Bangle pair', category: 'BANGLE', grossMg: 31_200, stoneMg: 1_150, purity: 916, testMethod: 'TOUCHSTONE' as const, huid: null, photo: { bytes: webp, mime: 'image/webp' } },
  ];
  for (const l of lines) {
    const [j] = await t.db.insert(jewels).values({
      appraisalId: a!.id, lineNo: l.lineNo, description: l.description, category: l.category, grossMg: l.grossMg, stoneMg: l.stoneMg,
      netMg: l.grossMg - l.stoneMg, testedPurityPpt: l.purity, purityPpt: l.purity, testMethod: l.testMethod, huid: l.huid, createdBy: appraiser.id,
    }).returning();
    const key = jewelPhotoS3Key(a!.id, j!.id, 1, l.photo.mime);
    await putObject(s3, filesBucket(), key, l.photo.bytes, l.photo.mime);
    await t.db.update(jewels).set({ photoKeys: [key] }).where(eq(jewels.id, j!.id));
  }
  const eligibility = {
    schemes: [{
      schemeId: scheme.schemeId, schemeVersion: scheme.schemeVersion, code: 'T', name: 'Test scheme', eligible: true, reasons: [],
      eligiblePaise: '27200000', ltvBps: 6944, maxLtvBps: 7500, rateBps: 300, interestBasis: 'MONTHLY_RATE',
    }],
    bestFitRule: null, bestFit: null,
  };
  await t.db.update(appraisals).set({
    status: 'COMPLETED', completedAt: new Date('2026-11-28T05:30:00Z'), rateDate: '2026-11-28', valuation: {}, eligibility, totalNetMg: 54_400,
    metalValuePaise: 39_168_000n,
  }).where(eq(appraisals.id, a!.id));
  await t.db.update(appraisals).set({ status: 'USED' }).where(eq(appraisals.id, a!.id));
  const [lot] = await t.db.insert(goldLots).values({
    lotNo: `LOT${String(n).padStart(6, '0')}`, ownerKind: 'LOAN', customerId, branchId, referenceGrossMg: 55_550, referenceNetMg: 54_400,
  }).returning();
  const [loan] = await t.db.insert(loans).values({
    customerId, concernId, type: 'GOLD', subHead: `GRC GL/${String(n).padStart(4, '0')}`, principalPaise: 1_500_000n, source: 'NATIVE', ...scheme,
    loanDate: '2026-11-28', appraisalId: a!.id, goldLotId: lot!.id, agreementTemplateId: agreementV2, createdBy: acc2.id,
  }).returning();
  if (opts.paid !== false) {
    const [r] = await t.db.insert(requests).values({
      ref: `REQ${String(n).padStart(6, '0')}`, type: 'GOLD_LOAN', chainVersion: DEFAULT_GOLD_LOAN_CHAIN_VERSION, customerId, branchId,
      status: 'COMPLETED', closedAt: new Date(), amountPaise: 1_500_000n, raisedBy: ops.id, loanId: loan!.id,
    }).returning();
    const [p] = await t.db.insert(payouts).values({
      requestId: r!.id, purpose: 'LOAN_DISBURSAL', beneficiaryType: 'CUSTOMER', customerId, branchId, amountPaise: 1_500_000n, mode: 'CASH',
      sourceAccountId: cash, preparedBy: acc1.id,
    }).returning();
    const txnId = await t.db.transaction(async (tx) => {
      const [x] = await tx.insert(ledgerTransactions).values({ kind: 'DISBURSAL', businessDate: '2026-11-28', narration: 'Gold loan', branchId, loanId: loan!.id }).returning();
      await tx.insert(ledgerEntries).values([
        { transactionId: x!.id, lineNo: 1, accountId: principal, side: 'DR', amountPaise: 1_500_000n, loanId: loan!.id },
        { transactionId: x!.id, lineNo: 2, accountId: cash, side: 'CR', amountPaise: 1_500_000n, loanId: loan!.id },
      ]);
      return x!.id;
    });
    await t.db.update(payouts).set({ status: 'PAID', checkedBy: acc2.id, checkedAt: new Date('2026-11-28T08:45:00Z'), ledgerTransactionId: txnId, loanId: loan!.id })
      .where(eq(payouts.id, p!.id));
    return { loanId: loan!.id, appraisalId: a!.id, payoutId: p!.id };
  }
  return { loanId: loan!.id, appraisalId: a!.id, payoutId: null };
}

beforeAll(async () => {
  t = await createTestDb();
  ops = await makeStaff(t.db, { roles: ['OPERATIONS'], name: 'Ops One' });
  appraiser = await makeStaff(t.db, { roles: ['APPRAISER'], name: 'Appraiser Anu' });
  acc1 = await makeStaff(t.db, { roles: ['ACCOUNTS'], name: 'Accounts One' });
  acc2 = await makeStaff(t.db, { roles: ['ACCOUNTS'], name: 'Accounts Two' });
  branchId = (await seedBranch(t.db)).id;
  concernId = (await t.db.insert(concerns).values({ code: 'GRC', name: 'GRC' }).returning())[0]!.id;
  customerId = (await t.db.insert(customers).values({
    cid: 'CID0001', branchId, fullName: 'Kumar Selvam', nameNormalised: 'kumar selvam', address: '12 Main Road, Coimbatore', pincode: '641001',
  }).returning())[0]!.id;
  scheme = await insertTestScheme(t.db, concernId);
  cash = (await t.db.insert(ledgerAccounts).values({ code: 'CASH:HO', name: 'Cash', type: 'ASSET', kind: 'CASH', branchId }).returning())[0]!.id;
  principal = (await t.db.insert(ledgerAccounts).values({ code: 'LOAN_PRINCIPAL:GRC:GOLD', name: 'Gold loans', type: 'ASSET', kind: 'LOAN_PRINCIPAL', concernId, loanType: 'GOLD' }).returning())[0]!.id;
  agreementV2 = (await currentTemplate(t.db, 'LOAN_AGREEMENT', 'en'))!.id;
}, 60_000);
afterAll(async () => { await t.drop(); });

const fileOf = async (documentId: string) => {
  const [d] = await t.db.select().from(documents).where(eq(documents.id, documentId));
  return { doc: d!, bytes: await getObjectBytes(s3FromEnv(), filesBucket(), d!.s3Key) };
};

describe('generateLoanDocuments', () => {
  it('renders and files the agreement (pinned template), appraisal slip and payout receipt under the loan', async () => {
    const b = await bookedLoan();
    const r = await generateLoanDocuments(t.db, acc2.actor, b.loanId);

    const agreement = await fileOf(r.agreementDocumentId);
    expect(agreement.doc).toMatchObject({ loanId: b.loanId, customerId, type: 'LOAN_AGREEMENT', category: 'LOAN_AGREEMENT', mime: 'application/pdf' });
    const text = await pdfText(agreement.bytes);
    for (const s of ['Kumar Selvam', 'CID0001', '12 Main Road, Coimbatore 641001', 'GRC GL/', '₹15,000.00', 'Rupees Fifteen Thousand Only', 'Test scheme',
      'Interest: 3% per month', 'Tenure: 12 months, ending on 28 Nov 2027', 'Chain', 'Bangle pair', '54.400 g', '₹3,91,680.00', 'DRAFT']) {
      expect(text).toContain(s);
    }
    const [aLink] = await t.db.select().from(generatedDocuments).where(eq(generatedDocuments.documentId, r.agreementDocumentId));
    expect(aLink).toMatchObject({ kind: 'LOAN_AGREEMENT', templateVersionId: agreementV2, isDraft: true, generatedBy: acc2.id });

    const slip = await fileOf(r.slipDocumentId);
    expect(slip.doc).toMatchObject({ type: 'APPRAISAL_SLIP', category: 'GOLD', loanId: b.loanId });
    const slipText = await pdfText(slip.bytes);
    for (const s of ['Appraiser Anu', '24.350 g', '30.050 g', 'XRF', 'Touchstone', 'AB12CD', '₹2,72,000.00', '69.44%', 'Test scheme', 'HO branch']) {
      expect(slipText).toContain(s);
    }
    expect(slipText).not.toContain('Photo on file'); // the PNG and the WebP were both turned into JPEG thumbnails
    expect((Buffer.from(slip.bytes).toString('latin1').match(/\/Subtype \/Image/g) ?? []).length).toBeGreaterThanOrEqual(3); // logo + 2 photos
    const [sLink] = await t.db.select().from(generatedDocuments).where(eq(generatedDocuments.documentId, r.slipDocumentId));
    expect(sLink).toMatchObject({ kind: 'APPRAISAL_SLIP', appraisalId: b.appraisalId, isDraft: false });

    const receipt = await fileOf(r.receiptDocumentId);
    expect(receipt.doc).toMatchObject({ type: 'PAYOUT_RECEIPT', category: 'PAYMENT', loanId: b.loanId });
    const receiptText = await pdfText(receipt.bytes);
    for (const s of ['₹15,000.00', 'Rupees Fifteen Thousand Only', 'Cash', 'Accounts One', 'Accounts Two', '28 Nov 2026, 14:15 IST']) expect(receiptText).toContain(s);
    const [rLink] = await t.db.select().from(generatedDocuments).where(eq(generatedDocuments.documentId, r.receiptDocumentId));
    expect(rLink).toMatchObject({ kind: 'PAYOUT_RECEIPT', payoutId: b.payoutId });
  });

  it('is idempotent per loan and kind, also when called twice at once', async () => {
    const b = await bookedLoan();
    const [x, y] = await Promise.all([generateLoanDocuments(t.db, null, b.loanId), generateLoanDocuments(t.db, null, b.loanId)]);
    expect(y).toEqual(x);
    expect(await generateLoanDocuments(t.db, acc2.actor, b.loanId)).toEqual(x);
    expect(await t.db.select().from(documents).where(eq(documents.loanId, b.loanId))).toHaveLength(3);
    // A system run files the documents under the staff member who booked the loan.
    expect((await fileOf(x.receiptDocumentId)).doc.uploadedBy).toBe(acc2.id);
  });

  it('refuses a loan that is not paid out yet, or does not exist', async () => {
    const b = await bookedLoan({ paid: false });
    await expect(generateLoanDocuments(t.db, acc2.actor, b.loanId)).rejects.toThrow(ValidationError);
    await expect(generateLoanDocuments(t.db, acc2.actor, b.loanId)).rejects.toThrow(/paid/);
    await expect(generateLoanDocuments(t.db, acc2.actor, '00000000-0000-4000-8000-000000000000')).rejects.toThrow(/not found/);
    expect(await t.db.select().from(documents).where(eq(documents.loanId, b.loanId))).toHaveLength(0);
  });
});
