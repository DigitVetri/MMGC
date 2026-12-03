import sharp from 'sharp';
import { getDocumentProxy } from 'unpdf';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  actionItems, and, appraisals, isNull, loanDocumentJobs, sql, concerns, customers, documentTemplateVersions, documents, eq, generatedDocuments, jewels, ledgerAccounts, ledgerEntries, ledgerTransactions, loans,
  payouts, requests,
} from '@mmgc/db';
import { TEST_SCHEME_CONFIG_V2, createTestDb, insertTestGoldLot, insertTestScheme, type TestDb } from '@mmgc/db/testing';
import { DEFAULT_GOLD_LOAN_CHAIN_VERSION } from '@mmgc/domain';
import { currentTemplate } from '@mmgc/pdf';
import { ALL_BRANCH_ROLES, ForbiddenError, ValidationError, filesBucket, rolesWith, getObjectBytes, putObject, s3FromEnv, ensureBucket } from '@mmgc/platform';
import { makeStaff, seedBranch } from '@mmgc/platform/testing';
import { jewelPhotoS3Key } from './files-3a';
import { generateLoanDocuments, runPendingLoanDocuments } from './loan-documents';

// I6 rule (Stage 2 re-review): PDF rendering and storage writes never run while the company-wide audit-chain lock
// (pg_advisory_xact_lock(727360001), taken by the first audit row of a transaction) is held. Every S3 put is probed
// from another connection: the lock must be free at that moment.
const AUDIT_CHAIN_LOCK = 727360001;
const lockProbe = vi.hoisted(() => ({ url: '', heldDuringPut: 0, puts: 0 }));
vi.mock('@mmgc/platform', async (orig) => {
  const real = await orig<typeof import('@mmgc/platform')>();
  return {
    ...real,
    putObject: async (...a: Parameters<typeof real.putObject>) => {
      if (lockProbe.url && String(a[2]).includes('/generated/')) {
        const { db: probe, pool } = (await import('@mmgc/db')).createDb(lockProbe.url, { max: 1 });
        try {
          const got = await probe.execute(sql`SELECT pg_try_advisory_lock(${AUDIT_CHAIN_LOCK}) AS ok`);
          if ((got.rows[0] as { ok: boolean }).ok) await probe.execute(sql`SELECT pg_advisory_unlock(${AUDIT_CHAIN_LOCK})`);
          else lockProbe.heldDuringPut += 1;
          lockProbe.puts += 1;
        } finally {
          await pool.end();
        }
      }
      return real.putObject(...a);
    },
  };
});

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
interface BookedLoanOptions {
  paid?: boolean;
  /** Replaces the appraisal's eligibility snapshot. */
  eligibility?: unknown;
  /** Per jewel line: 'missing' = a photo key with no stored object; 'corrupt' = stored bytes that are not an image. */
  photo?: Partial<Record<1 | 2, 'missing' | 'corrupt'>>;
  agreementTemplateId?: string;
  /**
   * Books under this scheme version with the loan guards off for that one insert — a loan booked before a rule was added
   * to its version (2 Dec review I1), which the DB now refuses to book.
   */
  bookedBeforeRule?: { schemeId: string; schemeVersion: number };
}
async function bookedLoan(opts: BookedLoanOptions = {}) {
  const n = ++seq;
  const sch = opts.bookedBeforeRule ?? scheme;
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
    const how = opts.photo?.[l.lineNo as 1 | 2];
    if (how !== 'missing') await putObject(s3, filesBucket(), key, how === 'corrupt' ? Buffer.from('not an image at all') : l.photo.bytes, l.photo.mime);
    await t.db.update(jewels).set({ photoKeys: [key] }).where(eq(jewels.id, j!.id));
  }
  const eligibility = opts.eligibility !== undefined ? opts.eligibility : {
    schemes: [{
      schemeId: sch.schemeId, schemeVersion: sch.schemeVersion, code: 'T', name: 'Test scheme', eligible: true, reasons: [],
      eligiblePaise: '27200000', ltvBps: 6944, maxLtvBps: 7500, rateBps: 300, interestBasis: 'MONTHLY_RATE',
    }],
    bestFitRule: null, bestFit: null,
  };
  await t.db.update(appraisals).set({
    status: 'COMPLETED', completedAt: new Date('2026-11-28T05:30:00Z'), rateDate: '2026-11-28', valuation: {}, eligibility, totalNetMg: 54_400,
    metalValuePaise: 39_168_000n,
  }).where(eq(appraisals.id, a!.id));
  await t.db.update(appraisals).set({ status: 'USED' }).where(eq(appraisals.id, a!.id));
  // Stage 4: the lot with its INTAKE event and the loan pointing at it, in one transaction.
  let loan: typeof loans.$inferSelect | undefined;
  await insertTestGoldLot(t.db, {
    lotNo: `LOT${String(n).padStart(6, '0')}`, ownerKind: 'LOAN', customerId, branchId, referenceGrossMg: 55_550, referenceNetMg: 54_400,
  }, {
    holderStaffId: acc2.id,
    alsoInTx: async (tx, l) => {
      if (opts.bookedBeforeRule) await tx.execute(sql`SET LOCAL session_replication_role = replica`);
      [loan] = await tx.insert(loans).values({
        customerId, concernId, type: 'GOLD', subHead: `GRC GL/${String(n).padStart(4, '0')}`, principalPaise: 1_500_000n, source: 'NATIVE', ...sch,
        loanDate: '2026-11-28', appraisalId: a!.id, goldLotId: l.id, agreementTemplateId: opts.agreementTemplateId ?? agreementV2, createdBy: acc2.id,
      }).returning();
      if (opts.bookedBeforeRule) await tx.execute(sql`SET LOCAL session_replication_role = origin`);
    },
  });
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
    // Security m11: human references (the request's REQ number), never an internal id.
    const [req] = await t.db.select({ ref: requests.ref, round: payouts.requestRound }).from(payouts).innerJoin(requests, eq(requests.id, payouts.requestId))
      .where(eq(payouts.id, b.payoutId!));
    expect(slipText).toContain(req!.ref);
    expect(slipText).not.toContain(b.appraisalId);
    expect(slipText).not.toContain('Photo could not be printed'); // the PNG and the WebP were both turned into JPEG thumbnails
    expect((Buffer.from(slip.bytes).toString('latin1').match(/\/Subtype \/Image/g) ?? []).length).toBeGreaterThanOrEqual(3); // logo + 2 photos
    const [sLink] = await t.db.select().from(generatedDocuments).where(eq(generatedDocuments.documentId, r.slipDocumentId));
    expect(sLink).toMatchObject({ kind: 'APPRAISAL_SLIP', appraisalId: b.appraisalId, isDraft: false });

    const receipt = await fileOf(r.receiptDocumentId);
    expect(receipt.doc).toMatchObject({ type: 'PAYOUT_RECEIPT', category: 'PAYMENT', loanId: b.loanId });
    const receiptText = await pdfText(receipt.bytes);
    for (const s of ['₹15,000.00', 'Rupees Fifteen Thousand Only', 'Cash', 'Accounts One', 'Accounts Two', '28 Nov 2026, 14:15 IST']) expect(receiptText).toContain(s);
    expect(receiptText).toContain(`${req!.ref}/${req!.round}`);
    expect(receiptText).not.toContain(b.payoutId!);
    const [rLink] = await t.db.select().from(generatedDocuments).where(eq(generatedDocuments.documentId, r.receiptDocumentId));
    expect(rLink).toMatchObject({ kind: 'PAYOUT_RECEIPT', payoutId: b.payoutId });
  });

  it('2 Dec review I1: a loan booked under a version that predates the I-2 rule still gets its documents; the agreement says the rule is not set', async () => {
    const before2Dec = await insertTestScheme(t.db, concernId, {
      ...TEST_SCHEME_CONFIG_V2, partMonthAsFull: { thresholdDays: 15 }, partMonthAppliesOn: 'CLOSING_ONLY', partMonthCharge: 'ONE_MONTH_AT_MONTHLY_RATE',
      partMonthAfterByDays: null,
    });
    const b = await bookedLoan({ bookedBeforeRule: before2Dec });
    const r = await generateLoanDocuments(t.db, acc2.actor, b.loanId);
    const text = await pdfText((await fileOf(r.agreementDocumentId)).bytes);
    expect(text).toContain('only when the loan is closed');
    expect(text).toContain('is not set in this scheme yet');
  });

  it('renders and stores every PDF before its first audit row (the audit-chain lock is free during storage writes)', async () => {
    const b = await bookedLoan();
    lockProbe.url = t.url;
    try {
      await generateLoanDocuments(t.db, acc2.actor, b.loanId);
    } finally {
      lockProbe.url = '';
    }
    expect(lockProbe.puts).toBe(3);
    expect(lockProbe.heldDuringPut).toBe(0);
  });

  it('D-7: marks the loan’s outbox row done; the worker retries failures with backoff and tells Accounts after the third', async () => {
    const ok = await bookedLoan();
    await t.db.insert(loanDocumentJobs).values({ loanId: ok.loanId });
    const failing = await bookedLoan({ eligibility: {} }); // generation refuses (no eligibility snapshot) every time
    await t.db.insert(loanDocumentJobs).values({ loanId: failing.loanId });
    const job = async (loanId: string) => (await t.db.select().from(loanDocumentJobs).where(eq(loanDocumentJobs.loanId, loanId)))[0]!;
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      let now = new Date();
      const first = await runPendingLoanDocuments(t.db, now);
      expect(first).toMatchObject({ generated: 1, failed: 1 });
      expect((await job(ok.loanId)).doneAt).not.toBeNull();
      expect(await t.db.select().from(documents).where(eq(documents.loanId, ok.loanId))).toHaveLength(3);
      const f1 = await job(failing.loanId);
      expect(f1).toMatchObject({ attempts: 1, doneAt: null, lastFailureRef: expect.stringMatching(/^[0-9A-F]{8}$/) });
      expect(f1.nextAttemptAt.getTime()).toBeGreaterThan(now.getTime());
      // Not due yet: nothing runs. Then two more failed attempts once each is due.
      expect(await runPendingLoanDocuments(t.db, now)).toMatchObject({ generated: 0, failed: 0 });
      const item = () => t.db.select().from(actionItems).where(and(eq(actionItems.dedupeKey, `payout.loanDocumentsFailed:${failing.loanId}`), isNull(actionItems.doneAt)));
      for (const attempts of [2, 3]) {
        expect(await item()).toHaveLength(0);
        now = new Date((await job(failing.loanId)).nextAttemptAt.getTime() + 1000);
        await runPendingLoanDocuments(t.db, now);
        expect((await job(failing.loanId)).attempts).toBe(attempts);
      }
      const [raised] = await item();
      expect(raised).toMatchObject({ kind: 'payout.loanDocumentsFailed', assigneeRole: 'ACCOUNTS', href: `/loans/${failing.loanId}` });
      // Security m4: a later failure refreshes the open item (attempts and the newest reference), and the log line
      // carries what IT needs (name, code, stack frames) with that reference — never the error message.
      now = new Date((await job(failing.loanId)).nextAttemptAt.getTime() + 1000);
      spy.mockClear();
      await runPendingLoanDocuments(t.db, now);
      const f4 = await job(failing.loanId);
      const [refreshed] = await item();
      expect(refreshed!.id).toBe(raised!.id);
      expect(refreshed!.params).toMatchObject({ attempts: 4, ref: f4.lastFailureRef });
      const logged = spy.mock.calls.find((c) => c[0] === '[loan-documents] generation failed')![1] as Record<string, unknown>;
      expect(logged).toMatchObject({ ref: f4.lastFailureRef, loanId: failing.loanId, attempts: 4, error: expect.objectContaining({ name: 'ValidationError' }) });
      expect(String((logged.error as { stack: string | null }).stack)).toMatch(/^\s+at /);
    } finally {
      spy.mockRestore();
    }
  });

  it('D-7: once generation works, the job is done and the Accounts item closes', async () => {
    const b = await bookedLoan();
    await t.db.insert(loanDocumentJobs).values({ loanId: b.loanId, attempts: 3, nextAttemptAt: new Date(Date.now() - 1000) });
    await t.db.insert(actionItems).values({ kind: 'payout.loanDocumentsFailed', assigneeRole: 'ACCOUNTS', dedupeKey: `payout.loanDocumentsFailed:${b.loanId}`, params: {} });
    expect(await runPendingLoanDocuments(t.db, new Date())).toMatchObject({ generated: 1, failed: 0 });
    expect(await t.db.select().from(actionItems).where(and(eq(actionItems.dedupeKey, `payout.loanDocumentsFailed:${b.loanId}`), isNull(actionItems.doneAt)))).toHaveLength(0);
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

  it('only staff who can book loans run it (the payout checker can); a system run needs no actor', async () => {
    const b = await bookedLoan();
    await expect(generateLoanDocuments(t.db, ops.actor, b.loanId)).rejects.toThrow(ForbiddenError);
    await expect(generateLoanDocuments(t.db, appraiser.actor, b.loanId)).rejects.toThrow(ForbiddenError);
    expect(await t.db.select().from(documents).where(eq(documents.loanId, b.loanId))).toHaveLength(0);
    const oh = await makeStaff(t.db, { roles: ['OH'], name: 'Ops Head' });
    await generateLoanDocuments(t.db, oh.actor, b.loanId);
    expect(await t.db.select().from(documents).where(eq(documents.loanId, b.loanId))).toHaveLength(3);
  });

  it('branch scope: every role that may book works across branches today, so the out-of-scope refusal (NotFound) cannot be reached yet', () => {
    // generateLoanDocuments answers NotFound when can(actor, 'loans.book', { branchId: customer's branch }) is false. If a
    // branch-limited role ever gets loans.book, this test fails: then add a test that such an actor gets NotFound.
    expect(rolesWith('loans.book').every((r) => ALL_BRANCH_ROLES.has(r))).toBe(true);
  });

  it('never prints a made-up eligible amount: a missing or unmatched eligibility snapshot refuses, nothing filed', async () => {
    for (const eligibility of [{ broken: true }, { schemes: [], bestFitRule: null, bestFit: null }]) {
      const b = await bookedLoan({ eligibility });
      await expect(generateLoanDocuments(t.db, acc2.actor, b.loanId)).rejects.toThrow(ValidationError);
      await expect(generateLoanDocuments(t.db, acc2.actor, b.loanId)).rejects.toThrow(/eligib/);
      expect(await t.db.select().from(documents).where(eq(documents.loanId, b.loanId))).toHaveLength(0);
    }
  });

  it('a photo that is missing from storage or cannot be decoded prints "Photo could not be printed"', async () => {
    const b = await bookedLoan({ photo: { 1: 'missing', 2: 'corrupt' } });
    const r = await generateLoanDocuments(t.db, acc2.actor, b.loanId);
    const text = await pdfText((await fileOf(r.slipDocumentId)).bytes);
    expect(text.match(/Photo could not be printed/g)).toHaveLength(2);
  });

  it('any other storage error fails the whole run (so it is retried), nothing filed', async () => {
    const b = await bookedLoan();
    // Storage refuses the credentials (a missing bucket would not do: SeaweedFS answers NoSuchKey and creates buckets on write).
    const saved = { key: process.env.S3_ACCESS_KEY, secret: process.env.S3_SECRET_KEY };
    process.env.S3_ACCESS_KEY = 'wrong-key';
    process.env.S3_SECRET_KEY = 'wrong-secret';
    // The files client is one per process (platform filesS3): drop the cached one so the wrong credentials are used.
    const cache = globalThis as unknown as { __mmgcFilesS3?: unknown };
    const cached = cache.__mmgcFilesS3;
    cache.__mmgcFilesS3 = undefined;
    try {
      // Any storage refusal (the client's first call ensures the bucket, so SeaweedFS may answer a generic error).
      await expect(generateLoanDocuments(t.db, acc2.actor, b.loanId)).rejects.toThrow();
    } finally {
      // Assigning undefined would store the string "undefined".
      if (saved.key === undefined) delete process.env.S3_ACCESS_KEY; else process.env.S3_ACCESS_KEY = saved.key;
      if (saved.secret === undefined) delete process.env.S3_SECRET_KEY; else process.env.S3_SECRET_KEY = saved.secret;
      cache.__mmgcFilesS3 = cached;
    }
    expect(await t.db.select().from(documents).where(eq(documents.loanId, b.loanId))).toHaveLength(0);
  });

  it('refuses when the pinned agreement version is not a loan agreement', async () => {
    const [receiptTpl] = await t.db.insert(documentTemplateVersions).values({
      kind: 'PAYOUT_RECEIPT', language: 'en', version: 1, body: 'Receipt wording that is long enough', isDraft: true,
    }).returning();
    const b = await bookedLoan({ agreementTemplateId: receiptTpl!.id });
    await expect(generateLoanDocuments(t.db, acc2.actor, b.loanId)).rejects.toThrow(/agreement/);
    expect(await t.db.select().from(documents).where(eq(documents.loanId, b.loanId))).toHaveLength(0);
  });
});
