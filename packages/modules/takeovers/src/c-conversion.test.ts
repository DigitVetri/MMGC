// Stage 5 · C — smoke test of the main path (lean mode): a paid takeover → lender confirmed → the OH sends the runner →
// the runner collects within tolerance (lot TAKEOVER, takeover COLLECTED) → re-appraisal → Operations prepare the loan
// conversion → Accounts confirm (not the preparer) → loan booked from the takeover, lot → LOAN, receivable cleared,
// money at risk CLOSED, takeover CLOSED; every gram traceable.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { takeoverPapersWithUs } from './test-support/checklist';
import { appraisals, customers, documents, eq, goldLotChanges, goldLots, goldPurchases, goldRates, jewels, loans, moneyAtRisk, payouts, requests, takeoverConversions, takeovers, sql } from '@mmgc/db';
import { insertTestScheme } from '@mmgc/db/testing';
import { custodyConsistencyViolations, receiveHandover, startHandover, syncFieldActions } from '@mmgc/custody';
import { addDays, custodyPhotoS3Key } from '@mmgc/domain';
import { publishFinalAgreementForTests } from '../../lending/src/test-support/final-agreement';
import { createTestDb, moveTestGoldLot, type TestDb } from '@mmgc/db/testing';
import { ensureCounterLocation } from '@mmgc/custody/kernel';
import { TAKEOVER_OPERATIONS_DV, todayIST } from '@mmgc/domain';
import { addBankAccount, ensureBranchCashAccount } from '@mmgc/ledger';
import { checkPayout, confirmConsent, preparePayout, recordConsent, submitPurchase } from '@mmgc/lending';
import { addTemplateVersion } from '../../pdf/src/index';
import { ValidationError, newDeviceId, updateSetting } from '@mmgc/platform';
import { makeStaff, seedConcern, saveStage3bTestSettings, saveStage5TestSettings, type TestStaff } from '@mmgc/platform/testing';
import { addLender, approveLender } from './lenders';
import { recordLenderAccount, verifyLenderAccount } from './lender-accounts';
import { addLenderLoan, getTakeover, startTakeover, submitTakeover } from './takeover';
import { decideTakeoverLines } from './approval-summary';
import { checkLenderPayout, prepareLenderPayout, recordLenderConfirmation } from './lender-payouts';
import { recordCollection, runnerCollections, startCollection } from './collection';
import { startReappraisal } from './reappraisal';
import { confirmConversion, convertToLoan, convertToSale, quoteConversion } from './conversion';
import { completeTakeoverLoss, requestTakeoverLoss } from './loss';
import { backOutDue, backOutInterestPaise, handBackTakeoverGold, recordBackOut, recordBackOutRepayment } from './back-out';
import { decideStep } from '@mmgc/workflow';
import './index';

let t: TestDb;
let ops: TestStaff; let oh: TestStaff; let md: TestStaff; let acc1: TestStaff; let acc2: TestStaff; let runner: TestStaff; let appraiser: TestStaff;
let concernId: string;

beforeAll(async () => {
  t = await createTestDb();
  ops = await makeStaff(t.db, { roles: ['OPERATIONS'] });
  oh = await makeStaff(t.db, { roles: ['OH'] });
  md = await makeStaff(t.db, { roles: ['MD'] });
  acc1 = await makeStaff(t.db, { roles: ['ACCOUNTS'] });
  acc2 = await makeStaff(t.db, { roles: ['ACCOUNTS'] });
  runner = await makeStaff(t.db, { roles: ['FIELD_RUNNER'] });
  runner = { ...runner, actor: { ...runner.actor, deviceId: newDeviceId() } };
  appraiser = await makeStaff(t.db, { roles: ['APPRAISER'] });
  concernId = (await seedConcern(t.db, 'GRC')).id;
  await updateSetting(t.db, md.actor, 'loan.series', [{ concernCode: 'GRC', loanType: 'GOLD', prefix: 'GRC', nextNumber: 1, padding: 4 }]);
  await publishFinalAgreementForTests(t.db, md.actor);
  await t.db.insert(goldRates).values({ rateDate: todayIST(), purity: 916, ratePaisePerGram: 750_000n, status: 'APPROVED', decidedBy: md.id, decidedAt: new Date() });
  await saveStage5TestSettings(t.db, md.id);
  await updateSetting(t.db, md.actor, 'takeover.operations', { ...TAKEOVER_OPERATIONS_DV, paymentCutoff: '23:59' }, 'test: any hour');
});
afterAll(async () => { await t.drop(); });

describe('track C main path', () => {
  it('paid → confirmed → collect → re-appraise → convert → confirm → closed', async () => {
    const [c] = await t.db.insert(customers).values({ cid: `CID8${String(Date.now() % 10_000_000).padStart(7, '0')}`, branchId: ops.actor.branchId, fullName: 'Meena C', nameNormalised: 'meena c', riskFlags: [] }).returning();
    await takeoverPapersWithUs(t.db, c!.id, ops.id);
    const { lenderId } = await addLender(t.db, ops.actor, { kind: 'BANK', name: 'Hill Bank', branchName: 'Main', town: 'Salem', contactPhone: null, isSource: true, isNewLender: false, usualReleaseHours: 2 });
    await approveLender(t.db, oh.actor, { lenderId, version: 1 });
    const { accountId: lenderAccountId } = await recordLenderAccount(t.db, acc1.actor, { kind: 'BANK', lenderId, holderName: 'Hill Bank', ifsc: 'SBIN0001234', accountNumber: '123456789012', bankName: 'SBI', proofFileKey: `lender-accounts/${lenderId}/${crypto.randomUUID()}.jpg` });
    await verifyLenderAccount(t.db, acc2.actor, { accountId: lenderAccountId });
    const { takeoverId } = await startTakeover(t.db, ops.actor, { customerId: c!.id, branchId: ops.actor.branchId, concernId, expectedOutcome: 'LOAN', referralPartnerId: null, switchReasonCode: null, switchReasonNote: null });
    const l1 = await addLenderLoan(t.db, ops.actor, { takeoverId, lenderId, lenderLoanNo: 'HB-1', loanDate: '2026-10-01', rateBpsPerMonth: 150, grossMg: 20_000, netMg: 19_000, itemCount: 2, closingPaise: '5000000', lenderChargesPaise: '50000', jewels: [] });
    const { requestId } = await submitTakeover(t.db, ops.actor, { takeoverId, version: (await getTakeover(t.db, ops.actor, takeoverId)).version });
    const [r] = await t.db.select().from(requests).where(eq(requests.id, requestId));
    await decideTakeoverLines(t.db, oh.actor, { requestId, expectedVersion: r!.version, decision: 'APPROVE', reason: null, lines: [{ lenderLoanId: l1.lenderLoanId, approved: true }] });
    const bank = await addBankAccount(t.db, md.actor, { name: 'Bank Z', bankName: 'SBI', last4: '3333' });
    const pay = await prepareLenderPayout(t.db, acc1.actor, { lenderLoanId: l1.lenderLoanId, mode: 'BANK', sourceAccountId: bank.id, lenderAccountId, amountPaise: '5050000', reference: 'UTR-Z-1' });
    const [p] = await t.db.select().from(payouts).where(eq(payouts.id, pay.payoutId));
    const [doc] = await t.db.insert(documents).values({ customerId: c!.id, type: 'PAYMENT_PROOF', category: 'PAYMENT', s3Key: `vault/customers/${c!.id}/payout-proofs/${p!.requestId}/${crypto.randomUUID()}.png`, sha256: crypto.randomUUID().replace(/-/g, '').padEnd(64, '0'), mime: 'image/png', sizeBytes: 10, uploadedBy: acc1.id }).returning();
    await t.db.update(payouts).set({ proofDocumentId: doc!.id, version: 2 }).where(eq(payouts.id, pay.payoutId));
    await checkLenderPayout(t.db, acc2.actor, { payoutId: pay.payoutId, version: 2 });

    // Not before the lender confirms the money arrived (DV 5.084).
    await expect(startCollection(t.db, ops.actor, { takeoverId, runnerStaffId: runner.id, secondStaffId: null })).rejects.toBeInstanceOf(ValidationError);
    await recordLenderConfirmation(t.db, acc1.actor, { lenderLoanId: l1.lenderLoanId, note: null });
    await startCollection(t.db, ops.actor, { takeoverId, runnerStaffId: runner.id, secondStaffId: null });
    const lotId = crypto.randomUUID();
    const photo = custodyPhotoS3Key(lotId, takeoverId, crypto.randomUUID(), 'image/jpeg');
    // Tolerance = lower of 1 000 mg and 2 % of 20 000 mg = 400 mg; 20 300 mg is within.
    const col = await recordCollection(t.db, runner.actor, { takeoverId, lotId, weighedGrossMg: 20_300, photoKeys: [photo], weighedOutside: false, clientActionId: null, deviceRecordedAt: null });
    expect(col.frozen).toBe(false);
    const again = await recordCollection(t.db, runner.actor, { takeoverId, lotId, weighedGrossMg: 20_300, photoKeys: [photo], weighedOutside: false, clientActionId: null, deviceRecordedAt: null });
    expect(again.lotId).toBe(lotId);
    expect((await t.db.select().from(takeovers).where(eq(takeovers.id, takeoverId)))[0]).toMatchObject({ status: 'COLLECTED', goldLotId: lotId });

    const { appraisalId } = await startReappraisal(t.db, ops.actor, { takeoverId, appraiserStaffId: appraiser.id });
    const scheme = await insertTestScheme(t.db, concernId);
    const [rate] = await t.db.select().from(goldRates).limit(1);
    const [j] = await t.db.insert(jewels).values({ appraisalId, lineNo: 1, description: 'Chain', category: 'CHAIN', grossMg: 20_300, stoneMg: 300, netMg: 20_000, testedPurityPpt: 916, purityPpt: 916, testMethod: 'TOUCHSTONE', createdBy: appraiser.id, photoKeys: [`vault/appraisals/${appraisalId}/jewels/x/1.jpg`] }).returning();
    await t.db.execute(sql`INSERT INTO appraisal_gold_rates (appraisal_id, purity, gold_rate_id) VALUES (${appraisalId}, 916, ${rate!.id})`);
    await t.db.update(appraisals).set({
      status: 'COMPLETED', completedAt: new Date(), rateDate: todayIST(), valuation: {}, totalNetMg: 20_000, metalValuePaise: 15_000_000n,
      eligibility: { schemes: [{ schemeId: scheme.schemeId, schemeVersion: scheme.schemeVersion, eligible: true, eligiblePaise: '11250000' }] },
    }).where(eq(appraisals.id, appraisalId));

    const quote = await quoteConversion(t.db, ops.actor, { takeoverId, parts: [{ kind: 'LOAN', appraisalId, jewelIds: [j!.id], schemeId: scheme.schemeId, extraCashPaise: '0' }] });
    expect(quote.parts[0]!.principalPaise).toBe(5_050_000n);
    expect(quote.shortfallPaise).toBe(0n);
    const prepared = await convertToLoan(t.db, ops.actor, { takeoverId, appraisalId, jewelIds: [j!.id], schemeId: scheme.schemeId, schemeVersion: scheme.schemeVersion, extraCashPaise: '0' });
    const done = await confirmConversion(t.db, acc2.actor, { conversionDraftId: prepared.conversionId });
    expect(done.moneyAtRiskClosed).toBe(true);
    const [loan] = await t.db.select().from(loans).where(eq(loans.id, done.loanId!));
    expect(loan).toMatchObject({ takeoverId, principalPaise: 5_050_000n, goldLotId: lotId });
    expect((await t.db.select().from(goldLots).where(eq(goldLots.id, lotId)))[0]).toMatchObject({ ownerKind: 'LOAN', status: 'UNDER_LOAN' });
    expect((await t.db.select().from(moneyAtRisk).where(eq(moneyAtRisk.takeoverId, takeoverId)))[0]!.status).toBe('CLOSED');
    expect((await t.db.select().from(takeovers).where(eq(takeovers.id, takeoverId)))[0]!.status).toBe('CLOSED');
    expect(await custodyConsistencyViolations(t.db)).toEqual([]);
  });
});

/** 3b purchase settings and FINAL consent / slip forms (once). */
let purchaseReady = false;
async function purchaseSetup() {
  if (purchaseReady) return;
  purchaseReady = true;
    await saveStage3bTestSettings(t.db, md.id);
    await updateSetting(t.db, md.actor, 'appraisal.maxRateAgeDays', 3);
    await addTemplateVersion(t.db, md.actor, { kind: 'PURCHASE_CONSENT', language: 'en', body: '## Consent to sell gold\n\nI, {{customerName}}, sell these jewels:\n\n{{jewelTable}}\n\n{{totalNetWeight}} at {{goldRate}}.\n\n{{deductionTable}}\n\nNet {{netPayable}}.', isDraft: false, expectedVersion: 0 });
    await addTemplateVersion(t.db, md.actor, { kind: 'PURCHASE_SLIP', language: 'en', body: '## Purchase slip\n\n{{customerName}} {{purchaseRef}} {{netPayable}} paid by {{payoutMode}}.', isDraft: false, expectedVersion: 0 });
}

/** A takeover paid to one lender (₹50,500), for the side paths. */
async function paidTakeover(no: string) {
  const [c] = await t.db.insert(customers).values({ cid: `CID7${String(Math.floor(Math.random() * 1e7)).padStart(7, '0')}`, branchId: ops.actor.branchId, fullName: `Side ${no}`, nameNormalised: `side ${no}`, riskFlags: [] }).returning();
  await takeoverPapersWithUs(t.db, c!.id, ops.id);
  const { lenderId } = await addLender(t.db, ops.actor, { kind: 'BANK', name: `Bank ${no}`, branchName: 'Main', town: 'Salem', contactPhone: null, isSource: true, isNewLender: false, usualReleaseHours: 2 });
  await approveLender(t.db, oh.actor, { lenderId, version: 1 });
  const { accountId } = await recordLenderAccount(t.db, acc1.actor, { kind: 'BANK', lenderId, holderName: 'X', ifsc: 'SBIN0001234', accountNumber: '123456789012', bankName: 'SBI', proofFileKey: `lender-accounts/${lenderId}/${crypto.randomUUID()}.jpg` });
  await verifyLenderAccount(t.db, acc2.actor, { accountId });
  const { takeoverId } = await startTakeover(t.db, ops.actor, { customerId: c!.id, branchId: ops.actor.branchId, concernId, expectedOutcome: 'LOAN', referralPartnerId: null, switchReasonCode: null, switchReasonNote: null });
  const l = await addLenderLoan(t.db, ops.actor, { takeoverId, lenderId, lenderLoanNo: no, loanDate: '2026-10-01', rateBpsPerMonth: 150, grossMg: 20_000, netMg: 19_000, itemCount: 2, closingPaise: '5000000', lenderChargesPaise: '50000', jewels: [] });
  const { requestId } = await submitTakeover(t.db, ops.actor, { takeoverId, version: (await getTakeover(t.db, ops.actor, takeoverId)).version });
  const [r] = await t.db.select().from(requests).where(eq(requests.id, requestId));
  await decideTakeoverLines(t.db, oh.actor, { requestId, expectedVersion: r!.version, decision: 'APPROVE', reason: null, lines: [{ lenderLoanId: l.lenderLoanId, approved: true }] });
  const bank = await addBankAccount(t.db, md.actor, { name: `Bank ${no} src`, bankName: 'SBI', last4: '4444' });
  const pay = await prepareLenderPayout(t.db, acc1.actor, { lenderLoanId: l.lenderLoanId, mode: 'BANK', sourceAccountId: bank.id, lenderAccountId: accountId, amountPaise: '5050000', reference: `UTR-${no}` });
  const [p] = await t.db.select().from(payouts).where(eq(payouts.id, pay.payoutId));
  const [doc] = await t.db.insert(documents).values({ customerId: c!.id, type: 'PAYMENT_PROOF', category: 'PAYMENT', s3Key: `vault/customers/${c!.id}/payout-proofs/${p!.requestId}/${crypto.randomUUID()}.png`, sha256: crypto.randomUUID().replace(/-/g, '').padEnd(64, '0'), mime: 'image/png', sizeBytes: 10, uploadedBy: acc1.id }).returning();
  await t.db.update(payouts).set({ proofDocumentId: doc!.id, version: 2 }).where(eq(payouts.id, pay.payoutId));
  await checkLenderPayout(t.db, acc2.actor, { payoutId: pay.payoutId, version: 2 });
  return takeoverId;
}

describe('track C side paths', () => {
  it('loss: requested → both MDs approve → applied → money at risk IN_RECOVERY, takeover IN_RECOVERY', async () => {
    const takeoverId = await paidTakeover('LS-1');
    const { requestId } = await requestTakeoverLoss(t.db, oh.actor, { takeoverId, cause: 'FAKE_GOLD', reason: 'The lender says the gold is fake' });
    await expect(completeTakeoverLoss(t.db, oh.actor, { requestId })).rejects.toThrow('not been approved');
    const md2 = await makeStaff(t.db, { roles: ['MD'] });
    for (const who of [md, md2]) {
      const [x] = await t.db.select().from(requests).where(eq(requests.id, requestId));
      if (x!.status !== 'PENDING') break;
      await decideStep(t.db, who.actor, { requestId, expectedVersion: x!.version, decision: 'APPROVE', reason: 'Checked' });
    }
    const [r] = await t.db.select().from(requests).where(eq(requests.id, requestId));
    expect(r!.status).toBe('COMPLETED');
    await completeTakeoverLoss(t.db, oh.actor, { requestId });
    expect((await t.db.select().from(moneyAtRisk).where(eq(moneyAtRisk.takeoverId, takeoverId)))[0]!.status).toBe('IN_RECOVERY');
    expect((await t.db.select().from(takeovers).where(eq(takeovers.id, takeoverId)))[0]!.status).toBe('IN_RECOVERY');
  });
  it('back-out: recorded with what is owed (2 % a month from the payment day; 0 days today → interest 0)', async () => {
    const takeoverId = await paidTakeover('BO-1');
    await recordBackOut(t.db, oh.actor, { takeoverId, reason: 'Customer changed their mind' });
    expect((await t.db.select().from(takeovers).where(eq(takeovers.id, takeoverId)))[0]!.status).toBe('BACKED_OUT');
    // 5 050 000 × 200 bps × 15 days / (10 000 × 30) = 50 500 paise.
    const due = await backOutDue(t.db, takeoverId, addDays(todayIST(), 15));
    expect(due).toMatchObject({ paidPaise: 5_050_000n, interestPaise: 50_500n, chargesPaise: 0n, totalPaise: 5_100_500n, days: 15 });
    // Each lender from its own payment day: ₹30,000 paid 15 days ago and ₹20,000 paid 5 days ago at 2 % a month →
    // (3 000 000 × 15 + 2 000 000 × 5) × 200 / 300 000 = 36 666.7 → 36 667 (not 50 000 from the first payment for both).
    expect(backOutInterestPaise([{ paidPaise: 3_000_000n, paidOn: '2026-11-01' }, { paidPaise: 2_000_000n, paidOn: '2026-11-11' }], '2026-11-16', 200)).toBe(36_667n);
  });
});

describe('track C: the gold sold to MMGC (3b purchase, source TAKEOVER_LOT)', () => {
  it('collected → re-appraised → convertToSale → consent → MD approves → payout: the receivable is cleared, the lot is stock, the takeover closed', async () => {
    await purchaseSetup();
    const takeoverId = await paidTakeover('SALE-1');
    const [tk] = await t.db.select().from(takeovers).where(eq(takeovers.id, takeoverId));
    const lenderLoanId = ((await t.db.execute(sql`SELECT id FROM takeover_lender_loans WHERE takeover_id = ${takeoverId}`)).rows[0] as { id: string }).id;
    await recordLenderConfirmation(t.db, acc1.actor, { lenderLoanId, note: null });
    await startCollection(t.db, ops.actor, { takeoverId, runnerStaffId: runner.id, secondStaffId: null });
    const lotId = crypto.randomUUID();
    await recordCollection(t.db, runner.actor, { takeoverId, lotId, weighedGrossMg: 20_000, photoKeys: [custodyPhotoS3Key(lotId, takeoverId, crypto.randomUUID(), 'image/jpeg')], weighedOutside: false, clientActionId: null, deviceRecordedAt: null });
    const { appraisalId } = await startReappraisal(t.db, ops.actor, { takeoverId, appraiserStaffId: appraiser.id });
    const [rate] = await t.db.select().from(goldRates).limit(1);
    // 9 g net at ₹7,500 = ₹67,500; less ₹50,500 to clear → a cash-sized payout.
    const [j] = await t.db.insert(jewels).values({ appraisalId, lineNo: 1, description: 'Chain', category: 'CHAIN', grossMg: 9_300, stoneMg: 300, netMg: 9_000, testedPurityPpt: 916, purityPpt: 916, testMethod: 'TOUCHSTONE', createdBy: appraiser.id, photoKeys: [`vault/appraisals/${appraisalId}/jewels/x/1.jpg`] }).returning();
    await t.db.execute(sql`INSERT INTO appraisal_gold_rates (appraisal_id, purity, gold_rate_id) VALUES (${appraisalId}, 916, ${rate!.id})`);
    await t.db.update(appraisals).set({ status: 'COMPLETED', completedAt: new Date(), rateDate: todayIST(), valuation: {}, totalNetMg: 9_000, metalValuePaise: 6_750_000n, eligibility: { schemes: [] } })
      .where(eq(appraisals.id, appraisalId));

    await expect(convertToSale(t.db, ops.actor, { takeoverId, appraisalId, jewelIds: [crypto.randomUUID()] })).rejects.toBeInstanceOf(ValidationError);
    const { purchaseId } = await convertToSale(t.db, ops.actor, { takeoverId, appraisalId, jewelIds: [j!.id] });
    const [pur] = await t.db.select().from(goldPurchases).where(eq(goldPurchases.id, purchaseId));
    expect(pur).toMatchObject({ source: 'TAKEOVER_LOT', takeoverId, lotId, appraisalId, loanSettlementPaise: 5_050_000n });
    // The re-appraisal is held by the sale: no loan conversion meanwhile.
    await expect(convertToSale(t.db, ops.actor, { takeoverId, appraisalId, jewelIds: [j!.id] })).rejects.toThrow(/being sold to MMGC/);

    const [d] = await t.db.insert(documents).values({ customerId: tk!.customerId, type: 'PURCHASE_CONSENT', category: 'GOLD', s3Key: `vault/customers/${tk!.customerId}/purchase-consents/x/${crypto.randomUUID()}.jpg`, sha256: 'a'.repeat(64), mime: 'image/jpeg', sizeBytes: 10, uploadedBy: ops.id }).returning();
    await recordConsent(t.db, ops.actor, { purchaseId, documentId: d!.id, expectedVersion: 1 });
    await confirmConsent(t.db, oh.actor, { purchaseId, expectedVersion: 2 });
    const { requestId } = await submitPurchase(t.db, ops.actor, { purchaseId, expectedVersion: 3 });
    const v = async () => (await t.db.select().from(requests).where(eq(requests.id, requestId)))[0]!.version;
    await decideStep(t.db, md.actor, { requestId, expectedVersion: await v(), decision: 'APPROVE' });
    const cash = await ensureBranchCashAccount(t.db, ops.actor.branchId);
    const { payoutId } = await preparePayout(t.db, acc1.actor, { requestId, expectedVersion: await v(), purpose: 'GOLD_PURCHASE', mode: 'CASH', sourceAccountId: cash.id });
    const [p] = await t.db.select().from(payouts).where(eq(payouts.id, payoutId));
    await checkPayout(t.db, acc2.actor, { payoutId, expectedVersion: p!.version });

    expect((await t.db.select().from(goldPurchases).where(eq(goldPurchases.id, purchaseId)))[0]!.status).toBe('COMPLETED');
    expect((await t.db.select().from(goldLots).where(eq(goldLots.id, lotId)))[0]).toMatchObject({ ownerKind: 'STOCK', status: 'FOR_SALE' });
    expect((await t.db.select().from(goldLotChanges).where(eq(goldLotChanges.lotId, lotId))).map((c) => c.kind)).toContain('TO_STOCK');
    const [conv] = await t.db.select().from(takeoverConversions).where(eq(takeoverConversions.takeoverId, takeoverId));
    expect(conv).toMatchObject({ kind: 'SALE', purchaseId, receivableClearedPaise: 5_050_000n, preparedBy: ops.id, confirmedBy: acc2.id });
    expect(((await t.db.execute(sql`SELECT takeover_receivable_paise(${takeoverId}) AS b`)).rows[0] as { b: string }).b).toBe('0');
    expect((await t.db.select().from(moneyAtRisk).where(eq(moneyAtRisk.takeoverId, takeoverId)))[0]!.status).toBe('CLOSED');
    expect((await t.db.select().from(takeovers).where(eq(takeovers.id, takeoverId)))[0]!.status).toBe('CLOSED');
    expect(await custodyConsistencyViolations(t.db)).toEqual([]);
  });
});

describe('track C: part conversion — one jewel to a loan, the rest sold to MMGC', () => {
  it('the loan carries the part entered and gets its own lot; the sale clears the rest and closes the takeover', async () => {
    await purchaseSetup();
    const takeoverId = await paidTakeover('PART-1');
    const lenderLoanId = ((await t.db.execute(sql`SELECT id FROM takeover_lender_loans WHERE takeover_id = ${takeoverId}`)).rows[0] as { id: string }).id;
    await recordLenderConfirmation(t.db, acc1.actor, { lenderLoanId, note: null });
    await startCollection(t.db, ops.actor, { takeoverId, runnerStaffId: runner.id, secondStaffId: null });
    const lotId = crypto.randomUUID();
    await recordCollection(t.db, runner.actor, { takeoverId, lotId, weighedGrossMg: 20_000, photoKeys: [custodyPhotoS3Key(lotId, takeoverId, crypto.randomUUID(), 'image/jpeg')], weighedOutside: false, clientActionId: null, deviceRecordedAt: null });
    const { appraisalId } = await startReappraisal(t.db, ops.actor, { takeoverId, appraiserStaffId: appraiser.id });
    const scheme = await insertTestScheme(t.db, concernId);
    const [rate] = await t.db.select().from(goldRates).limit(1);
    const [j1, j2] = await t.db.insert(jewels).values([
      { appraisalId, lineNo: 1, description: 'Chain', category: 'CHAIN', grossMg: 10_300, stoneMg: 300, netMg: 10_000, testedPurityPpt: 916, purityPpt: 916, testMethod: 'TOUCHSTONE', createdBy: appraiser.id, photoKeys: [`vault/appraisals/${appraisalId}/jewels/x/1.jpg`] },
      { appraisalId, lineNo: 2, description: 'Ring', category: 'RING', grossMg: 3_000, stoneMg: 0, netMg: 3_000, testedPurityPpt: 916, purityPpt: 916, testMethod: 'TOUCHSTONE', createdBy: appraiser.id, photoKeys: [`vault/appraisals/${appraisalId}/jewels/x/2.jpg`] },
    ]).returning();
    await t.db.execute(sql`INSERT INTO appraisal_gold_rates (appraisal_id, purity, gold_rate_id) VALUES (${appraisalId}, 916, ${rate!.id})`);
    // ₹97,500 of gold; this scheme lends ₹52,000 on it all → ₹40,000 on the chain (10 of 13 g).
    await t.db.update(appraisals).set({
      status: 'COMPLETED', completedAt: new Date(), rateDate: todayIST(), valuation: {}, totalNetMg: 13_000, metalValuePaise: 9_750_000n,
      eligibility: { schemes: [{ schemeId: scheme.schemeId, schemeVersion: scheme.schemeVersion, eligible: true, eligiblePaise: '5200000' }] },
    }).where(eq(appraisals.id, appraisalId));
    const base = { takeoverId, appraisalId, jewelIds: [j1!.id], schemeId: scheme.schemeId, schemeVersion: scheme.schemeVersion, extraCashPaise: '0' };
    await expect(convertToLoan(t.db, ops.actor, base)).rejects.toThrow(/enter the part of the amount paid/);
    await expect(convertToLoan(t.db, ops.actor, { ...base, receivablePaise: '6000000' })).rejects.toThrow(/less than all that is left/);
    await expect(convertToLoan(t.db, ops.actor, { ...base, receivablePaise: '4500000' })).rejects.toThrow(/cover ₹40,000/);
    // Splitting happens at the counter: the runner's lot first goes there.
    const counter = await ensureCounterLocation(t.db, ops.actor.branchId);
    const prepared = await convertToLoan(t.db, ops.actor, { ...base, receivablePaise: '4000000' });
    await expect(confirmConversion(t.db, acc2.actor, { conversionDraftId: prepared.conversionId })).rejects.toThrow(/to the counter/);
    await moveTestGoldLot(t.db, lotId, { locationId: counter.id, staffId: ops.id }, { giverStaffId: runner.id });
    const done = await confirmConversion(t.db, acc2.actor, { conversionDraftId: prepared.conversionId });
    expect(done.moneyAtRiskClosed).toBe(false);
    const [loan] = await t.db.select().from(loans).where(eq(loans.id, done.loanId!));
    expect(loan).toMatchObject({ takeoverId, principalPaise: 4_000_000n });
    expect(loan!.goldLotId).not.toBe(lotId);
    expect((await t.db.select().from(goldLots).where(eq(goldLots.id, loan!.goldLotId!)))[0]).toMatchObject({ ownerKind: 'LOAN', status: 'UNDER_LOAN', referenceGrossMg: 10_300 });
    expect((await t.db.select().from(goldLots).where(eq(goldLots.id, lotId)))[0]).toMatchObject({ ownerKind: 'TAKEOVER', referenceGrossMg: 9_700 });
    expect(((await t.db.execute(sql`SELECT takeover_receivable_paise(${takeoverId}) AS b`)).rows[0] as { b: string }).b).toBe('1050000');
    expect((await t.db.select().from(takeovers).where(eq(takeovers.id, takeoverId)))[0]!.status).toBe('CONVERTING');

    // The ring is sold to MMGC: the sale clears the ₹10,500 left.
    await expect(convertToSale(t.db, ops.actor, { takeoverId, appraisalId, jewelIds: [j1!.id, j2!.id] })).rejects.toThrow(/every jewel not yet converted/);
    const { purchaseId } = await convertToSale(t.db, ops.actor, { takeoverId, appraisalId, jewelIds: [j2!.id] });
    expect((await t.db.select().from(goldPurchases).where(eq(goldPurchases.id, purchaseId)))[0]).toMatchObject({ loanSettlementPaise: 1_050_000n, goldValuePaise: 2_250_000n });
    const [tk] = await t.db.select().from(takeovers).where(eq(takeovers.id, takeoverId));
    const [d] = await t.db.insert(documents).values({ customerId: tk!.customerId, type: 'PURCHASE_CONSENT', category: 'GOLD', s3Key: `vault/customers/${tk!.customerId}/purchase-consents/x/${crypto.randomUUID()}.jpg`, sha256: 'a'.repeat(64), mime: 'image/jpeg', sizeBytes: 10, uploadedBy: ops.id }).returning();
    await recordConsent(t.db, ops.actor, { purchaseId, documentId: d!.id, expectedVersion: 1 });
    await confirmConsent(t.db, oh.actor, { purchaseId, expectedVersion: 2 });
    const { requestId } = await submitPurchase(t.db, ops.actor, { purchaseId, expectedVersion: 3 });
    const v = async () => (await t.db.select().from(requests).where(eq(requests.id, requestId)))[0]!.version;
    await decideStep(t.db, md.actor, { requestId, expectedVersion: await v(), decision: 'APPROVE' });
    const cash = await ensureBranchCashAccount(t.db, ops.actor.branchId);
    const { payoutId } = await preparePayout(t.db, acc1.actor, { requestId, expectedVersion: await v(), purpose: 'GOLD_PURCHASE', mode: 'CASH', sourceAccountId: cash.id });
    const [p] = await t.db.select().from(payouts).where(eq(payouts.id, payoutId));
    await checkPayout(t.db, acc2.actor, { payoutId, expectedVersion: p!.version });
    expect((await t.db.select().from(takeovers).where(eq(takeovers.id, takeoverId)))[0]!.status).toBe('CLOSED');
    expect((await t.db.select().from(moneyAtRisk).where(eq(moneyAtRisk.takeoverId, takeoverId)))[0]!.status).toBe('CLOSED');
    expect((await t.db.select().from(takeoverConversions).where(eq(takeoverConversions.takeoverId, takeoverId))).map((c) => c.kind).sort()).toEqual(['LOAN', 'SALE']);
    expect(await custodyConsistencyViolations(t.db)).toEqual([]);
  });
});

describe('track C: the customer repays after backing out (SL 5#20)', () => {
  it('gold never collected: the repayment clears the receivable and closes the takeover at once', async () => {
    const oh2 = await makeStaff(t.db, { roles: ['OH'] });
    const takeoverId = await paidTakeover('BO-R1');
    await recordBackOut(t.db, oh.actor, { takeoverId, reason: 'Customer changed mind' });
    const due = (await backOutDue(t.db, takeoverId))!;
    const input = { takeoverId, expectedTotalPaise: due.totalPaise.toString(), mode: 'CASH' };
    await expect(recordBackOutRepayment(t.db, oh.actor, input)).rejects.toThrow(/Another person/);
    await expect(recordBackOutRepayment(t.db, oh2.actor, { ...input, expectedTotalPaise: '1' })).rejects.toThrow(/changed/);
    const r = await recordBackOutRepayment(t.db, oh2.actor, input);
    expect(r.moneyAtRiskClosed).toBe(true);
    expect(((await t.db.execute(sql`SELECT takeover_receivable_paise(${takeoverId}) AS b`)).rows[0] as { b: string }).b).toBe('0');
    expect((await t.db.select().from(takeovers).where(eq(takeovers.id, takeoverId)))[0]!.status).toBe('CLOSED');
    expect((await t.db.select().from(takeoverConversions).where(eq(takeoverConversions.takeoverId, takeoverId)))[0]).toMatchObject({ kind: 'CUSTOMER_REPAID', receivableClearedPaise: 5_050_000n });
    await expect(recordBackOutRepayment(t.db, oh2.actor, input)).rejects.toThrow();
  });

  it('gold collected: the repayment first, then the hand-back to the customer releases the lot and closes the takeover', async () => {
    const oh2 = await makeStaff(t.db, { roles: ['OH'] });
    const witness = { ...(await makeStaff(t.db, { roles: ['OH'] })).actor, deviceId: newDeviceId() };
    const takeoverId = await paidTakeover('BO-R2');
    const lenderLoanId = ((await t.db.execute(sql`SELECT id FROM takeover_lender_loans WHERE takeover_id = ${takeoverId}`)).rows[0] as { id: string }).id;
    await recordLenderConfirmation(t.db, acc1.actor, { lenderLoanId, note: null });
    await startCollection(t.db, ops.actor, { takeoverId, runnerStaffId: runner.id, secondStaffId: null });
    const lotId = crypto.randomUUID();
    await recordCollection(t.db, runner.actor, { takeoverId, lotId, weighedGrossMg: 20_000, photoKeys: [custodyPhotoS3Key(lotId, takeoverId, crypto.randomUUID(), 'image/jpeg')], weighedOutside: false, clientActionId: null, deviceRecordedAt: null });
    await recordBackOut(t.db, oh.actor, { takeoverId, reason: 'Customer found the money' });
    const counter = await ensureCounterLocation(t.db, ops.actor.branchId);
    await moveTestGoldLot(t.db, lotId, { locationId: counter.id, staffId: oh.id }, { giverStaffId: runner.id });
    const giver = { ...oh.actor, deviceId: newDeviceId() };
    const handBack = () => handBackTakeoverGold(t.db, giver, { takeoverId, witnessStaffId: witness.staffId });
    // The custody gate refuses too (not only the takeovers check).
    await expect(startHandover(t.db, giver, { lotId, purpose: 'RETURN_TO_CUSTOMER', to: { kind: 'CUSTOMER', locationId: null, staffId: witness.staffId, role: null }, geo: { status: 'NOT_REQUIRED' } })).rejects.toThrow();
    // Not before the repayment.
    await expect(handBack()).rejects.toThrow(/only after the customer/);
    const due = (await backOutDue(t.db, takeoverId))!;
    const r = await recordBackOutRepayment(t.db, oh2.actor, { takeoverId, expectedTotalPaise: due.totalPaise.toString(), mode: 'CASH' });
    expect(r.moneyAtRiskClosed).toBe(false);
    expect((await t.db.select().from(takeovers).where(eq(takeovers.id, takeoverId)))[0]!.status).toBe('BACKED_OUT');
    const { handoverId } = await handBack();
    await receiveHandover(t.db, witness, { handoverId, weighedGrossGrams: '20.000', photoKeys: [custodyPhotoS3Key(lotId, handoverId, crypto.randomUUID(), 'image/jpeg')], geo: { status: 'NOT_REQUIRED' } });
    expect((await t.db.select().from(goldLots).where(eq(goldLots.id, lotId)))[0]).toMatchObject({ status: 'RELEASED', location: 'CUSTOMER' });
    expect((await t.db.select().from(takeovers).where(eq(takeovers.id, takeoverId)))[0]!.status).toBe('CLOSED');
    expect((await t.db.select().from(moneyAtRisk).where(eq(moneyAtRisk.takeoverId, takeoverId)))[0]!.status).toBe('CLOSED');
    expect(await custodyConsistencyViolations(t.db)).toEqual([]);
  });
});

describe('track C: the runner collects without a signal (Stage 4 queue, COLLECTION step)', () => {
  it('the queued collection is applied at sync (lot, COLLECTED); sent again it is not applied twice', async () => {
    const takeoverId = await paidTakeover('OFF-1');
    const lenderLoanId = ((await t.db.execute(sql`SELECT id FROM takeover_lender_loans WHERE takeover_id = ${takeoverId}`)).rows[0] as { id: string }).id;
    await recordLenderConfirmation(t.db, acc1.actor, { lenderLoanId, note: null });
    await startCollection(t.db, ops.actor, { takeoverId, runnerStaffId: runner.id, secondStaffId: null });
    // The phone's list: the lender and the expected weight, no customer data.
    const list = await runnerCollections(t.db, runner.actor);
    expect(list).toEqual([expect.objectContaining({ takeoverId, lenders: [expect.objectContaining({ name: expect.any(String) })] })]);
    const phone = { ...runner.actor, deviceId: newDeviceId() };
    const lotId = crypto.randomUUID();
    const step = {
      id: crypto.randomUUID(), kind: 'COLLECTION' as const, deviceRecordedAt: new Date(Date.now() - 3_600_000).toISOString(), staffId: runner.id,
      payload: { takeoverId, lotId, weighedGrossMg: 20_000, photoKeys: [custodyPhotoS3Key(lotId, takeoverId, crypto.randomUUID(), 'image/jpeg')], weighedOutside: false, geo: { status: 'OK', lat: 11.66, lng: 78.15, accuracyM: 10 } },
    };
    const first = await syncFieldActions(t.db, phone, { actions: [step] });
    expect(first.actions[0]).toMatchObject({ result: 'APPLIED' });
    expect((await t.db.select().from(takeovers).where(eq(takeovers.id, takeoverId)))[0]).toMatchObject({ status: 'COLLECTED', goldLotId: lotId });
    const again = await syncFieldActions(t.db, phone, { actions: [step] });
    expect(again.actions[0]).toMatchObject({ result: 'APPLIED' });
    expect((await t.db.execute(sql`SELECT count(*)::int AS n FROM custody_events WHERE lot_id = ${lotId}`)).rows[0]).toEqual({ n: 1 });
    expect(await custodyConsistencyViolations(t.db)).toEqual([]);
  });
});
