// Stage 7 · B on a real database: a pledge from proposal to release — refused until its rules are set and outside them;
// a PLEDGE request about the pledge; the gold out through Stage 4 hand-overs (PLEDGED_OUT on arrival); the receipt
// recorded and confirmed by two people; the money in posted; interest accrued daily (once a day); a release approved,
// paid by two people, the gold collected back (status restored); the books balanced throughout; the DB guards behind each.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { actionItems, eq, goldLots, ledgerAccounts, ledgerEntries, pledgeEvents, pledgeInterestPayments, pledgeLots, pledgeNotices, pledges, requests, sql } from '@mmgc/db';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { PLEDGING_REMINDERS_DEFAULT, addDays, custodyPhotoS3Key, pledgeWorkingDueDate, todayIST, type RateCardTerms } from '@mmgc/domain';
import { custodyConsistencyViolations, receiveHandover, startHandover } from '@mmgc/custody';
import { bookedLoan, importedLoan, setupPaymentsWorld, trialBalanceZero, type PaymentsWorld } from '@mmgc/lending/testing/payments-world';
import { ForbiddenError, newDeviceId, updateSetting, type Actor } from '@mmgc/platform';
import { makeStaff, type TestStaff } from '@mmgc/platform/testing';
import { decideStep, getRequest } from '@mmgc/workflow';
import {
  acceptPledgeGap, addInstitutionBranch, confirmPledgeOpening, listPledgeOpenings, pledgeOpeningLoanChoices, registerPledgeOpening, rejectPledgeOpening,
  signOffPledgeOpening, signPledgeOpeningDifferences, addIpmMemberAccount, applyIpmMemberChange, applyPledgeApproval, applyPledgeRelease, approveInstitution, cancelPledge,
  confirmPledgeInterestPayment, confirmPledgeMoney, confirmPledgeReceipt, confirmPledgeReleasePayment, confirmPledgeRenewal, createIpmMember, decideMarginCall,
  recordInstitutionNotice, recordPledgeInterestPayment, recordPledgeRenewal, resolvePledgeNotice, runPledgeDueWatch, setPledgeDuePlan, decideRateCard, getPledge, listPledges, pledgeFormOptions, proposeInstitution,
  proposePledge, proposeRateCard, raiseIpmMemberChange, recordPledgeReceipt, recordPledgeReleasePayment, releaseForClosing, requestPledgeRelease, runPledgeAccrual,
  setIpmMemberFiles, startPledgeCollection, startPledgeDelivery, verifyIpmMemberAccount, verifyIpmMemberKyc,
} from './index';

let t: TestDb;
let w: PaymentsWorld;
let banker: TestStaff; let compliance: TestStaff;
let memberId: string; let ibId: string;
const lots: { loanId: string; lotId: string }[] = [];
let pledgeId: string;
const today = todayIST();
const geo = { status: 'OK' as const, lat: 11.66, lng: 78.15, accuracyM: 10 };
const dev = (a: Actor) => ({ ...a, deviceId: newDeviceId() });
const ipmKey = (id: string) => `ipm-members/${id}/${randomUUID()}.pdf`;
const pledgeKey = (id: string) => `pledges/${id}/${randomUUID()}.jpg`;
const dbError = (re: RegExp) => ({ cause: { message: expect.stringMatching(re) } });
const openItems = async (kind: string) => (await t.db.select().from(actionItems).where(eq(actionItems.kind, kind))).filter((i) => !i.doneAt);

const terms: RateCardTerms = {
  valuation: { method: 'PER_GRAM_BY_PURITY', perGramPaise: { '916': '520000' } },
  minPerPledgePaise: '1000000', maxPerPledgePaise: '50000000', perPersonCapPaise: '200000000', tenuresDays: [90, 180],
  interest: { method: 'SIMPLE_DAILY_365', rateBpsPerYear: 900, minimumDays: 7 }, penalRateBpsPerYear: 200, otherChargesPaise: '50000',
  partRelease: false, earlyReleaseChargeBps: 0, latestPledgeTime: '15:30', latestReleaseTime: '15:00', refusedJewels: [], marginRule: null,
};

async function approveAll(requestId: string) {
  for (let i = 0; i < 3; i++) {
    const r = await getRequest(t.db, w.md.actor, requestId);
    if (r.status !== 'PENDING') return r;
    const who = r.assigneeRole === 'OH' ? w.oh : r.currentStep === 'SECOND_MD_APPROVAL' ? w.md2 : w.md;
    await decideStep(t.db, who.actor, { requestId, expectedVersion: r.version, decision: 'APPROVE' });
  }
  return getRequest(t.db, w.md.actor, requestId);
}

/** The lot goes from the counter to the Banker (a Stage 4 transfer), who carries it; the OH receives it at the institution. */
async function deliver(lotId: string) {
  const counter = dev({ ...w.ops.actor, roles: [...w.ops.actor.roles, 'APPRAISER' as const] });
  const [lot] = await t.db.select().from(goldLots).where(eq(goldLots.id, lotId));
  const weighed = (lot!.referenceGrossMg / 1000).toFixed(3);
  const tr = await startHandover(t.db, counter, { lotId, purpose: 'TRANSFER', to: { kind: 'STAFF', locationId: null, staffId: banker.id, role: null }, giverPhotoKeys: [], geo, jewelIds: null });
  const carrier = dev(banker.actor);
  await receiveHandover(t.db, carrier, { handoverId: tr.handoverId, weighedGrossGrams: weighed, photoKeys: [custodyPhotoS3Key(lotId, tr.handoverId, randomUUID(), 'image/jpeg')], geo });
  const h = await startPledgeDelivery(t.db, carrier, { pledgeId, lotId, receiverStaffId: w.oh.id, geo });
  return receiveHandover(t.db, dev(w.oh.actor), { handoverId: h.handoverId, weighedGrossGrams: weighed, photoKeys: [custodyPhotoS3Key(lotId, h.handoverId, randomUUID(), 'image/jpeg')], geo });
}

beforeAll(async () => {
  t = await createTestDb();
  w = await setupPaymentsWorld(t.db);
  [banker, compliance] = await Promise.all([
    makeStaff(t.db, { roles: ['BANKER'], name: 'Banker One' }), makeStaff(t.db, { roles: ['COMPLIANCE'], name: 'Compliance One' }),
  ]);
  for (let i = 0; i < 2; i++) {
    const { loanId } = await bookedLoan(t.db, w, { daysAgo: 40 });
    const [l] = await t.db.execute(sql`SELECT gold_lot_id FROM loans WHERE id = ${loanId}`).then((r) => r.rows as { gold_lot_id: string }[]);
    lots.push({ loanId, lotId: l!.gold_lot_id });
  }
  // An active IPM member (₹10 lakh, ₹5 lakh per institution) with a verified account; a bank with a card in force.
  await updateSetting(t.db, w.md.actor, 'custody.runnerLocation', { whenUnavailable: 'REFUSE' });
  await updateSetting(t.db, w.md.actor, 'ipm.approvals', { ohMaxPaise: '100000000', oneMdMaxPaise: '500000000', cutLimit: 'IMMEDIATE_BY_OH_OR_MD' });
  await updateSetting(t.db, w.md.actor, 'pledging.enabled', { enabled: true, allowedInstitutionTypes: ['BANK'], advisorNote: 'Advisor letter' });
  ({ memberId } = await createIpmMember(t.db, banker.actor, { fullName: 'Meena Raj', phone: '9876500001', branchId: w.branchId }));
  await setIpmMemberFiles(t.db, banker.actor, { memberId, kycFileKeys: [ipmKey(memberId)], agreementFileKey: ipmKey(memberId) });
  await verifyIpmMemberKyc(t.db, compliance.actor, { memberId });
  const ch = await raiseIpmMemberChange(t.db, banker.actor, {
    memberId, limits: { outstandingCapPaise: '100000000', perInstitutionCapPaise: '50000000' }, fee: { type: 'NONE' }, reason: 'New member',
  });
  await approveAll(ch.requestId);
  await applyIpmMemberChange(t.db, banker.actor, { requestId: ch.requestId });
  const { accountId } = await addIpmMemberAccount(t.db, banker.actor, {
    memberId, holderName: 'Meena Raj', accountNumber: '123456789012', ifsc: 'SBIN0001234', bankName: 'SBI', proofFileKey: ipmKey(memberId),
  });
  await verifyIpmMemberAccount(t.db, w.acc1.actor, { accountId });
  const { institutionId } = await proposeInstitution(t.db, banker.actor, { type: 'BANK', name: 'Sample Co-op Bank' });
  await approveInstitution(t.db, w.md.actor, { institutionId });
  ({ branchId: ibId } = await addInstitutionBranch(t.db, banker.actor, { institutionId, name: 'Main', town: 'Salem', contactPhone: '9876543210', mmgcBranchId: w.branchId }));
  const card = await proposeRateCard(t.db, banker.actor, { branchId: ibId, terms, effectiveFrom: today });
  await decideRateCard(t.db, w.md.actor, { rateCardId: card.rateCardId, decision: 'APPROVE' });
});
afterAll(async () => { await t.drop(); });

const proposal = () => ({ memberId, institutionBranchId: ibId, lotIds: lots.map((l) => l.lotId), amountPaise: '15000000', tenureDays: 90 });

describe('propose and approve (spec §2.3)', () => {
  it('refused until the pledge rules are set; then only within them', async () => {
    await expect(proposePledge(t.db, banker.actor, proposal())).rejects.toThrow(/approves pledges/);
    await updateSetting(t.db, w.md.actor, 'pledging.approvalLimits', {
      pledge: { ohMaxPaise: '20000000', oneMdMaxPaise: '50000000' }, release: { ohMaxPaise: '20000000', oneMdMaxPaise: '50000000' },
      closingRelease: 'OWN_APPROVAL', maxCustomersPerPledge: 10,
    });
    await expect(proposePledge(t.db, banker.actor, proposal())).rejects.toThrow(/consent/);
    await updateSetting(t.db, w.md.actor, 'pledging.consentRule', { customerLots: 'NEVER' });
    await expect(proposePledge(t.db, banker.actor, proposal())).rejects.toThrow(/own stock/i);
    await updateSetting(t.db, w.md.actor, 'pledging.consentRule', { customerLots: 'AGREEMENT_COVERS' });
    await expect(proposePledge(t.db, banker.actor, proposal())).rejects.toThrow(/against what they owe/);
    await updateSetting(t.db, w.md.actor, 'pledging.capVsCustomerDues', { mode: 'PERCENT_OF_OWED', percentBps: 5000 });
    await expect(proposePledge(t.db, banker.actor, proposal())).rejects.toThrow(/cap/);
    await updateSetting(t.db, w.md.actor, 'pledging.capVsCustomerDues', { mode: 'NEVER_MORE_THAN_OWED' });
    await expect(proposePledge(t.db, w.md.actor, proposal())).rejects.toBeInstanceOf(ForbiddenError);
    await expect(proposePledge(t.db, banker.actor, { ...proposal(), tenureDays: 30 })).rejects.toThrow(/90 \/ 180 days/);
    await expect(proposePledge(t.db, banker.actor, { ...proposal(), amountPaise: '60000000' })).rejects.toThrow(/maximum/);
    await expect(proposePledge(t.db, banker.actor, { ...proposal(), rateBpsPerYear: 1000 })).rejects.toThrow(/why the rate/);
  });

  it('a pledge of two customer lots: IPL-0001, a PLEDGE request about the pledge, at the OH (≤ ₹2 lakh); the DB keeps the terms', async () => {
    expect((await pledgeFormOptions(t.db, banker.actor)).lots.map((l) => l.id).sort()).toEqual(lots.map((l) => l.lotId).sort());
    const r = await proposePledge(t.db, banker.actor, proposal());
    pledgeId = r.pledgeId;
    expect(r.ref).toBe('IPL-0001');
    const [req] = await t.db.select().from(requests).where(eq(requests.id, r.requestId));
    expect(req).toMatchObject({ type: 'PLEDGE', subjectType: 'PLEDGE', subjectId: pledgeId, customerId: null, amountPaise: 15_000_000n, currentStep: 'OH_APPROVAL' });
    await expect(proposePledge(t.db, banker.actor, proposal())).rejects.toThrow(/already in a pledge/);
    await expect(t.db.execute(sql`UPDATE pledges SET amount_paise = 1 WHERE id = ${pledgeId}`)).rejects.toMatchObject(dbError(/never changes/));
    await expect(t.db.execute(sql`UPDATE pledges SET status = 'APPROVED' WHERE id = ${pledgeId}`)).rejects.toMatchObject(dbError(/completed PLEDGE request/));
    await expect(applyPledgeApproval(t.db, banker.actor, { pledgeId })).rejects.toThrow(/not approved/);
    await expect(cancelPledge(t.db, banker.actor, { pledgeId, reason: 'Changed mind' })).rejects.toThrow(/still open/);
    expect((await approveAll(r.requestId)).status).toBe('COMPLETED');
    await applyPledgeApproval(t.db, banker.actor, { pledgeId });
    expect(await openItems('funding.pledgeToDeliver')).toHaveLength(1);
  });
});

describe('delivery, receipt and money (spec §2.3)', () => {
  it('the gold goes out by hand-overs (carriers set first): PLEDGED_OUT at the institution; custody stays consistent', async () => {
    await expect(startPledgeDelivery(t.db, dev(banker.actor), { pledgeId, lotId: lots[0]!.lotId, receiverStaffId: w.oh.id, geo })).rejects.toThrow(/carries pledged gold/);
    await updateSetting(t.db, w.md.actor, 'pledging.carriers', { mode: 'TWO_STAFF', backInLockerBy: '17:30' });
    for (const l of lots) expect((await deliver(l.lotId)).status).toBe('RECEIVED');
    const out = await t.db.select().from(goldLots).where(sql`${goldLots.id} IN (${sql.join(lots.map((l) => sql`${l.lotId}`), sql`, `)})`);
    expect(out.map((l) => [l.status, l.location])).toEqual([['PLEDGED_OUT', 'INSTITUTION'], ['PLEDGED_OUT', 'INSTITUTION']]);
    expect(await custodyConsistencyViolations(t.db)).toEqual([]);
    expect((await t.db.select().from(pledges).where(eq(pledges.id, pledgeId)))[0]!.status).toBe('DELIVERING');
    expect(await openItems('funding.pledgeToDeliver')).toHaveLength(0);
    await expect(cancelPledge(t.db, banker.actor, { pledgeId, reason: 'Changed mind' })).rejects.toThrow(/release the pledge/);
  });

  it('the receipt: recorded by the Banker; a gap over 5 % waits for an MD; confirmed by Accounts (two people, DB too)', async () => {
    const base = {
      pledgeId, receiptFileKey: pledgeKey(pledgeId), institutionPledgeNo: 'CB/GL/0457', receiptDate: addDays(today, -31), receivedPaise: '14000000', rateBpsPerYear: 900,
      chargesPaise: '50000', dueDate: addDays(today, 59), institutionGrossGrams: '41.000', institutionNetGrams: '40.000', nameOnReceipt: 'Meena Raj',
    };
    await expect(recordPledgeReceipt(t.db, banker.actor, { ...base, receivedPaise: '16000000' })).rejects.toThrow(/More than the approved/);
    expect(await recordPledgeReceipt(t.db, banker.actor, base)).toMatchObject({ needsMd: true, weightDifferenceMg: 0 });
    await expect(confirmPledgeReceipt(t.db, w.acc1.actor, { pledgeId })).rejects.toThrow(/MD must first accept/);
    await recordPledgeReceipt(t.db, banker.actor, { ...base, receivedPaise: '15000000' });
    await expect(acceptPledgeGap(t.db, w.md.actor, { pledgeId, note: 'Fine' })).rejects.toThrow(/does not wait/);
    await expect(confirmPledgeReceipt(t.db, banker.actor, { pledgeId })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(t.db.execute(sql`UPDATE pledges SET receipt_confirmed_by = receipt_recorded_by WHERE id = ${pledgeId}`)).rejects.toThrow();
    await confirmPledgeReceipt(t.db, w.acc1.actor, { pledgeId });
    await expect(t.db.execute(sql`UPDATE pledges SET due_date = due_date + 1 WHERE id = ${pledgeId}`)).rejects.toMatchObject(dbError(/confirmed renewal/));
  });

  it('the money in waits for the CA\'s accounting choice; then Dr bank (net) + charges, Cr the pledge loan; ACTIVE; books balance', async () => {
    const money = { pledgeId, moneyInDate: addDays(today, -30), accountId: w.bankAccountId };
    await expect(confirmPledgeMoney(t.db, w.acc2.actor, money)).rejects.toThrow(/money comes in/);
    await updateSetting(t.db, w.md.actor, 'pledging.moneyRoute', { into: 'MMGC_BANK' });
    await expect(confirmPledgeMoney(t.db, w.acc2.actor, money)).rejects.toThrow(/CA/);
    await updateSetting(t.db, w.md.actor, 'pledging.accounting', { borrowedAs: 'LOAN_FROM_INSTITUTION' });
    await confirmPledgeMoney(t.db, w.acc2.actor, money);
    const [p] = await t.db.select().from(pledges).where(eq(pledges.id, pledgeId));
    expect(p).toMatchObject({ status: 'ACTIVE', moneyInDate: addDays(today, -30) });
    const bal = async (code: string) => (await t.db.execute(sql`SELECT coalesce(sum(CASE e.side WHEN 'CR' THEN e.amount_paise ELSE -e.amount_paise END), 0)::text AS b
      FROM ledger_entries e JOIN ledger_accounts a ON a.id = e.account_id WHERE a.code = ${code}`)).rows[0] as { b: string };
    expect((await bal('PLEDGE_LOAN:IPL-0001')).b).toBe('15000000');
    expect(await trialBalanceZero(t.db)).toBe(true);
    await expect(confirmPledgeMoney(t.db, w.acc2.actor, money)).rejects.toThrow(/not waiting/);
  });
});

describe('interest and release (spec §2.4, §2.5)', () => {
  it('daily accrual: 30 days at 9 % on ₹1,50,000 = ₹1,109.59; a replay the same day posts nothing', async () => {
    const r = await runPledgeAccrual(t.db, today);
    expect(r).toMatchObject({ pledges: 1, postedPaise: 110_959n });
    expect((await runPledgeAccrual(t.db, today)).postedPaise).toBe(0n);
    const evs = await t.db.select().from(pledgeEvents).where(eq(pledgeEvents.pledgeId, pledgeId));
    expect(evs.filter((e) => e.kind === 'INTEREST_ACCRUED').map((e) => [e.onDate, e.amountPaise, e.cumulativePaise])).toEqual([[today, 110_959n, 110_959n]]);
    await expect(t.db.execute(sql`DELETE FROM pledge_events WHERE pledge_id = ${pledgeId}`)).rejects.toMatchObject(dbError(/append-only/));
    expect((await getPledge(t.db, banker.actor, pledgeId))!.owedTodayPaise).toBe(110_959n);
    expect(await trialBalanceZero(t.db)).toBe(true);
  });

  it('a customer closing with OWN_APPROVAL asks the Banker to raise the release (the pledge stays ACTIVE)', async () => {
    await t.db.transaction((tx) => releaseForClosing(tx, { lotId: lots[0]!.lotId, loanId: lots[0]!.loanId, subHead: 'GRC 9001' }));
    expect(await openItems('funding.pledgeReleaseForClosing')).toHaveLength(1);
    expect((await t.db.select().from(pledges).where(eq(pledges.id, pledgeId)))[0]!.status).toBe('ACTIVE');
  });

  // ------------------------------------------------------------------------------------------------ Stage 7 · B2
  it('B2 due watch: reminders Banker / OH / MDs before the working due date, the plan, MDs while overdue (fixed now)', async () => {
    const [p] = await t.db.select().from(pledges).where(eq(pledges.id, pledgeId));
    const due = p!.dueDate!;
    const working = pledgeWorkingDueDate(due, new Set());
    const at = (d: string) => new Date(`${d}T06:00:00Z`);
    expect(await runPledgeDueWatch(t.db, at(addDays(working, -20)))).toMatchObject({ reminders: 0, overdue: 0 });
    expect((await runPledgeDueWatch(t.db, at(addDays(working, -10)))).reminders).toBe(1);
    expect((await runPledgeDueWatch(t.db, at(addDays(working, -2)))).reminders).toBe(2);
    expect((await runPledgeDueWatch(t.db, at(addDays(working, -2)))).reminders).toBe(0);
    expect((await openItems('funding.pledgeDueSoon')).map((i) => i.assigneeRole).sort()).toEqual(['BANKER', 'MD', 'OH']);
    expect(await openItems('funding.pledgeDuePlanNeeded')).toHaveLength(1);
    await expect(setPledgeDuePlan(t.db, w.md.actor, { pledgeId, plan: 'RENEW' })).rejects.toBeInstanceOf(ForbiddenError);
    await setPledgeDuePlan(t.db, banker.actor, { pledgeId, plan: 'RENEW', note: 'Customer still paying' });
    expect(await openItems('funding.pledgeDuePlanNeeded')).toHaveLength(0);
    expect((await runPledgeDueWatch(t.db, at(addDays(due, 1)))).overdue).toBe(1);
    expect(PLEDGING_REMINDERS_DEFAULT).toEqual({ bankerDays: 15, ohDays: 7, mdDays: 3, planDays: 15, marginCallDays: 3 });
  });

  it('B2 interest paid while running: two people; clears what is owed (no double accrual); the books balance', async () => {
    const pay = { pledgeId, paidOn: today, amountPaise: '50000', fromAccountId: w.bankAccountId, paymentRef: 'UTR-INT-1', slipFileKey: pledgeKey(pledgeId) };
    await expect(recordPledgeInterestPayment(t.db, w.acc1.actor, { ...pay, slipFileKey: pledgeKey(randomUUID()) })).rejects.toThrow(/slip/);
    await recordPledgeInterestPayment(t.db, w.acc1.actor, pay);
    await expect(recordPledgeInterestPayment(t.db, w.acc1.actor, pay)).rejects.toThrow(/already waiting/);
    await expect(confirmPledgeInterestPayment(t.db, w.acc1.actor, { pledgeId })).rejects.toThrow(/same/);
    await confirmPledgeInterestPayment(t.db, w.acc2.actor, { pledgeId });
    const [row] = await t.db.select().from(pledgeInterestPayments).where(eq(pledgeInterestPayments.pledgeId, pledgeId));
    expect(row).toMatchObject({ toPayablePaise: 50_000n, extraPaise: 0n });
    await expect(t.db.execute(sql`UPDATE pledge_interest_payments SET amount_paise = 1 WHERE id = ${row!.id}`)).rejects.toMatchObject(dbError(/only confirmed, once/));
    expect((await getPledge(t.db, banker.actor, pledgeId))!.owedTodayPaise).toBe(110_959n - 50_000n);
    expect((await runPledgeAccrual(t.db, today)).postedPaise).toBe(0n);
    expect(await trialBalanceZero(t.db)).toBe(true);
  });

  it('B2 renewal: same pledge, new due date only once Accounts confirms (DB too); the due items close', async () => {
    const [p] = await t.db.select().from(pledges).where(eq(pledges.id, pledgeId));
    const renewal = { pledgeId, newDueDate: addDays(p!.dueDate!, 90), newInstitutionPledgeNo: 'CB/GL/0457-R1', receiptFileKey: pledgeKey(pledgeId) };
    await expect(recordPledgeRenewal(t.db, banker.actor, { ...renewal, newDueDate: p!.dueDate! })).rejects.toThrow(/after the current/);
    await expect(t.db.execute(sql`UPDATE pledges SET due_date = due_date + 90 WHERE id = ${pledgeId}`)).rejects.toMatchObject(dbError(/confirmed renewal/));
    await recordPledgeRenewal(t.db, banker.actor, renewal);
    await expect(confirmPledgeRenewal(t.db, banker.actor, { pledgeId })).rejects.toBeInstanceOf(ForbiddenError);
    expect(await confirmPledgeRenewal(t.db, w.acc1.actor, { pledgeId })).toEqual({ dueDate: renewal.newDueDate });
    const [after] = await t.db.select().from(pledges).where(eq(pledges.id, pledgeId));
    expect(after).toMatchObject({ dueDate: renewal.newDueDate, institutionPledgeNo: 'CB/GL/0457-R1', duePlan: null, status: 'ACTIVE' });
    expect([...(await openItems('funding.pledgeDueSoon')), ...(await openItems('funding.pledgeOverdue'))]).toHaveLength(0);
  });

  it('B2 notices: a notice alerts the MDs; a margin call has a deadline (3 days or sooner), an MD chooses, the Banker closes it', async () => {
    const photo = pledgeKey(pledgeId);
    await recordInstitutionNotice(t.db, banker.actor, { kind: 'NOTICE', pledgeId, receivedOn: today, photoFileKey: photo, summary: 'Auction notice for overdue interest' });
    expect((await openItems('funding.pledgeNotice'))[0]).toMatchObject({ assigneeRole: 'MD' });
    const mc = await recordInstitutionNotice(t.db, banker.actor, {
      kind: 'MARGIN_CALL', pledgeId, receivedOn: today, photoFileKey: photo, summary: 'Gold price fell; top up', institutionDeadline: addDays(today, 7), shortfallPaise: '2000000',
      options: [{ option: 'PART_REPAY', costPaise: '2000000', note: null }, { option: 'ADD_GOLD', costPaise: '0', note: 'Own stock lot' }],
    });
    expect(mc.deadline).toBe(addDays(today, 3));
    await expect(resolvePledgeNotice(t.db, banker.actor, { noticeId: mc.noticeId, resolution: 'Paid' })).rejects.toThrow(/MD chooses/);
    await expect(decideMarginCall(t.db, banker.actor, { noticeId: mc.noticeId, option: 'PART_REPAY', reason: 'Cheapest' })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(decideMarginCall(t.db, w.md.actor, { noticeId: mc.noticeId, option: 'RELEASE', reason: 'x y z' })).rejects.toThrow(/listed/);
    await decideMarginCall(t.db, w.md.actor, { noticeId: mc.noticeId, option: 'PART_REPAY', reason: 'Cheapest today' });
    expect(await openItems('funding.pledgeMarginCallToResolve')).toHaveLength(1);
    await resolvePledgeNotice(t.db, banker.actor, { noticeId: mc.noticeId, resolution: 'Repaid ₹20,000 to the bank' });
    const rows = await t.db.select().from(pledgeNotices).where(eq(pledgeNotices.pledgeId, pledgeId));
    expect(rows.map((n) => [n.kind, n.status]).sort()).toEqual([['MARGIN_CALL', 'RESOLVED'], ['NOTICE', 'OPEN']]);
    await expect(t.db.execute(sql`UPDATE pledge_notices SET summary = 'x' WHERE id = ${mc.noticeId}`)).rejects.toMatchObject(dbError(/never changes/));
  });

  it('release: approved, paid by one person and confirmed by another (loan and interest payable cleared), gold back, RELEASED', async () => {
    const r = await requestPledgeRelease(t.db, banker.actor, { pledgeId, reason: 'Customer closing' });
    await expect(requestPledgeRelease(t.db, banker.actor, { pledgeId, reason: 'Again' })).rejects.toThrow(/already raised/);
    await approveAll(r.requestId);
    await applyPledgeRelease(t.db, banker.actor, { pledgeId });
    const carrier = dev(w.ops.actor);
    await expect(startPledgeCollection(t.db, dev(banker.actor), { pledgeId, lotId: lots[0]!.lotId, carrierStaffId: w.ops.id, geo })).rejects.toThrow(/release payment is confirmed/);
    const pay = { pledgeId, paidOn: today, interestPaise: '110959', fromAccountId: w.bankAccountId, paymentRef: 'UTR123456', slipFileKey: pledgeKey(pledgeId) };
    await recordPledgeReleasePayment(t.db, w.acc1.actor, pay);
    await expect(confirmPledgeReleasePayment(t.db, w.acc1.actor, { pledgeId })).rejects.toThrow(/same/);
    await confirmPledgeReleasePayment(t.db, w.acc2.actor, { pledgeId });
    expect((await runPledgeAccrual(t.db, addDays(today, 1))).postedPaise).toBe(0n);
    for (const l of lots) {
      const h = await startPledgeCollection(t.db, dev(banker.actor), { pledgeId, lotId: l.lotId, carrierStaffId: w.ops.id, geo });
      const [lot] = await t.db.select().from(goldLots).where(eq(goldLots.id, l.lotId));
      const got = await receiveHandover(t.db, carrier, {
        handoverId: h.handoverId, weighedGrossGrams: (lot!.referenceGrossMg / 1000).toFixed(3), photoKeys: [custodyPhotoS3Key(l.lotId, h.handoverId, randomUUID(), 'image/jpeg')], geo,
      });
      expect(got.status).toBe('RECEIVED');
    }
    const back = await t.db.select().from(goldLots).where(sql`${goldLots.id} IN (${sql.join(lots.map((l) => sql`${l.lotId}`), sql`, `)})`);
    expect(back.map((l) => [l.status, l.location, l.holderStaffId])).toEqual([['UNDER_LOAN', 'STAFF', w.ops.id], ['UNDER_LOAN', 'STAFF', w.ops.id]]);
    expect(await custodyConsistencyViolations(t.db)).toEqual([]);
    const [p] = await t.db.select().from(pledges).where(eq(pledges.id, pledgeId));
    expect(p!.status).toBe('RELEASED');
    expect((await t.db.select().from(pledgeLots).where(eq(pledgeLots.pledgeId, pledgeId))).every((l) => !l.open && l.returnedAt)).toBe(true);
    const owed = await t.db.execute(sql`SELECT a.code, coalesce(sum(CASE e.side WHEN 'CR' THEN e.amount_paise ELSE -e.amount_paise END), 0)::text AS b
      FROM ledger_entries e JOIN ledger_accounts a ON a.id = e.account_id WHERE a.code LIKE 'PLEDGE_%:IPL-0001' GROUP BY a.code ORDER BY a.code`);
    expect(owed.rows).toEqual([{ code: 'PLEDGE_INTEREST_PAYABLE:IPL-0001', b: '0' }, { code: 'PLEDGE_LOAN:IPL-0001', b: '0' }]);
    expect(await trialBalanceZero(t.db)).toBe(true);
    expect((await listPledges(t.db, w.md.actor)).map((x) => [x.ref, x.status])).toEqual([['IPL-0001', 'RELEASED']]);
    // B2: the gold is still with its carrier the next day → the OH is told, once per lot.
    expect((await runPledgeDueWatch(t.db, new Date(Date.now() + 86_400_000))).notBack).toBe(2);
    expect((await runPledgeDueWatch(t.db, new Date(Date.now() + 86_400_000))).notBack).toBe(0);
    void ledgerAccounts; void ledgerEntries;
  });
});

describe('B2b opening pledges (DV 7.356–7.360): running at go-live, listed, confirmed, differences signed, signed off', () => {
  it('three people; sign-off makes the pledge, the lots at the institution and the opening balances; it releases like any pledge', async () => {
    const loansIn = [await importedLoan(t.db, w), await importedLoan(t.db, w)];
    const choices = await pledgeOpeningLoanChoices(t.db, banker.actor);
    expect(loansIn.every((l) => choices.some((c) => c.id === l.loanId))).toBe(true);
    const openingId = randomUUID();
    const listing = {
      openingId, memberId, institutionBranchId: ibId, institutionPledgeNo: 'GL/2026/0042', receiptDate: addDays(today, -30), amountPaise: '50000000', rateBpsPerYear: 900,
      interestMethod: 'SIMPLE_DAILY_365' as const, minimumDays: 7, dueDate: addDays(today, 60), goLiveDate: addDays(today, -1), accruedPaise: '357534',
      statementFileKey: pledgeKey(openingId), lines: loansIn.map((l) => ({ loanId: l.loanId, grossMg: 52_000, netMg: 50_000 })), registerNote: null,
      differences: 'The old register said 9.5 %; the statement says 9 %.',
    };
    await expect(registerPledgeOpening(t.db, banker.actor, { ...listing, statementFileKey: pledgeKey(randomUUID()) })).rejects.toThrow(/statement again/);
    await registerPledgeOpening(t.db, banker.actor, listing);
    await expect(registerPledgeOpening(t.db, banker.actor, { ...listing, openingId: randomUUID(), statementFileKey: pledgeKey(randomUUID()) }))
      .rejects.toThrow(/statement again|another opening pledge/);
    expect((await pledgeOpeningLoanChoices(t.db, banker.actor)).some((c) => c.id === loansIn[0]!.loanId)).toBe(false);
    let [o] = await listPledgeOpenings(t.db, w.md.actor);
    expect(o).toMatchObject({ status: 'REGISTERED', institutionPledgeNo: 'GL/2026/0042', lines: [{ subHead: loansIn[0]!.subHead }, { subHead: loansIn[1]!.subHead }] });
    await expect(confirmPledgeOpening(t.db, banker.actor, { openingId, version: 1 })).rejects.toBeInstanceOf(ForbiddenError);
    await confirmPledgeOpening(t.db, w.acc1.actor, { openingId, version: 1 });
    expect((await openItems('funding.pledgeOpeningDifferences'))[0]).toMatchObject({ assigneeRole: 'OH' });
    await expect(signOffPledgeOpening(t.db, dev(w.md.actor), { openingId, version: 2 })).rejects.toThrow(/OH signs the differences/);
    await signPledgeOpeningDifferences(t.db, w.oh.actor, { openingId, version: 2 });
    await expect(t.db.execute(sql`UPDATE pledge_openings SET amount_paise = 1 WHERE id = ${openingId}`)).rejects.toMatchObject(dbError(/never changes/));
    await expect(t.db.execute(sql`INSERT INTO pledges (id, ref, branch_id, member_id, institution_branch_id, status, amount_paise, rate_bps_per_year, rate_source, rate_reason,
      interest_method, minimum_days, tenure_days, proposed_by, opening) SELECT ${randomUUID()}, 'IPL-9999', branch_id, member_id, institution_branch_id, 'ACTIVE', 1, 900, 'OVERRIDE',
      'xyz', 'SIMPLE_DAILY_365', 0, 30, registered_by, true FROM pledge_openings WHERE id = ${openingId}`)).rejects.toMatchObject(dbError(/sign-off|pledges_active/));
    const signed = await signOffPledgeOpening(t.db, dev(w.md.actor), { openingId, version: 3 });
    expect(signed.pledgeId).toBe(openingId);
    [o] = await listPledgeOpenings(t.db, w.md.actor);
    expect(o).toMatchObject({ status: 'SIGNED_OFF', pledgeRef: signed.ref, differencesSigned: true });
    const d = await getPledge(t.db, w.md.actor, openingId);
    expect(d!.pledge).toMatchObject({ status: 'ACTIVE', opening: true, institutionPledgeNo: 'GL/2026/0042', dueDate: addDays(today, 60) });
    const lotsIn = await t.db.select().from(pledgeLots).where(eq(pledgeLots.pledgeId, openingId));
    expect(lotsIn.map((l) => [l.opening, l.open, l.deliveryHandoverId, l.statusBefore])).toEqual([[true, true, null, 'UNDER_LOAN'], [true, true, null, 'UNDER_LOAN']]);
    const golds = await t.db.select().from(goldLots).where(sql`${goldLots.id} IN (${sql.join(lotsIn.map((l) => sql`${l.lotId}`), sql`, `)})`);
    expect(golds.map((g) => [g.status, g.location, g.referenceGrossMg])).toEqual([['PLEDGED_OUT', 'INSTITUTION', 52_000], ['PLEDGED_OUT', 'INSTITUTION', 52_000]]);
    const linked = await t.db.execute(sql`SELECT count(*)::int AS n FROM loans WHERE gold_lot_id IS NOT NULL AND id IN (${sql.join(loansIn.map((l) => sql`${l.loanId}`), sql`, `)})`);
    expect(linked.rows).toEqual([{ n: 2 }]);
    expect(await custodyConsistencyViolations(t.db)).toEqual([]);
    const bal = async () => (await t.db.execute(sql`SELECT a.code, coalesce(sum(CASE e.side WHEN 'CR' THEN e.amount_paise ELSE -e.amount_paise END), 0)::text AS b
      FROM ledger_entries e JOIN ledger_accounts a ON a.id = e.account_id WHERE a.code LIKE ${'PLEDGE_%:' + signed.ref} GROUP BY a.code ORDER BY a.code`)).rows;
    expect(await bal()).toEqual([{ code: `PLEDGE_INTEREST_PAYABLE:${signed.ref}`, b: '357534' }, { code: `PLEDGE_LOAN:${signed.ref}`, b: '50000000' }]);
    expect(await trialBalanceZero(t.db)).toBe(true);
    // The daily accrual carries on from the statement's figure (one more day's interest).
    expect((await runPledgeAccrual(t.db, today)).postedPaise).toBe(12_329n);
    // Released like any pledge: the gold comes back from the institution to its status before.
    const r = await requestPledgeRelease(t.db, banker.actor, { pledgeId: openingId, reason: 'Customer closing' });
    await approveAll(r.requestId);
    await applyPledgeRelease(t.db, banker.actor, { pledgeId: openingId });
    await recordPledgeReleasePayment(t.db, w.acc1.actor, { pledgeId: openingId, paidOn: today, interestPaise: '369863', fromAccountId: w.bankAccountId, paymentRef: 'UTR777', slipFileKey: pledgeKey(openingId) });
    await confirmPledgeReleasePayment(t.db, w.acc2.actor, { pledgeId: openingId });
    for (const l of lotsIn) {
      const h = await startPledgeCollection(t.db, dev(banker.actor), { pledgeId: openingId, lotId: l.lotId, carrierStaffId: w.ops.id, geo });
      await receiveHandover(t.db, dev(w.ops.actor), { handoverId: h.handoverId, weighedGrossGrams: '52.000', photoKeys: [custodyPhotoS3Key(l.lotId, h.handoverId, randomUUID(), 'image/jpeg')], geo });
    }
    expect((await getPledge(t.db, w.md.actor, openingId))!.pledge.status).toBe('RELEASED');
    expect(await bal()).toEqual([{ code: `PLEDGE_INTEREST_PAYABLE:${signed.ref}`, b: '0' }, { code: `PLEDGE_LOAN:${signed.ref}`, b: '0' }]);
    expect(await custodyConsistencyViolations(t.db)).toEqual([]);
    expect(await trialBalanceZero(t.db)).toBe(true);
  });

  it('a listing is rejected with a reason; its loans can be listed again', async () => {
    const l = await importedLoan(t.db, w);
    const openingId = randomUUID();
    await registerPledgeOpening(t.db, banker.actor, {
      openingId, memberId, institutionBranchId: ibId, institutionPledgeNo: 'GL/2026/0050', receiptDate: addDays(today, -10), amountPaise: '1000000', rateBpsPerYear: 900,
      interestMethod: 'SIMPLE_DAILY_365', minimumDays: 0, dueDate: addDays(today, 80), goLiveDate: today, accruedPaise: '0', statementFileKey: pledgeKey(openingId),
      lines: [{ loanId: l.loanId, grossMg: 10_000, netMg: 9_000 }], registerNote: null, differences: null,
    });
    await expect(rejectPledgeOpening(t.db, banker.actor, { openingId, version: 1, reason: 'Wrong number' })).rejects.toBeInstanceOf(ForbiddenError);
    await rejectPledgeOpening(t.db, w.acc1.actor, { openingId, version: 1, reason: 'Wrong pledge number' });
    expect((await pledgeOpeningLoanChoices(t.db, banker.actor)).some((c) => c.id === l.loanId)).toBe(true);
    expect(await openItems('funding.pledgeOpeningToConfirm')).toHaveLength(0);
  });
});
