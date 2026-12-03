// Track D — gold purchase against the real database (PDF §7.5; spec §2.6): start (fresh appraisal / the customer's own
// loan lot), consent photo by one person confirmed by another (service + DB), MD approval, two-person payout, completion
// in the payout check's transaction (lot to stock, ledger, loan settled and closed). Races, replays and rollbacks.
//
// Stand-ins until integration (H wires the real bodies): C's closeLoanInTx and A's postInterestRecognition are stubs on
// this branch, so this file replaces them with minimal doubles that do what their contracts say (a CLOSURE event + the
// loan CLOSED; DR receivable / CR income for the difference). Everything else is real.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  actionItems, and, appraisalGoldRates, appraisals, auditLog, custodyEvents, customerEvents, customers, documentJobs, documents, eq, goldLotChanges, goldLotFreezes,
  goldLots, goldPurchases, goldRates, jewels, ledgerAccounts, ledgerEntries, ledgerTransactions, loanEvents, loans, payouts, requests, settings, sql, staff,
  isCheckViolation, isUniqueViolation, type Tx,
} from '@mmgc/db';
import { createTestDb, insertTestScheme, TEST_SCHEME_CONFIG_V2_MMGC, type TestDb } from '@mmgc/db/testing';
import { accountCode, isBalanced, todayIST } from '@mmgc/domain';
import { ConflictError, ForbiddenError, NotFoundError, TwoPersonViolation, ValidationError, ensureBucket, filesBucket, getObjectBytes, s3FromEnv, updateSetting } from '@mmgc/platform';
import { STAGE3B_TEST_SETTINGS, makeStaff, saveStage3bTestSettings, seedBranch, type TestStaff } from '@mmgc/platform/testing';
import { addTemplateVersion } from '@mmgc/pdf';
import { decideStep } from '@mmgc/workflow';
import {
  cancelPurchase, checkPayout, confirmConsent, findPurchaseCustomer, getPurchaseDetail, listPurchaseRows, listPurchases, listStock, loanSettlementOn, payoutProofPrefix,
  preparePayout, purchaseIdOfRequest, purchaseSources, quotePurchase, recordConsent, startPurchase, submitPurchase, uploadConsentPhoto,
} from './index';
import { completePurchase, generatePurchaseDocument, purchaseDocumentJobId } from './purchase';
import { RATE_DATE, goldLoanAtPayout, setupPayoutWorld, type PayoutWorld } from './test-support/payout-world';
import type { CloseLoanInput } from './types-3b';

const control = vi.hoisted(() => ({ closeCalls: [] as unknown[], today: null as string | null }));
// H (3b integration): C's closeLoanInTx and A's postInterestRecognition are the REAL functions; the wrapper records inputs.
vi.mock('./closing', async (importOriginal) => {
  const real = await importOriginal<typeof import('./closing')>();
  return {
    ...real,
    closeLoanInTx: async (tx: Tx, actor: Parameters<typeof real.closeLoanInTx>[1], input: CloseLoanInput) => {
      control.closeCalls.push(input);
      return real.closeLoanInTx(tx, actor, input);
    },
  };
});
vi.mock('@mmgc/domain', async (importOriginal) => {
  const real = await importOriginal<typeof import('@mmgc/domain')>();
  return { ...real, todayIST: () => control.today ?? real.todayIST() };
});

const CONSENT_BODY = '## Consent to sell gold\n\nI, {{customerName}}, sell these jewels:\n\n{{jewelTable}}\n\n{{totalNetWeight}} at {{goldRate}}.\n\n{{deductionTable}}\n\nNet {{netPayable}}.';
const SLIP_BODY = '## Purchase slip\n\n{{customerName}} {{purchaseRef}} {{netPayable}} paid by {{payoutMode}}.';
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0, 0x90, 0x77, 0x53, 0xde, 0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);

let t: TestDb;
let w: PayoutWorld;
let ops2: TestStaff;

/**
 * A COMPLETED appraisal of `customerId` valued at the world's approved rate of RATE_DATE (916 at ₹7,000 a gram):
 * Chain 10 g + Ring 4 g net (₹98,000), or `small` — one Ring of 2 g net (₹14,000, so its payout is cash-sized: below the
 * ₹20,000 cash block of cash.limits).
 */
async function freshAppraisal(opts: { small?: boolean } = {}): Promise<string> {
  const customerId = w.customerId;
  const [a] = await t.db.insert(appraisals).values({ customerId, branchId: w.branchId, appraiserStaffId: w.appraiser.id, requestedBy: w.ops.id }).returning();
  await t.db.insert(jewels).values(opts.small
    ? [{ appraisalId: a!.id, lineNo: 1, description: 'Ring', category: 'RING', grossMg: 2_000, stoneMg: 0, netMg: 2_000, testedPurityPpt: 916, purityPpt: 916, testMethod: 'XRF', createdBy: w.appraiser.id, photoKeys: [`vault/appraisals/${a!.id}/jewels/x/1.jpg`] }]
    : [
      { appraisalId: a!.id, lineNo: 1, description: 'Chain', category: 'CHAIN', grossMg: 10_500, stoneMg: 500, netMg: 10_000, testedPurityPpt: 916, purityPpt: 916, testMethod: 'TOUCHSTONE', createdBy: w.appraiser.id, photoKeys: [`vault/appraisals/${a!.id}/jewels/x/1.jpg`] },
      { appraisalId: a!.id, lineNo: 2, description: 'Ring', category: 'RING', grossMg: 4_000, stoneMg: 0, netMg: 4_000, testedPurityPpt: 916, purityPpt: 916, testMethod: 'XRF', createdBy: w.appraiser.id },
    ]);
  await t.db.insert(appraisalGoldRates).values({ appraisalId: a!.id, purity: 916, goldRateId: w.rateId });
  await t.db.update(appraisals).set({ status: 'COMPLETED', completedAt: new Date(), rateDate: RATE_DATE, valuation: {}, eligibility: {}, totalNetMg: opts.small ? 2_000 : 14_000, metalValuePaise: opts.small ? 1_400_000n : 9_800_000n })
    .where(eq(appraisals.id, a!.id));
  return a!.id;
}

/** The customer's signed-form photo as a PURCHASE_CONSENT document uploaded by `by`. */
/** P-M3: the consent-to-confirm items of a purchase (one per person told). */
const consentItems = (purchaseId: string) => t.db.select().from(actionItems)
  .where(sql`starts_with(${actionItems.dedupeKey}, ${`purchase.consentToConfirm:${purchaseId}`})`);

async function consentDoc(by: TestStaff, customerId = w.customerId): Promise<string> {
  const [d] = await t.db.insert(documents).values({
    customerId, type: 'PURCHASE_CONSENT', category: 'GOLD', s3Key: `vault/customers/${customerId}/purchase-consents/x/${crypto.randomUUID()}.jpg`, sha256: 'a'.repeat(64),
    mime: 'image/jpeg', sizeBytes: 10, uploadedBy: by.id,
  }).returning({ id: documents.id });
  return d!.id;
}

const row = async (id: string) => (await t.db.select().from(goldPurchases).where(eq(goldPurchases.id, id)))[0]!;
const req = async (id: string) => (await t.db.select().from(requests).where(eq(requests.id, id)))[0]!;

/** Start → consent (ops) → confirmed (ops2) → submitted → MD approves: the request waits at PAYOUT_PREPARE. */
async function toPayout(start: Parameters<typeof startPurchase>[2]): Promise<{ purchaseId: string; requestId: string }> {
  const { purchaseId } = await startPurchase(t.db, w.ops.actor, start);
  await recordConsent(t.db, w.ops.actor, { purchaseId, documentId: await consentDoc(w.ops), expectedVersion: 1 });
  await confirmConsent(t.db, ops2.actor, { purchaseId, expectedVersion: 2 });
  const { requestId } = await submitPurchase(t.db, w.ops.actor, { purchaseId, expectedVersion: 3 });
  await decideStep(t.db, w.md.actor, { requestId, expectedVersion: (await req(requestId)).version, decision: 'APPROVE' });
  return { purchaseId, requestId };
}
async function payOut(requestId: string) {
  const { payoutId } = await preparePayout(t.db, w.acc1.actor, {
    requestId, expectedVersion: (await req(requestId)).version, purpose: 'GOLD_PURCHASE', mode: 'CASH', sourceAccountId: w.cashAccountId,
  });
  const [p] = await t.db.select().from(payouts).where(eq(payouts.id, payoutId));
  return checkPayout(t.db, w.acc2.actor, { payoutId, expectedVersion: p!.version });
}

/** A real booked gold loan (3a booking through its payout) under the provisional standard scheme (TEST values). */
async function bookedLoan(amountPaise = 7_600_000n): Promise<{ loanId: string; lotId: string }> {
  const scheme = await insertTestScheme(t.db, w.concernId, TEST_SCHEME_CONFIG_V2_MMGC);
  const r = await goldLoanAtPayout(t.db, { ...w, scheme }, { amountPaise });
  // Above the cash block: paid by bank, with the preparer's proof (3a rules).
  const [proof] = await t.db.insert(documents).values({
    customerId: w.customerId, type: 'PAYMENT_PROOF', category: 'PAYMENT', s3Key: `${payoutProofPrefix(w.customerId, r.requestId)}${crypto.randomUUID()}.png`,
    sha256: crypto.randomUUID().replace(/-/g, '').padEnd(64, '0'), mime: 'image/png', sizeBytes: 10, uploadedBy: w.acc1.id,
  }).returning({ id: documents.id });
  const { payoutId } = await preparePayout(t.db, w.acc1.actor, {
    requestId: r.requestId, expectedVersion: r.version, purpose: 'LOAN_DISBURSAL', mode: 'BANK', reference: `UTR${Date.now()}${Math.floor(Math.random() * 1e6)}`,
    proofDocumentId: proof!.id, sourceAccountId: w.bankAccountId, beneficiaryKycSecretId: w.bankSecretId,
  });
  const [p] = await t.db.select().from(payouts).where(eq(payouts.id, payoutId));
  const done = await checkPayout(t.db, w.acc2.actor, { payoutId, expectedVersion: p!.version });
  if (done.kind !== 'GOLD_LOAN_BOOKED') throw new Error('not booked');
  return { loanId: done.loanId, lotId: done.goldLotId };
}

beforeAll(async () => {
  t = await createTestDb();
  w = await setupPayoutWorld(t.db);
  ops2 = await makeStaff(t.db, { roles: ['OPERATIONS'], name: 'Ops Two' });
});
afterAll(async () => { await t?.drop(); });

describe('refusals before anything is set up (no MMGC rule assumed)', () => {
  it('no FINAL consent form → refused; each required purchase setting → refused with its own message, never defaulted', async () => {
    const appraisalId = await freshAppraisal();
    const start = { source: 'FRESH_APPRAISAL', customerId: w.customerId, appraisalId };
    await expect(startPurchase(t.db, w.ops.actor, start)).rejects.toThrow(/publish a final gold-purchase consent form/);
    await addTemplateVersion(t.db, w.md.actor, { kind: 'PURCHASE_CONSENT', language: 'en', body: CONSENT_BODY, isDraft: true, expectedVersion: 0 });
    await expect(startPurchase(t.db, w.ops.actor, start)).rejects.toThrow(/publish a final gold-purchase consent form/); // a draft never counts (Q4)
    await addTemplateVersion(t.db, w.md.actor, { kind: 'PURCHASE_CONSENT', language: 'en', body: CONSENT_BODY, isDraft: false, expectedVersion: 1 });
    await addTemplateVersion(t.db, w.md.actor, { kind: 'PURCHASE_SLIP', language: 'en', body: SLIP_BODY, isDraft: false, expectedVersion: 0 });
    // Each rule refused with its own message while unset (saved one by one; the settings table is append-only).
    const skip = { 'purchase.deductions': null, 'purchase.shortfall': null, 'purchase.deductionAccounting': null, 'purchase.rateBasis': null } as const;
    await saveStage3bTestSettings(t.db, w.md.id, skip);
    await expect(startPurchase(t.db, w.ops.actor, start)).rejects.toThrow('An MD must set each gold-purchase deduction (a percentage or a fixed amount) in Settings.');
    await saveStage3bTestSettings(t.db, w.md.id, { ...skip, 'purchase.deductions': STAGE3B_TEST_SETTINGS['purchase.deductions'] });
    await expect(startPurchase(t.db, w.ops.actor, start)).rejects.toThrow('An MD must choose what happens when a loan is more than the gold is worth, in Settings.');
    await saveStage3bTestSettings(t.db, w.md.id, { 'purchase.deductionAccounting': null, 'purchase.rateBasis': null });
    await expect(startPurchase(t.db, w.ops.actor, start)).rejects.toThrow('An MD must choose how purchase deductions are booked, in Settings (ask the CA).');
    await saveStage3bTestSettings(t.db, w.md.id, { 'purchase.rateBasis': null });
    await expect(startPurchase(t.db, w.ops.actor, start)).rejects.toThrow('An MD must choose the rate gold is bought at, in Settings.');
    await saveStage3bTestSettings(t.db, w.md.id, { 'purchase.rateBasis': 'SEPARATE_BUYING_RATE' });
    await expect(startPurchase(t.db, w.ops.actor, start)).rejects.toThrow(/no buying rate in the system yet/);
    await saveStage3bTestSettings(t.db, w.md.id);
    expect((await t.db.select().from(goldPurchases)).length).toBe(0);
  });
});

describe('fresh gold: start → consent → approval → payout → stock', () => {
  it('the figures: 14 g at ₹7,000 = ₹98,000 − ₹3,530 deductions = ₹94,470 net; the consent form is queued', async () => {
    const appraisalId = await freshAppraisal();
    const quote = await quotePurchase(t.db, w.ops.actor, { source: 'FRESH_APPRAISAL', customerId: w.customerId, appraisalId });
    expect([quote.goldValuePaise, quote.deductionsPaise, quote.loanSettlementPaise, quote.netPayablePaise, quote.rateDate]).toEqual([9_800_000n, 353_000n, 0n, 9_447_000n, RATE_DATE]);
    const { purchaseId, ref } = await startPurchase(t.db, w.ops.actor, { source: 'FRESH_APPRAISAL', customerId: w.customerId, appraisalId });
    expect(ref).toMatch(/^PUR\d{6}$/);
    const p = await row(purchaseId);
    expect([p.status, p.goldValuePaise, p.deductionsPaise, p.netPayablePaise, p.shortfallPaise]).toEqual(['DRAFT', 9_800_000n, 353_000n, 9_447_000n, 0n]);
    expect((await t.db.select().from(appraisals).where(eq(appraisals.id, appraisalId)))[0]!.status).toBe('USED');
    const jobs = await t.db.select().from(documentJobs).where(eq(documentJobs.sourceId, purchaseId));
    expect(jobs.map((j) => [j.kind, j.sourceType])).toEqual([['PURCHASE_CONSENT', 'gold_purchase']]);
    // One purchase per appraisal.
    await expect(startPurchase(t.db, w.ops.actor, { source: 'FRESH_APPRAISAL', customerId: w.customerId, appraisalId })).rejects.toThrow(/already used/);
    // Cancel (after the consent photo — see the DRAFT gap below) frees the appraisal for a new start.
    await recordConsent(t.db, w.ops.actor, { purchaseId, documentId: await consentDoc(w.ops), expectedVersion: 1 });
    await cancelPurchase(t.db, w.ops.actor, { purchaseId, expectedVersion: 2, reason: 'Customer changed mind' });
    expect((await t.db.select().from(appraisals).where(eq(appraisals.id, appraisalId)))[0]!.status).toBe('COMPLETED');
    expect((await consentItems(purchaseId)).every((i) => i.doneAt !== null)).toBe(true);
    await startPurchase(t.db, w.ops.actor, { source: 'FRESH_APPRAISAL', customerId: w.customerId, appraisalId });
  });

  // N-1 (D report; H migration 0029): a DRAFT (no consent photo yet) may be cancelled; its appraisal is freed.
  it('a DRAFT purchase is cancelled and its appraisal freed', async () => {
    const appraisalId = await freshAppraisal();
    const { purchaseId } = await startPurchase(t.db, w.ops.actor, { source: 'FRESH_APPRAISAL', customerId: w.customerId, appraisalId });
    await cancelPurchase(t.db, w.ops.actor, { purchaseId, expectedVersion: 1, reason: 'Customer changed mind' });
    expect((await row(purchaseId)).status).toBe('CANCELLED');
    const [a] = await t.db.select({ status: appraisals.status }).from(appraisals).where(eq(appraisals.id, appraisalId));
    expect(a!.status).toBe('COMPLETED');
  });

  it('consent: the uploader never confirms their own photo (service and DB); the printed form or someone else’s photo is refused', async () => {
    const { purchaseId } = await startPurchase(t.db, w.ops.actor, { source: 'FRESH_APPRAISAL', customerId: w.customerId, appraisalId: await freshAppraisal() });
    await expect(recordConsent(t.db, w.ops.actor, { purchaseId, documentId: await consentDoc(ops2), expectedVersion: 1 })).rejects.toThrow(/uploaded yourself/);
    const docId = await consentDoc(w.ops);
    await recordConsent(t.db, w.ops.actor, { purchaseId, documentId: docId, expectedVersion: 1 });
    // P-M3: every other holder of purchase.request in the branch is told (ops2 among them); never the uploader.
    const items = await consentItems(purchaseId);
    expect(items.every((i) => i.kind === 'purchase.consentToConfirm' && i.doneAt === null && i.assigneeStaffId !== null)).toBe(true);
    expect(items.map((i) => i.assigneeStaffId)).toContain(ops2.id);
    expect(items.map((i) => i.assigneeStaffId)).not.toContain(w.ops.id);
    await expect(confirmConsent(t.db, w.ops.actor, { purchaseId, expectedVersion: 2 })).rejects.toBeInstanceOf(TwoPersonViolation);
    // The DB refuses it too (CHECK gold_purchases_two_person).
    const e = await t.db.update(goldPurchases).set({ consentConfirmedBy: w.ops.id, consentConfirmedAt: new Date(), status: 'CONSENT_CONFIRMED' })
      .where(eq(goldPurchases.id, purchaseId)).catch((x: unknown) => x);
    expect(isCheckViolation(e)).toBe(true);
    await confirmConsent(t.db, ops2.actor, { purchaseId, expectedVersion: 2 });
    expect((await consentItems(purchaseId)).every((i) => i.doneAt !== null)).toBe(true);
    expect((await row(purchaseId)).status).toBe('CONSENT_CONFIRMED');
  });

  it('the consent form is generated from the stored figures (outbox job; once); the printed form is never the signed consent', async () => {
    await ensureBucket(s3FromEnv(), filesBucket());
    const { purchaseId } = await startPurchase(t.db, w.ops.actor, { source: 'FRESH_APPRAISAL', customerId: w.customerId, appraisalId: await freshAppraisal() });
    const jobId = (await purchaseDocumentJobId(t.db, purchaseId, 'PURCHASE_CONSENT'))!;
    const { documentId } = await generatePurchaseDocument(t.db, jobId, null);
    expect((await generatePurchaseDocument(t.db, jobId, null)).documentId).toBe(documentId);
    const [d] = await t.db.select().from(documents).where(eq(documents.id, documentId));
    expect([d!.type, d!.mime, d!.uploadedBy]).toEqual(['PURCHASE_CONSENT', 'application/pdf', w.ops.id]);
    const text = Buffer.from(await getObjectBytes(s3FromEnv(), filesBucket(), d!.s3Key)).toString('latin1');
    expect(text.startsWith('%PDF-')).toBe(true);
    expect((await t.db.select().from(documentJobs).where(eq(documentJobs.id, jobId)))[0]!.doneAt).not.toBeNull();
    expect((await getPurchaseDetail(t.db, w.ops.actor, purchaseId))?.consentFormDocumentId).toBe(documentId);
    await expect(recordConsent(t.db, w.ops.actor, { purchaseId, documentId, expectedVersion: 1 })).rejects.toThrow(/printed form/);
  });

  it('the signed-form photo upload: sniffed, metadata stripped, filed as PURCHASE_CONSENT under the purchase', async () => {
    const { purchaseId } = await startPurchase(t.db, w.ops.actor, { source: 'FRESH_APPRAISAL', customerId: w.customerId, appraisalId: await freshAppraisal() });
    process.env.S3_BUCKET_FILES ??= 'test-files';
    const puts: { Key: string; Body: Uint8Array }[] = [];
    const s3 = { send: vi.fn(async (cmd: { input: { Key: string; Body: Uint8Array } }) => { puts.push(cmd.input); return {}; }) } as unknown as Parameters<typeof uploadConsentPhoto>[1];
    await expect(uploadConsentPhoto(t.db, s3, w.ops.actor, { purchaseId, file: { bytes: new Uint8Array([1, 2, 3]), mime: 'image/png' } })).rejects.toBeInstanceOf(ValidationError);
    expect(puts).toEqual([]);
    // The same 1×1 PNG with a tEXt chunk (camera / location text) inserted before IEND.
    const secret = 'Comment\0GPS 13.0827N 80.2707E';
    const withText = Uint8Array.from([...PNG.subarray(0, 33), 0, 0, 0, secret.length, ...Buffer.from('tEXt'), ...Buffer.from(secret, 'latin1'), 0, 0, 0, 0, ...PNG.subarray(33)]);
    const { documentId } = await uploadConsentPhoto(t.db, s3, w.ops.actor, { purchaseId, file: { bytes: withText, mime: 'image/png', name: 'form.png' } });
    const [d] = await t.db.select().from(documents).where(eq(documents.id, documentId));
    expect([d!.type, d!.uploadedBy]).toEqual(['PURCHASE_CONSENT', w.ops.id]);
    expect(puts).toHaveLength(1);
    expect(puts[0]!.Key).toBe(d!.s3Key);
    expect(puts[0]!.Key).toBe(`vault/customers/${w.customerId}/purchase-consents/${purchaseId}/${documentId}.png`);
    // Metadata stripped: what is stored is the bare image, not the upload.
    const stored = Buffer.from(puts[0]!.Body);
    expect(stored.equals(Buffer.from(withText))).toBe(false);
    expect(stored.equals(Buffer.from(PNG))).toBe(true);
    expect(stored.includes(Buffer.from('GPS'))).toBe(false);
    expect(d!.sizeBytes).toBe(PNG.byteLength);
    await recordConsent(t.db, w.ops.actor, { purchaseId, documentId, expectedVersion: 1 });
  });

  it('MD approval → payout (preparer ≠ checker) → completed in the check: stock lot, custody intake, ledger balanced, stock = cost', async () => {
    // 2 g at ₹7,000 = ₹14,000 − (₹140 + ₹70 + ₹280 + ₹100 = ₹590) = ₹13,410 paid in cash; stock at ₹13,410 (PRICE_REDUCTION).
    const appraisalId = await freshAppraisal({ small: true });
    const { purchaseId, requestId } = await toPayout({ source: 'FRESH_APPRAISAL', customerId: w.customerId, appraisalId });
    expect((await req(requestId)).currentStep).toBe('PAYOUT_PREPARE');
    const done = await payOut(requestId);
    expect(done.kind).toBe('PURCHASE_COMPLETED');
    if (done.kind !== 'PURCHASE_COMPLETED') return;
    const p = await row(purchaseId);
    expect([p.status, p.lotId, p.payoutId !== null, p.lotChangeId !== null]).toEqual(['COMPLETED', done.lotId, true, true]);
    const [lot] = await t.db.select().from(goldLots).where(eq(goldLots.id, done.lotId));
    expect([lot!.ownerKind, lot!.status, lot!.referenceNetMg, lot!.location, lot!.holderStaffId]).toEqual(['STOCK', 'FOR_SALE', 2_000, 'COUNTER', w.appraiser.id]);
    expect((await t.db.select().from(custodyEvents).where(eq(custodyEvents.lotId, done.lotId))).map((e) => e.kind)).toEqual(['INTAKE']);
    expect((await t.db.select({ lot: jewels.goldLotId }).from(jewels).where(eq(jewels.appraisalId, appraisalId))).every((j) => j.lot === done.lotId)).toBe(true);
    const [change] = await t.db.select().from(goldLotChanges).where(eq(goldLotChanges.id, p.lotChangeId!));
    expect([change!.kind, change!.ownerKindAfter, change!.statusAfter, change!.requestId]).toEqual(['TO_STOCK', 'STOCK', 'FOR_SALE', requestId]);
    // Ledger: one GOLD_PURCHASE for the purchase, balanced; DR stock ₹13,410 (PRICE_REDUCTION) / CR cash ₹13,410.
    const txns = await t.db.select().from(ledgerTransactions).where(and(eq(ledgerTransactions.sourceType, 'gold_purchase'), eq(ledgerTransactions.sourceId, purchaseId)));
    expect(txns.map((x) => x.kind)).toEqual(['GOLD_PURCHASE']);
    const lines = await t.db.select({ code: ledgerAccounts.code, side: ledgerEntries.side, amountPaise: ledgerEntries.amountPaise }).from(ledgerEntries)
      .innerJoin(ledgerAccounts, eq(ledgerAccounts.id, ledgerEntries.accountId)).where(eq(ledgerEntries.transactionId, txns[0]!.id));
    expect(isBalanced(lines)).toBe(true);
    expect(lines.find((l) => l.code.startsWith('STOCK_GOLD:'))).toMatchObject({ side: 'DR', amountPaise: 1_341_000n });
    expect(lines.find((l) => l.code.startsWith('CASH:'))).toMatchObject({ side: 'CR', amountPaise: 1_341_000n });
    const stock = await listStock(t.db, w.acc1.actor, {});
    expect(stock.find((s) => s.lotId === done.lotId)).toMatchObject({ costPaise: 1_341_000n, netMg: 2_000, purchaseRef: p.ref, boughtOn: todayIST() });
    expect((await t.db.select().from(customerEvents).where(and(eq(customerEvents.entityId, purchaseId), eq(customerEvents.kind, 'GOLD_SOLD')))).length).toBe(1);
    expect((await t.db.select().from(documentJobs).where(eq(documentJobs.sourceId, purchaseId))).map((j) => j.kind).sort()).toEqual(['PURCHASE_CONSENT', 'PURCHASE_SLIP']);
    expect((await t.db.select().from(auditLog).where(and(eq(auditLog.action, 'purchase.completed'), eq(auditLog.entityId, purchaseId)))).length).toBe(1);
    const detail = await getPurchaseDetail(t.db, w.ops.actor, purchaseId);
    expect([detail?.status, detail?.jewels.length, detail?.lotNo !== null]).toEqual(['COMPLETED', 1, true]);
    expect((await listPurchases(t.db, w.acc1.actor, { status: 'COMPLETED' })).some((x) => x.id === purchaseId)).toBe(true);
  });

  it('completion replayed (double tap on the check): refused, nothing written twice', async () => {
    const { purchaseId, requestId } = await toPayout({ source: 'FRESH_APPRAISAL', customerId: w.customerId, appraisalId: await freshAppraisal({ small: true }) });
    await payOut(requestId);
    const [pay] = await t.db.select().from(payouts).where(eq(payouts.requestId, requestId));
    await expect(checkPayout(t.db, w.acc2.actor, { payoutId: pay!.id, expectedVersion: pay!.version - 1 })).rejects.toBeInstanceOf(ConflictError);
    const r = await req(requestId);
    await expect(t.db.transaction((tx) => completePurchase(tx, w.acc2.actor, { payout: pay!, request: r, businessDate: todayIST(), referencePhotoKeys: [] })))
      .rejects.toThrow(/already completed/);
    const txns = await t.db.select().from(ledgerTransactions).where(and(eq(ledgerTransactions.sourceType, 'gold_purchase'), eq(ledgerTransactions.sourceId, purchaseId)));
    expect(txns.length).toBe(1);
  });

  it('a failure late in the completion rolls everything back (no lot, no posting, purchase still SUBMITTED)', async () => {
    const { purchaseId, requestId } = await toPayout({ source: 'FRESH_APPRAISAL', customerId: w.customerId, appraisalId: await freshAppraisal({ small: true }) });
    const lotsBefore = (await t.db.select({ n: sql<number>`count(*)::int` }).from(goldLots))[0]!.n;
    // The slip outbox row already exists for this purchase → the unique (kind, source) refuses at the very end.
    await t.db.insert(documentJobs).values({ kind: 'PURCHASE_SLIP', sourceType: 'gold_purchase', sourceId: purchaseId, customerId: w.customerId });
    // P-M25: the late failure is the outbox row's unique violation, not any error.
    await expect(payOut(requestId)).rejects.toSatisfy((e: unknown) => isUniqueViolation(e));
    expect((await row(purchaseId)).status).toBe('SUBMITTED');
    expect((await t.db.select({ n: sql<number>`count(*)::int` }).from(goldLots))[0]!.n).toBe(lotsBefore);
    expect((await t.db.select().from(ledgerTransactions).where(eq(ledgerTransactions.sourceId, purchaseId))).length).toBe(0);
    expect((await t.db.select().from(payouts).where(eq(payouts.requestId, requestId)))[0]!.status).toBe('PREPARED');
    // H: the planted outbox row is the test's own (no purchase is completed; the table is append-only): parked for good.
    await t.db.execute(sql`UPDATE document_jobs SET next_attempt_at = 'infinity' WHERE kind = 'PURCHASE_SLIP' AND source_id = ${purchaseId}`);
  });

});

describe('the customer’s own loan lot: the loan settled and closed, the lot to stock', () => {
  it('settlement = the engine’s closing amount; ADJUSTMENT_IN PURCHASE_SETTLEMENT; closeLoanInTx(PURCHASE); ledger balanced', async () => {
    const { loanId, lotId } = await bookedLoan();
    const s = await loanSettlementOn(t.db, loanId, todayIST());
    expect(s.principalPaise).toBe(7_600_000n);
    const quote = await quotePurchase(t.db, w.ops.actor, { source: 'LOAN_LOT', customerId: w.customerId, loanId });
    expect(quote.loanSettlementPaise).toBe(s.totalPaise);
    expect(quote.netPayablePaise).toBe(quote.goldValuePaise - quote.deductionsPaise - s.totalPaise);
    const { purchaseId, requestId } = await toPayout({ source: 'LOAN_LOT', customerId: w.customerId, loanId });
    expect((await req(requestId)).loanId).toBe(loanId);
    control.closeCalls.length = 0;
    const done = await payOut(requestId);
    if (done.kind !== 'PURCHASE_COMPLETED') throw new Error(done.kind);
    expect(done.loanId).toBe(loanId);
    const evs = await t.db.select().from(loanEvents).where(eq(loanEvents.loanId, loanId)).orderBy(loanEvents.seq);
    const adj = evs.find((e) => e.kind === 'ADJUSTMENT_IN')!;
    expect(adj.payload).toMatchObject({ reason: 'PURCHASE_SETTLEMENT', purchaseId, requestId, creditEntryId: null, correctionInterest: null });
    expect(adj.principalPaise).toBe(s.principalPaise);
    expect(control.closeCalls).toEqual([{ loanId, asOf: todayIST(), reason: 'PURCHASE', closingRules: 'APPLY', adjustmentEventIds: [adj.id], paymentIds: [], requestId }]);
    expect((await t.db.select().from(loans).where(eq(loans.id, loanId)))[0]!.status).toBe('CLOSED');
    const [lot] = await t.db.select().from(goldLots).where(eq(goldLots.id, lotId));
    expect([lot!.ownerKind, lot!.status]).toEqual(['STOCK', 'FOR_SALE']);
    const [change] = await t.db.select().from(goldLotChanges).where(and(eq(goldLotChanges.lotId, lotId), eq(goldLotChanges.kind, 'TO_STOCK')));
    expect([change!.ownerKindBefore, change!.statusBefore, change!.loanFromId]).toEqual(['LOAN', 'UNDER_LOAN', loanId]);
    // Ledger: the posting credits exactly the settlement to the loan's buckets and the net to cash; stock = value − deductions.
    const [txn] = await t.db.select().from(ledgerTransactions).where(and(eq(ledgerTransactions.kind, 'GOLD_PURCHASE'), eq(ledgerTransactions.sourceId, purchaseId)));
    const lines = await t.db.select({ code: ledgerAccounts.code, side: ledgerEntries.side, amountPaise: ledgerEntries.amountPaise }).from(ledgerEntries)
      .innerJoin(ledgerAccounts, eq(ledgerAccounts.id, ledgerEntries.accountId)).where(eq(ledgerEntries.transactionId, txn!.id));
    expect(isBalanced(lines)).toBe(true);
    const p = await row(purchaseId);
    expect(lines.find((l) => l.code.startsWith('STOCK_GOLD:'))!.amountPaise).toBe(p.goldValuePaise - p.deductionsPaise);
    const grc = (await t.db.execute(sql`SELECT code FROM concerns WHERE id = ${w.concernId}`)).rows[0] as { code: string };
    expect(lines.find((l) => l.code === accountCode.loanPrincipal(grc.code, 'GOLD'))).toMatchObject({ side: 'CR', amountPaise: 7_600_000n });
    // After the posting the loan's principal and receivables net to zero for this loan.
    const left = await t.db.execute(sql`SELECT a.kind, sum(CASE WHEN e.side = 'DR' THEN e.amount_paise ELSE -e.amount_paise END)::text AS net
      FROM ledger_entries e JOIN ledger_accounts a ON a.id = e.account_id WHERE e.loan_id = ${loanId} AND a.kind IN ('LOAN_PRINCIPAL', 'INTEREST_RECEIVABLE', 'PENAL_RECEIVABLE') GROUP BY a.kind`);
    expect((left.rows as { net: string }[]).every((r) => r.net === '0')).toBe(true);
  });

  it('a frozen lot is never bought (hard block)', async () => {
    const { loanId, lotId } = await bookedLoan();
    await t.db.transaction(async (tx) => {
      await tx.insert(goldLotFreezes).values({ lotId, cause: 'STAFF_FLAG', raisedBy: w.oh.id, note: 'Looks different' });
      await tx.update(goldLots).set({ frozen: true, frozenReason: 'Looks different', frozenAt: new Date(), frozenBy: w.oh.id }).where(eq(goldLots.id, lotId));
    });
    await expect(startPurchase(t.db, w.ops.actor, { source: 'LOAN_LOT', customerId: w.customerId, loanId })).rejects.toThrow(/frozen/);
  });

  it('two starts on the same loan at once: one purchase, the other refused', async () => {
    const { loanId } = await bookedLoan();
    const start = () => startPurchase(t.db, w.ops.actor, { source: 'LOAN_LOT', customerId: w.customerId, loanId });
    const res = await Promise.allSettled([start(), start()]);
    expect(res.filter((r) => r.status === 'fulfilled').length).toBe(1);
    expect((await t.db.select().from(goldPurchases).where(eq(goldPurchases.sourceLoanId, loanId))).length).toBe(1);
  });

  it('purchase vs closing on the same loan: the loan closed first → the purchase’s completion is refused and rolled back', async () => {
    const { loanId } = await bookedLoan();
    const { purchaseId, requestId } = await toPayout({ source: 'LOAN_LOT', customerId: w.customerId, loanId });
    const { payoutId } = await preparePayout(t.db, w.acc1.actor, { requestId, expectedVersion: (await req(requestId)).version, purpose: 'GOLD_PURCHASE', mode: 'CASH', sourceAccountId: w.cashAccountId });
    // The counter closes the loan meanwhile (C's real closing: today's quote paid by UPI, then the CLOSURE).
    const { closeLoan, quoteClosing } = await import('./index');
    const cq = await quoteClosing(t.db, w.ops.actor, { loanId });
    await closeLoan(t.db, w.ops.actor, { loanId, expectedTotalPaise: cq.totalPaise.toString(), mode: 'UPI', reference: `UTR${Date.now()}` });
    const [p] = await t.db.select().from(payouts).where(eq(payouts.id, payoutId));
    await expect(checkPayout(t.db, w.acc2.actor, { payoutId, expectedVersion: p!.version })).rejects.toThrow(/already closed/);
    expect((await row(purchaseId)).status).toBe('SUBMITTED');
    expect((await t.db.select().from(loanEvents).where(and(eq(loanEvents.loanId, loanId), eq(loanEvents.kind, 'ADJUSTMENT_IN')))).length).toBe(0);
  });

  it('final review C-2: jewels taken out of the lot after approval (guards bypassed) → prepare and check refused, nothing posted, the lot unchanged', async () => {
    const { PURCHASE_GOLD_MESSAGES } = await import('./purchase');
    const { loanId, lotId } = await bookedLoan();
    const { purchaseId, requestId } = await toPayout({ source: 'LOAN_LOT', customerId: w.customerId, loanId });
    const { payoutId } = await preparePayout(t.db, w.acc1.actor, { requestId, expectedVersion: (await req(requestId)).version, purpose: 'GOLD_PURCHASE', mode: 'CASH', sourceAccountId: w.cashAccountId });
    // One jewel leaves the lot as if a part release had completed meanwhile (its own guards bypassed for this test).
    const [first] = await t.db.select({ id: jewels.id }).from(jewels).where(eq(jewels.goldLotId, lotId)).orderBy(jewels.lineNo).limit(1);
    await t.db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL session_replication_role = replica`);
      await tx.update(jewels).set({ releasedAt: new Date(), releasedByRequestId: requestId }).where(eq(jewels.id, first!.id));
    });
    const [p] = await t.db.select().from(payouts).where(eq(payouts.id, payoutId));
    await expect(checkPayout(t.db, w.acc2.actor, { payoutId, expectedVersion: p!.version })).rejects.toThrow(PURCHASE_GOLD_MESSAGES.jewelsChanged);
    expect((await row(purchaseId)).status).toBe('SUBMITTED');
    expect((await t.db.select().from(loanEvents).where(and(eq(loanEvents.loanId, loanId), eq(loanEvents.kind, 'ADJUSTMENT_IN')))).length).toBe(0);
    expect((await t.db.select().from(ledgerTransactions).where(and(eq(ledgerTransactions.kind, 'GOLD_PURCHASE'), eq(ledgerTransactions.sourceId, purchaseId)))).length).toBe(0);
    const [lot] = await t.db.select().from(goldLots).where(eq(goldLots.id, lotId));
    expect([lot!.ownerKind, lot!.status]).toEqual(['LOAN', 'UNDER_LOAN']);
    // Released before the payout is prepared: the prepare is refused (no money leaves on a stale valuation).
    const b = await bookedLoan();
    const sub = await toPayout({ source: 'LOAN_LOT', customerId: w.customerId, loanId: b.loanId });
    const [j] = await t.db.select({ id: jewels.id }).from(jewels).where(eq(jewels.goldLotId, b.lotId)).orderBy(jewels.lineNo).limit(1);
    await t.db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL session_replication_role = replica`);
      await tx.update(jewels).set({ releasedAt: new Date(), releasedByRequestId: sub.requestId }).where(eq(jewels.id, j!.id));
    });
    await expect(preparePayout(t.db, w.acc1.actor, { requestId: sub.requestId, expectedVersion: (await req(sub.requestId)).version, purpose: 'GOLD_PURCHASE', mode: 'CASH', sourceAccountId: w.cashAccountId }))
      .rejects.toThrow(PURCHASE_GOLD_MESSAGES.jewelsChanged);
  });

  it('D-8: the loan’s closing amount grew between approval and payout → the payout is refused (no rule says who bears it)', async () => {
    const { loanId } = await bookedLoan();
    const { requestId } = await toPayout({ source: 'LOAN_LOT', customerId: w.customerId, loanId });
    control.today = (await import('@mmgc/domain')).addDays(todayIST(), 40);
    try {
      await expect(preparePayout(t.db, w.acc1.actor, { requestId, expectedVersion: (await req(requestId)).version, purpose: 'GOLD_PURCHASE', mode: 'CASH', sourceAccountId: w.cashAccountId }))
        .rejects.toThrow(/not the .* the customer signed for/);
    } finally {
      control.today = null;
    }
  });

  it('a stored setting change after the start does not move a started purchase’s figures (snapshot)', async () => {
    const { purchaseId } = await startPurchase(t.db, w.ops.actor, { source: 'FRESH_APPRAISAL', customerId: w.customerId, appraisalId: await freshAppraisal() });
    const before = await row(purchaseId);
    const [cur] = await t.db.select().from(settings).where(eq(settings.key, 'purchase.deductions')).orderBy(sql`version desc`).limit(1);
    await updateSetting(t.db, w.md.actor, 'purchase.deductions', {
      STONE_WEIGHT: { kind: 'FIXED', paise: '0' }, PURITY_ADJUSTMENT: { kind: 'FIXED', paise: '0' }, MELTING_LOSS: { kind: 'FIXED', paise: '0' }, TESTING_CHARGE: { kind: 'FIXED', paise: '0' },
    }, 'test', cur!.version);
    try {
      expect((await row(purchaseId)).deductionsPaise).toBe(before.deductionsPaise);
      const q = await quotePurchase(t.db, w.ops.actor, { purchaseId });
      expect(q.deductionsPaise).toBe(0n); // today's quote shows the change; the submit would refuse it
    } finally {
      await saveStage3bTestSettings(t.db, w.md.id);
    }
  });
});

// The screens' lookups: the customer by CID (POST body) or id, the list rows with names, the request → purchase link.
describe('screen lookups', () => {
  it('finds the seller by CID (typed loosely) or id; a bad CID or another customer number is refused in plain words', async () => {
    const cid = `CID${700_000 + Math.floor(Math.random() * 99_999)}`;
    const [c] = await t.db.insert(customers).values({ cid, branchId: w.branchId, fullName: 'Lakshmi R', nameNormalised: 'lakshmi r' }).returning();
    const typed = ` ${cid.slice(3).replace(/^/, 'cid ')} `; // "cid 7xxxxx" with spaces and lower case
    expect(await findPurchaseCustomer(t.db, w.ops.actor, typed)).toMatchObject({ id: c!.id, cid, fullName: 'Lakshmi R' });
    expect((await findPurchaseCustomer(t.db, w.ops.actor, c!.id)).cid).toBe(cid);
    await expect(findPurchaseCustomer(t.db, w.ops.actor, 'not a cid')).rejects.toBeInstanceOf(ValidationError);
    await expect(findPurchaseCustomer(t.db, w.ops.actor, 'CID999999999')).rejects.toBeInstanceOf(NotFoundError);
    await expect(findPurchaseCustomer(t.db, w.acc1.actor, cid)).rejects.toBeInstanceOf(ForbiddenError); // Accounts cannot start a purchase (P-I11)
    // A new customer has nothing to sell yet.
    expect(await purchaseSources(t.db, w.ops.actor, c!.id)).toEqual({ appraisals: [], loans: [] });
  });

  it('list rows carry the seller’s CID and name; a GOLD_PURCHASE request leads back to its purchase (never a bad id)', async () => {
    const { purchaseId, requestId } = await toPayout({ source: 'FRESH_APPRAISAL', customerId: w.customerId, appraisalId: await freshAppraisal() });
    const [cust] = await t.db.select().from(customers).where(eq(customers.id, w.customerId));
    const mine = (await listPurchaseRows(t.db, w.ops.actor, {})).find((r) => r.id === purchaseId);
    expect(mine).toMatchObject({ customerCid: cust!.cid, customerName: 'Kumar S', status: 'SUBMITTED' });
    expect(await purchaseIdOfRequest(t.db, w.ops.actor, requestId)).toBe(purchaseId);
    expect(await purchaseIdOfRequest(t.db, w.ops.actor, 'nope')).toBeNull();
    expect(await purchaseIdOfRequest(t.db, w.ops.actor, crypto.randomUUID())).toBeNull();
  });
});

// Last: it approves a new rate for today, which every later quote would use.
describe('final review P-I11: purchase scope (a real B2 Operations staff row; Accounts has no purchase.request)', () => {
  it('every mutation is refused with a typed error and changes nothing; the other branch lists none of these purchases', async () => {
    const { purchaseId } = await startPurchase(t.db, w.ops.actor, { source: 'FRESH_APPRAISAL', customerId: w.customerId, appraisalId: await freshAppraisal() });
    const b2 = await seedBranch(t.db, 'B2');
    const s = await makeStaff(t.db, { roles: ['OPERATIONS'], name: 'Ops B2 purchase' });
    await t.db.update(staff).set({ branchId: b2.id }).where(eq(staff.id, s.id));
    const other = { ...s.actor, branchId: b2.id };
    const typed = (e: unknown) => e instanceof ForbiddenError || e instanceof NotFoundError;
    const docId = await consentDoc(w.ops);
    for (const actor of [other, w.acc1.actor]) {
      await expect(recordConsent(t.db, actor, { purchaseId, documentId: docId, expectedVersion: 1 })).rejects.toSatisfy(typed);
      await expect(confirmConsent(t.db, actor, { purchaseId, expectedVersion: 1 })).rejects.toSatisfy(typed);
      await expect(submitPurchase(t.db, actor, { purchaseId, expectedVersion: 1 })).rejects.toSatisfy(typed);
      await expect(cancelPurchase(t.db, actor, { purchaseId, expectedVersion: 1, reason: 'Not mine' })).rejects.toSatisfy(typed);
      await expect(startPurchase(t.db, actor, { source: 'FRESH_APPRAISAL', customerId: w.customerId, appraisalId: await freshAppraisal() })).rejects.toSatisfy(typed);
    }
    const p = await row(purchaseId);
    expect([p.status, p.version]).toEqual(['DRAFT', 1]);
    expect((await listPurchases(t.db, other, {})).some((x) => x.id === purchaseId)).toBe(false);
  });
});

describe('consent figures are frozen', () => {
  it('the figures must not move between the consent and the submit (a new rate approved today → refused)', async () => {
    const { purchaseId } = await startPurchase(t.db, w.ops.actor, { source: 'FRESH_APPRAISAL', customerId: w.customerId, appraisalId: await freshAppraisal() });
    await recordConsent(t.db, w.ops.actor, { purchaseId, documentId: await consentDoc(w.ops), expectedVersion: 1 });
    await confirmConsent(t.db, ops2.actor, { purchaseId, expectedVersion: 2 });
    const [rate] = await t.db.insert(goldRates).values({ rateDate: todayIST(), purity: 916, ratePaisePerGram: 710_000n, status: 'APPROVED', proposedBy: w.acc1.id, decidedBy: w.md.id, decidedAt: new Date() }).returning();
    expect(rate!.ratePaisePerGram).toBe(710_000n);
    await expect(submitPurchase(t.db, w.ops.actor, { purchaseId, expectedVersion: 3 })).rejects.toThrow(/not the ones the customer signed/);
    expect((await row(purchaseId)).status).toBe('CONSENT_CONFIRMED');
  });
});

describe('final review m-D2: a purchase leaves the closed loan’s books at exactly 0', () => {
  it('a ₹1 principal the engine does not know (books ≠ figures) → the completion is refused, nothing written', async () => {
    const { postDisbursal, post: postIt } = await import('@mmgc/ledger');
    const { loanId } = await bookedLoan();
    const s = await loanSettlementOn(t.db, loanId, todayIST());
    const [cash] = await t.db.select({ code: ledgerAccounts.code }).from(ledgerAccounts).where(eq(ledgerAccounts.id, w.cashAccountId));
    await postIt(t.db, w.md.actor, postDisbursal({
      loanId, subHead: s.subHead, concernId: s.concernId, concernCode: s.concernCode, loanType: 'GOLD', branchId: w.branchId, businessDate: todayIST(),
      amountPaise: 100n, sourceAccountCode: cash!.code, payoutId: crypto.randomUUID(),
    }));
    const { purchaseId, requestId } = await toPayout({ source: 'LOAN_LOT', customerId: w.customerId, loanId });
    await expect(payOut(requestId)).rejects.toThrow(/do not match its figures/);
    expect((await row(purchaseId)).status).toBe('SUBMITTED');
    expect((await t.db.select().from(loans).where(eq(loans.id, loanId)))[0]!.status).toBe('OPEN');
  });
});

describe('final review m-D3: the purchase slip is dated the payout day', () => {
  it('started today, paid out tomorrow → the slip says tomorrow (the GOLD_PURCHASE posting’s date)', async () => {
    const { requestId, purchaseId } = await toPayout({ source: 'FRESH_APPRAISAL', customerId: w.customerId, appraisalId: await freshAppraisal({ small: true }) });
    const tomorrow = (await import('@mmgc/domain')).addDays(todayIST(), 1);
    control.today = tomorrow;
    try {
      await payOut(requestId);
    } finally {
      control.today = null;
    }
    const { purchaseDocumentData } = await import('./purchase');
    expect((await purchaseDocumentData(t.db, purchaseId, 'PURCHASE_SLIP')).data.purchaseDate).toBe(tomorrow);
  });
});

describe('final review m-D1: the deduction booking is the one at submit', () => {
  it('purchase.deductionAccounting switched to FEE_INCOME after submit: a fresh purchase still pays out, booked as at submit', async () => {
    const { requestId, purchaseId } = await toPayout({ source: 'FRESH_APPRAISAL', customerId: w.customerId, appraisalId: await freshAppraisal({ small: true }) });
    expect((await req(requestId)).data).toMatchObject({ purchaseId, deductionAccounting: 'PRICE_REDUCTION' });
    const [cur] = await t.db.select().from(settings).where(eq(settings.key, 'purchase.deductionAccounting')).orderBy(sql`version desc`).limit(1);
    await updateSetting(t.db, w.md.actor, 'purchase.deductionAccounting', 'FEE_INCOME', 'test', cur!.version);
    try {
      const done = await payOut(requestId);
      expect(done.kind).toBe('PURCHASE_COMPLETED');
    } finally {
      await saveStage3bTestSettings(t.db, w.md.id);
    }
  });
});

describe('final review m-D4: closing a GOLD_PURCHASE request cancels the purchase', () => {
  it('an OH closes the approved request before payout → purchase CANCELLED, the appraisal free again', async () => {
    const { closePurchaseRequest } = await import('./purchase');
    const appraisalId = await freshAppraisal({ small: true });
    const { requestId, purchaseId } = await toPayout({ source: 'FRESH_APPRAISAL', customerId: w.customerId, appraisalId });
    await closePurchaseRequest(t.db, w.oh.actor, { requestId, expectedVersion: (await req(requestId)).version, reason: 'Customer walked away' });
    expect((await req(requestId)).status).toBe('CANCELLED');
    expect((await row(purchaseId)).status).toBe('CANCELLED');
    expect((await t.db.select().from(appraisals).where(eq(appraisals.id, appraisalId)))[0]!.status).toBe('COMPLETED');
  });
});

describe('final review I-4: no payout at a stale or superseded gold rate (as booking)', () => {
  it('older than appraisal.maxRateAgeDays on the payout day → prepare refused', async () => {
    const { requestId } = await toPayout({ source: 'FRESH_APPRAISAL', customerId: w.customerId, appraisalId: await freshAppraisal({ small: true }) });
    control.today = (await import('@mmgc/domain')).addDays(todayIST(), 5);
    try {
      await expect(preparePayout(t.db, w.acc1.actor, { requestId, expectedVersion: (await req(requestId)).version, purpose: 'GOLD_PURCHASE', mode: 'CASH', sourceAccountId: w.cashAccountId }))
        .rejects.toThrow(/more than 3 day\(s\) before/);
    } finally {
      control.today = null;
    }
  });

  it('an MD re-decides the rate of that date → prepare and check refused, nothing posted', async () => {
    const a = await toPayout({ source: 'FRESH_APPRAISAL', customerId: w.customerId, appraisalId: await freshAppraisal({ small: true }) });
    const b = await toPayout({ source: 'FRESH_APPRAISAL', customerId: w.customerId, appraisalId: await freshAppraisal({ small: true }) });
    const { payoutId } = await preparePayout(t.db, w.acc1.actor, { requestId: a.requestId, expectedVersion: (await req(a.requestId)).version, purpose: 'GOLD_PURCHASE', mode: 'CASH', sourceAccountId: w.cashAccountId });
    const rateDate = (await row(a.purchaseId)).rateDate;
    expect((await row(b.purchaseId)).rateDate).toBe(rateDate);
    await t.db.insert(goldRates).values({
      rateDate, purity: 916, ratePaisePerGram: 700_000n, status: 'APPROVED', proposedBy: w.acc1.id, decidedBy: w.md.id, decidedAt: new Date(Date.now() + 1000),
    });
    const [p] = await t.db.select().from(payouts).where(eq(payouts.id, payoutId));
    await expect(checkPayout(t.db, w.acc2.actor, { payoutId, expectedVersion: p!.version })).rejects.toThrow(/no longer the approved rate/);
    expect((await row(a.purchaseId)).status).toBe('SUBMITTED');
    expect((await t.db.select().from(ledgerTransactions).where(and(eq(ledgerTransactions.kind, 'GOLD_PURCHASE'), eq(ledgerTransactions.sourceId, a.purchaseId)))).length).toBe(0);
    await expect(preparePayout(t.db, w.acc1.actor, { requestId: b.requestId, expectedVersion: (await req(b.requestId)).version, purpose: 'GOLD_PURCHASE', mode: 'CASH', sourceAccountId: w.cashAccountId }))
      .rejects.toThrow(/no longer the approved rate/);
  });
});

describe('H: the document outbox', () => {
  it('every document job this file queued is generated by the runner (no kind without a generator, none failing)', async () => {
    const { runDocumentJobs: run } = await import('./index');
    const { documentJobs: dj, isNull: none, and: both, sql: q } = await import('@mmgc/db');
    for (let i = 0; i < 10; i++) if ((await run(t.db, new Date(Date.now() + 60_000))).done === 0) break;
    const pending = await t.db.select({ kind: dj.kind, attempts: dj.attempts }).from(dj).where(both(none(dj.doneAt), q`${dj.nextAttemptAt} < 'infinity'`));
    expect(pending).toEqual([]);
  });
});
