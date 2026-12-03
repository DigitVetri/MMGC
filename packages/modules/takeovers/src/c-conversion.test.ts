// Stage 5 · C — smoke test of the main path (lean mode): a paid takeover → lender confirmed → the OH sends the runner →
// the runner collects within tolerance (lot TAKEOVER, takeover COLLECTED) → re-appraisal → Operations prepare the loan
// conversion → Accounts confirm (not the preparer) → loan booked from the takeover, lot → LOAN, receivable cleared,
// money at risk CLOSED, takeover CLOSED; every gram traceable.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { appraisals, customers, documents, eq, goldLots, goldRates, jewels, loans, moneyAtRisk, payouts, requests, takeovers, sql } from '@mmgc/db';
import { insertTestScheme } from '@mmgc/db/testing';
import { custodyConsistencyViolations } from '@mmgc/custody';
import { addDays, custodyPhotoS3Key } from '@mmgc/domain';
import { publishFinalAgreementForTests } from '../../lending/src/test-support/final-agreement';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { TAKEOVER_OPERATIONS_DV, todayIST } from '@mmgc/domain';
import { addBankAccount } from '@mmgc/ledger';
import { ValidationError, newDeviceId, updateSetting } from '@mmgc/platform';
import { makeStaff, seedConcern, saveStage5TestSettings, type TestStaff } from '@mmgc/platform/testing';
import { addLender, approveLender } from './lenders';
import { recordLenderAccount, verifyLenderAccount } from './lender-accounts';
import { addLenderLoan, getTakeover, startTakeover, submitTakeover } from './takeover';
import { decideTakeoverLines } from './approval-summary';
import { checkLenderPayout, prepareLenderPayout, recordLenderConfirmation } from './lender-payouts';
import { recordCollection, startCollection } from './collection';
import { startReappraisal } from './reappraisal';
import { confirmConversion, convertToLoan, quoteConversion } from './conversion';
import { completeTakeoverLoss, requestTakeoverLoss } from './loss';
import { backOutDue, recordBackOut } from './back-out';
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

/** A takeover paid to one lender (₹50,500), for the side paths. */
async function paidTakeover(no: string) {
  const [c] = await t.db.insert(customers).values({ cid: `CID7${String(Math.floor(Math.random() * 1e7)).padStart(7, '0')}`, branchId: ops.actor.branchId, fullName: `Side ${no}`, nameNormalised: `side ${no}`, riskFlags: [] }).returning();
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
  });
});
