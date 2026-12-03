// Stage 5 · D — smoke test (lean mode): a paid + collected takeover → funding by a new lender (1 % charge + 18 % GST,
// customer pays) → commitment → hand-over refused before repaid → two part repayments (UTR unique) → money at risk still
// open (the gold is with MMGC) → hand-over to the new lender on two phones → lot RELEASED, money at risk CLOSED, takeover
// CLOSED; the watch raises the OH then the MDs; refused while funding is switched off.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { takeoverPapersWithUs } from './test-support/checklist';
import { actionItems, customers, documents, eq, goldLots, goldRates, moneyAtRisk, payouts, requests, takeoverFundings, takeovers, and, sql } from '@mmgc/db';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { custodyConsistencyViolations, receiveHandover } from '@mmgc/custody';
import { TAKEOVER_OPERATIONS_DV, addDays, custodyPhotoS3Key, todayIST } from '@mmgc/domain';
import { addBankAccount, ensureAccount } from '@mmgc/ledger';
import { ValidationError, newDeviceId, updateSetting } from '@mmgc/platform';
import { makeStaff, seedConcern, saveStage5TestSettings, type TestStaff } from '@mmgc/platform/testing';
import { addLender, approveLender } from './lenders';
import { recordLenderAccount, verifyLenderAccount } from './lender-accounts';
import { addLenderLoan, getTakeover, startTakeover, submitTakeover } from './takeover';
import { decideTakeoverLines } from './approval-summary';
import { checkLenderPayout, prepareLenderPayout, recordLenderConfirmation } from './lender-payouts';
import { recordCollection, startCollection } from './collection';
import { recordCommitment, startFunding } from './funding';
import { fundingExcess, recordFundingRepayment, refundFundingExcess } from './funding-repayments';
import { handOverToNewLender } from './funding-handover';
import { runFundingWatch } from './funding-watch';
import './index';

let t: TestDb;
let ops: TestStaff; let oh: TestStaff; let md: TestStaff; let acc1: TestStaff; let acc2: TestStaff; let runner: TestStaff; let receiver: TestStaff;
let concernId: string; let bankId: string;

beforeAll(async () => {
  t = await createTestDb();
  ops = await makeStaff(t.db, { roles: ['OPERATIONS'] });
  oh = await makeStaff(t.db, { roles: ['OH'] });
  md = await makeStaff(t.db, { roles: ['MD'] });
  acc1 = await makeStaff(t.db, { roles: ['ACCOUNTS'] });
  acc2 = await makeStaff(t.db, { roles: ['ACCOUNTS'] });
  runner = await makeStaff(t.db, { roles: ['FIELD_RUNNER'] });
  runner = { ...runner, actor: { ...runner.actor, deviceId: newDeviceId() } };
  receiver = await makeStaff(t.db, { roles: ['OH'] });
  receiver = { ...receiver, actor: { ...receiver.actor, deviceId: newDeviceId() } };
  concernId = (await seedConcern(t.db, 'GRC')).id;
  await t.db.insert(goldRates).values({ rateDate: todayIST(), purity: 916, ratePaisePerGram: 750_000n, status: 'APPROVED', decidedBy: md.id, decidedAt: new Date() });
  await saveStage5TestSettings(t.db, md.id);
  await updateSetting(t.db, md.actor, 'custody.runnerLocation', { whenUnavailable: 'REFUSE' }, 'test');
  await updateSetting(t.db, md.actor, 'takeover.operations', { ...TAKEOVER_OPERATIONS_DV, paymentCutoff: '23:59' }, 'test: any hour');
  bankId = (await ensureAccount(t.db, { code: 'BANK:MMGC', name: 'MMGC bank', type: 'ASSET', kind: 'BANK', bankName: 'IOB', bankAccountLast4: '1111' })).id;
});
afterAll(async () => { await t.drop(); });

/** A takeover paid (₹50,500) and collected by the runner. */
async function collectedTakeover(no: string) {
  const [c] = await t.db.insert(customers).values({ cid: `CID6${String(Math.floor(Math.random() * 1e7)).padStart(7, '0')}`, branchId: ops.actor.branchId, fullName: `Fund ${no}`, nameNormalised: `fund ${no}`, riskFlags: [] }).returning();
  await takeoverPapersWithUs(t.db, c!.id, ops.id);
  const { lenderId } = await addLender(t.db, ops.actor, { kind: 'BANK', name: `Old ${no}`, branchName: 'Main', town: 'Salem', contactPhone: null, isSource: true, isNewLender: false, usualReleaseHours: 2 });
  await approveLender(t.db, oh.actor, { lenderId, version: 1 });
  const { accountId } = await recordLenderAccount(t.db, acc1.actor, { kind: 'BANK', lenderId, holderName: 'X', ifsc: 'SBIN0001234', accountNumber: '123456789012', bankName: 'SBI', proofFileKey: `lender-accounts/${lenderId}/${crypto.randomUUID()}.jpg` });
  await verifyLenderAccount(t.db, acc2.actor, { accountId });
  const { takeoverId } = await startTakeover(t.db, ops.actor, { customerId: c!.id, branchId: ops.actor.branchId, concernId, expectedOutcome: 'LOAN', referralPartnerId: null, switchReasonCode: null, switchReasonNote: null });
  const l = await addLenderLoan(t.db, ops.actor, { takeoverId, lenderId, lenderLoanNo: no, loanDate: '2026-10-01', rateBpsPerMonth: 150, grossMg: 20_000, netMg: 19_000, itemCount: 2, closingPaise: '5000000', lenderChargesPaise: '50000', jewels: [] });
  const { requestId } = await submitTakeover(t.db, ops.actor, { takeoverId, version: (await getTakeover(t.db, ops.actor, takeoverId)).version });
  const [r] = await t.db.select().from(requests).where(eq(requests.id, requestId));
  await decideTakeoverLines(t.db, oh.actor, { requestId, expectedVersion: r!.version, decision: 'APPROVE', reason: null, lines: [{ lenderLoanId: l.lenderLoanId, approved: true }] });
  const bank = await addBankAccount(t.db, md.actor, { name: `Src ${no}`, bankName: 'SBI', last4: '4444' });
  const pay = await prepareLenderPayout(t.db, acc1.actor, { lenderLoanId: l.lenderLoanId, mode: 'BANK', sourceAccountId: bank.id, lenderAccountId: accountId, amountPaise: '5050000', reference: `UTR-${no}-OUT` });
  const [p] = await t.db.select().from(payouts).where(eq(payouts.id, pay.payoutId));
  const [doc] = await t.db.insert(documents).values({ customerId: c!.id, type: 'PAYMENT_PROOF', category: 'PAYMENT', s3Key: `vault/customers/${c!.id}/payout-proofs/${p!.requestId}/${crypto.randomUUID()}.png`, sha256: crypto.randomUUID().replace(/-/g, '').padEnd(64, '0'), mime: 'image/png', sizeBytes: 10, uploadedBy: acc1.id }).returning();
  await t.db.update(payouts).set({ proofDocumentId: doc!.id, version: 2 }).where(eq(payouts.id, pay.payoutId));
  await checkLenderPayout(t.db, acc2.actor, { payoutId: pay.payoutId, version: 2 });
  await recordLenderConfirmation(t.db, acc1.actor, { lenderLoanId: l.lenderLoanId, note: null });
  await startCollection(t.db, ops.actor, { takeoverId, runnerStaffId: runner.id, secondStaffId: null });
  const lotId = crypto.randomUUID();
  await recordCollection(t.db, runner.actor, { takeoverId, lotId, weighedGrossMg: 20_000, photoKeys: [custodyPhotoS3Key(lotId, takeoverId, crypto.randomUUID(), 'image/jpeg')], weighedOutside: false, clientActionId: null, deviceRecordedAt: null });
  const { lenderId: newLenderId } = await addLender(t.db, ops.actor, { kind: 'BANK', name: `New ${no}`, branchName: 'Main', town: 'Salem', contactPhone: null, isSource: false, isNewLender: true, usualReleaseHours: 2 });
  await approveLender(t.db, oh.actor, { lenderId: newLenderId, version: 1 });
  return { takeoverId, lotId, customerId: c!.id, newLenderId };
}
async function proof(customerId: string) {
  const [d] = await t.db.insert(documents).values({ customerId, type: 'PAYMENT_PROOF', category: 'PAYMENT', s3Key: `vault/customers/${customerId}/x/${crypto.randomUUID()}.png`, sha256: crypto.randomUUID().replace(/-/g, '').padEnd(64, '0'), mime: 'image/png', sizeBytes: 10, uploadedBy: acc1.id }).returning();
  return d!.id;
}

describe('track D funded takeover', () => {
  it('refused while funding is switched off', async () => {
    const w = await collectedTakeover('OFF-1');
    await updateSetting(t.db, md.actor, 'takeoverFunding.enabled', false, 'test');
    await expect(startFunding(t.db, ops.actor, { takeoverId: w.takeoverId, newLenderId: w.newLenderId, expectedPaise: '5050000', expectedOn: addDays(todayIST(), 2) })).rejects.toThrow('switched off');
    await updateSetting(t.db, md.actor, 'takeoverFunding.enabled', true, 'test');
  });

  it('funding → two repayments → delivery on two phones → closed', async () => {
    const w = await collectedTakeover('FD-1');
    // A charge (test settings: 1 % + 18 % GST = ₹505 + ₹90.90) is refused until its billing is built — never dropped silently.
    await expect(startFunding(t.db, ops.actor, { takeoverId: w.takeoverId, newLenderId: w.newLenderId, expectedPaise: '5050000', expectedOn: addDays(todayIST(), 2) }))
      .rejects.toThrow('funding charge is not built');
    await updateSetting(t.db, md.actor, 'takeoverFunding.charge', { charge: { kind: 'NONE' }, gstBps: 0 }, 'test');
    const { fundingId } = await startFunding(t.db, ops.actor, { takeoverId: w.takeoverId, newLenderId: w.newLenderId, expectedPaise: '5050000', expectedOn: addDays(todayIST(), 2) });
    const [f0] = await t.db.select().from(takeoverFundings).where(eq(takeoverFundings.id, fundingId));
    expect(f0!.chargeSnapshot).toMatchObject({ chargePaise: '0', gstPaise: '0' });
    // Commitment required (ALWAYS) — the delivery is refused before it and before the repayment.
    await expect(handOverToNewLender(t.db, runner.actor, { fundingId, receiverStaffId: receiver.id, geo: { status: 'OK', lat: 11.66, lng: 78.15, accuracyM: 10 } })).rejects.toThrow();
    await recordCommitment(t.db, ops.actor, { fundingId, documentId: await proof(w.customerId) });

    const p1 = await recordFundingRepayment(t.db, acc1.actor, { fundingId, bankAccountId: bankId, amountPaise: '3000000', mode: 'BANK', utr: 'NEWL-UTR-0001', proofDocumentId: await proof(w.customerId), businessDate: todayIST() });
    expect(p1).toMatchObject({ final: false, moneyAtRiskClosed: false });
    await expect(recordFundingRepayment(t.db, acc1.actor, { fundingId, bankAccountId: bankId, amountPaise: '100000', mode: 'UPI', utr: 'newl-utr-0001', proofDocumentId: await proof(w.customerId), businessDate: todayIST() }))
      .rejects.toBeInstanceOf(ValidationError);
    await expect(refundFundingExcess(t.db, acc1.actor, { fundingId })).rejects.toThrow('did not pay more');
    // The new lender pays ₹1,000 more than owed: the receivable is cleared, the excess is the customer's credit.
    const p2 = await recordFundingRepayment(t.db, acc1.actor, { fundingId, bankAccountId: bankId, amountPaise: '2150000', mode: 'UPI', utr: 'NEWL-UTR-0002', proofDocumentId: await proof(w.customerId), businessDate: todayIST() });
    expect(p2).toMatchObject({ final: true, moneyAtRiskClosed: false, excessPaise: 100000n });
    expect(((await t.db.execute(sql`SELECT takeover_receivable_paise(${w.takeoverId}) AS b`)).rows[0] as { b: string }).b).toBe('0');
    expect(await fundingExcess(t.db, fundingId)).toBe(100000n);
    const refund = await refundFundingExcess(t.db, acc1.actor, { fundingId });
    expect((await t.db.select().from(requests).where(eq(requests.id, refund.requestId)))[0]).toMatchObject({ type: 'CREDIT_REFUND', amountPaise: 100000n });
    await expect(refundFundingExcess(t.db, acc1.actor, { fundingId })).rejects.toThrow('already asked');
    expect((await t.db.select().from(moneyAtRisk).where(eq(moneyAtRisk.takeoverId, w.takeoverId)))[0]!.status).toBe('OPEN');

    const { handoverId } = await handOverToNewLender(t.db, runner.actor, { fundingId, receiverStaffId: receiver.id, geo: { status: 'OK', lat: 11.66, lng: 78.15, accuracyM: 10 } });
    const r = await receiveHandover(t.db, receiver.actor, {
      handoverId, weighedGrossGrams: '20.000', photoKeys: [custodyPhotoS3Key(w.lotId, handoverId, crypto.randomUUID(), 'image/jpeg')], geo: { status: 'OK', lat: 11.66, lng: 78.15, accuracyM: 10 },
    });
    expect(r.status).toBe('RECEIVED');
    expect((await t.db.select().from(goldLots).where(eq(goldLots.id, w.lotId)))[0]).toMatchObject({ status: 'RELEASED', location: 'EXTERNAL_LENDER' });
    expect((await t.db.select().from(moneyAtRisk).where(eq(moneyAtRisk.takeoverId, w.takeoverId)))[0]!.status).toBe('CLOSED');
    expect((await t.db.select().from(takeovers).where(eq(takeovers.id, w.takeoverId)))[0]!.status).toBe('CLOSED');
    expect((await t.db.select().from(takeoverFundings).where(eq(takeoverFundings.id, fundingId)))[0]).toMatchObject({ status: 'REPAID', handoverId });
    expect(await custodyConsistencyViolations(t.db)).toEqual([]);
  });

  it('watch: late → OH after 4 h, MDs after 24 h, once per level', async () => {
    const w = await collectedTakeover('LT-1');
    const expectedOn = todayIST();
    await startFunding(t.db, ops.actor, { takeoverId: w.takeoverId, newLenderId: w.newLenderId, expectedPaise: '5050000', expectedOn });
    const end = new Date(`${expectedOn}T23:59:59+05:30`).getTime();
    const items = async () => t.db.select().from(actionItems).where(and(eq(actionItems.entityId, w.takeoverId), eq(actionItems.kind, 'takeover.fundingRepaymentLate')));
    await runFundingWatch(t.db, new Date(end + 3_600_000));
    expect(await items()).toHaveLength(0);
    await runFundingWatch(t.db, new Date(end + 5 * 3_600_000));
    await runFundingWatch(t.db, new Date(end + 5 * 3_600_000 + 60_000));
    expect((await items()).map((i) => i.assigneeRole)).toEqual(['OH']);
    await runFundingWatch(t.db, new Date(end + 25 * 3_600_000));
    expect((await items()).map((i) => i.assigneeRole).sort()).toEqual(['MD', 'OH']);
    expect((await t.db.select().from(takeoverFundings).where(eq(takeoverFundings.takeoverId, w.takeoverId)))[0]).toMatchObject({ status: 'LATE', lateLevel: 2 });
  });
});
