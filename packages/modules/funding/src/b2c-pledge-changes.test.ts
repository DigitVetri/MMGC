// Stage 7 · B2c on a real database: a pledge's amount changed at a renewal (DV 7.130), part of its gold released while it
// runs on (DV 7.153), a complaint about a jewel that came back (DV 7.145) — each approved, paid / confirmed by two people,
// posted, interest running on the new amount from that day; then the rest released. The books balance throughout.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { actionItems, eq, goldLots, ipmMemberStatements, pledgeChanges, pledgeLots, pledges, sql } from '@mmgc/db';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { addDays, custodyPhotoS3Key, ipmStatementPeriod, todayIST, type RateCardTerms } from '@mmgc/domain';
import { custodyConsistencyViolations, receiveHandover, startHandover } from '@mmgc/custody';
import { bookedLoan, setupPaymentsWorld, trialBalanceZero, type PaymentsWorld } from '@mmgc/lending/testing/payments-world';
import { ForbiddenError, completeActionItemsByDedupeKey, createActionItem, newDeviceId, updateSetting, type Actor } from '@mmgc/platform';
import { makeStaff, type TestStaff } from '@mmgc/platform/testing';
import { decideStep, getRequest } from '@mmgc/workflow';
import {
  addInstitutionBranch, addIpmMemberAccount, applyIpmMemberChange, applyPledgeApproval, applyPledgePartRelease, applyPledgeRelease, approveInstitution,
  approvePledgeComplaintLetter, confirmPartReleasePayment, confirmPledgeMoney, confirmPledgeReceipt, confirmPledgeReleasePayment, confirmPledgeRenewal, createIpmMember,
  decideRateCard, getPledge, proposeInstitution, proposePledge, proposeRateCard, raiseIpmMemberChange, raisePledgeComplaint, recordPartReleasePayment, recordPledgeReceipt,
  recordPledgeReleasePayment, recordPledgeRenewal, requestPledgeAmountChange, requestPledgePartRelease, requestPledgeRelease, resolvePledgeComplaint, runPledgeAccrual,
  answerIpmStatement, dismissRecommendation, listIpmStatements, listRecommendations, planFunding, runOptimiserRefresh, markIpmStatementSent, pledgesDueTile, readPledgeReceipt, runIpmMemberStatements,
  sendPledgeComplaint, setIpmMemberFiles, startPledgeCollection, startPledgeDelivery, verifyIpmMemberAccount, verifyIpmMemberKyc,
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

const terms: RateCardTerms = {
  valuation: { method: 'PER_GRAM_BY_PURITY', perGramPaise: { '916': '520000' } },
  minPerPledgePaise: '1000000', maxPerPledgePaise: '50000000', perPersonCapPaise: '200000000', tenuresDays: [90, 180],
  interest: { method: 'SIMPLE_DAILY_365', rateBpsPerYear: 900, minimumDays: 7 }, penalRateBpsPerYear: 200, otherChargesPaise: '50000',
  partRelease: true, earlyReleaseChargeBps: 0, latestPledgeTime: '15:30', latestReleaseTime: '15:00', refusedJewels: [], marginRule: null,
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

const balances = async () => (await t.db.execute(sql`SELECT a.code, coalesce(sum(CASE e.side WHEN 'CR' THEN e.amount_paise ELSE -e.amount_paise END), 0)::text AS b
  FROM ledger_entries e JOIN ledger_accounts a ON a.id = e.account_id WHERE a.code LIKE 'PLEDGE_LOAN:%' GROUP BY a.code`)).rows;
async function collect(lotId: string) {
  const h = await startPledgeCollection(t.db, dev(banker.actor), { pledgeId, lotId, carrierStaffId: w.ops.id, geo });
  const [lot] = await t.db.select().from(goldLots).where(eq(goldLots.id, lotId));
  return receiveHandover(t.db, dev(w.ops.actor), {
    handoverId: h.handoverId, weighedGrossGrams: (lot!.referenceGrossMg / 1000).toFixed(3), photoKeys: [custodyPhotoS3Key(lotId, h.handoverId, randomUUID(), 'image/jpeg')], geo,
  });
}

describe('B2c: an active pledge of two lots', () => {
  it('set up: proposed, approved, delivered, receipt and money confirmed (₹1,50,000 at 9 %, money in 30 days ago)', async () => {
    await updateSetting(t.db, w.md.actor, 'pledging.approvalLimits', {
      pledge: { ohMaxPaise: '20000000', oneMdMaxPaise: '50000000' }, release: { ohMaxPaise: '20000000', oneMdMaxPaise: '50000000' }, closingRelease: 'OWN_APPROVAL', maxCustomersPerPledge: 10,
    });
    await updateSetting(t.db, w.md.actor, 'pledging.consentRule', { customerLots: 'AGREEMENT_COVERS' });
    await updateSetting(t.db, w.md.actor, 'pledging.capVsCustomerDues', { mode: 'NEVER_MORE_THAN_OWED' });
    await updateSetting(t.db, w.md.actor, 'pledging.carriers', { mode: 'TWO_STAFF', backInLockerBy: '17:30' });
    await updateSetting(t.db, w.md.actor, 'pledging.moneyRoute', { into: 'MMGC_BANK' });
    await updateSetting(t.db, w.md.actor, 'pledging.accounting', { borrowedAs: 'LOAN_FROM_INSTITUTION' });
    const r = await proposePledge(t.db, banker.actor, { memberId, institutionBranchId: ibId, lotIds: lots.map((l) => l.lotId), amountPaise: '15000000', tenureDays: 90 });
    pledgeId = r.pledgeId;
    await approveAll(r.requestId);
    await applyPledgeApproval(t.db, banker.actor, { pledgeId });
    for (const l of lots) await deliver(l.lotId);
    const out = await t.db.select().from(goldLots).where(sql`${goldLots.id} IN (${sql.join(lots.map((l) => sql`${l.lotId}`), sql`, `)})`);
    const g = (n: number) => (n / 1000).toFixed(3);
    await recordPledgeReceipt(t.db, banker.actor, {
      pledgeId, receiptFileKey: pledgeKey(pledgeId), institutionPledgeNo: 'CB/GL/0900', receiptDate: addDays(today, -31), receivedPaise: '15000000', rateBpsPerYear: 900,
      chargesPaise: '0', dueDate: addDays(today, 59), institutionGrossGrams: g(out.reduce((s, l) => s + l.referenceGrossMg, 0)),
      institutionNetGrams: g(out.reduce((s, l) => s + l.referenceNetMg, 0)), nameOnReceipt: 'Meena Raj',
    });
    await confirmPledgeReceipt(t.db, w.acc1.actor, { pledgeId });
    await confirmPledgeMoney(t.db, w.acc2.actor, { pledgeId, moneyInDate: addDays(today, -30), accountId: w.bankAccountId });
    expect((await getPledge(t.db, w.md.actor, pledgeId))!.pledge.status).toBe('ACTIVE');
  });

  it('DV 7.130 amount change at renewal: approved first; carried by the renewal; Accounts confirms the money (posted); interest runs on the new amount', async () => {
    const ch = await requestPledgeAmountChange(t.db, banker.actor, { pledgeId, newPrincipalPaise: '17000000', reason: 'Borrow ₹20,000 more at renewal' });
    await expect(requestPledgeAmountChange(t.db, banker.actor, { pledgeId, newPrincipalPaise: '16000000', reason: 'Again' })).rejects.toThrow(/open/);
    const renewal = { pledgeId, newDueDate: addDays(today, 150), receiptFileKey: pledgeKey(pledgeId), changeId: ch.changeId };
    await expect(recordPledgeRenewal(t.db, banker.actor, renewal)).rejects.toThrow(/not approved/);
    await approveAll(ch.requestId);
    await recordPledgeRenewal(t.db, banker.actor, renewal);
    await expect(confirmPledgeRenewal(t.db, w.acc1.actor, { pledgeId })).rejects.toThrow(/money moved/);
    await confirmPledgeRenewal(t.db, w.acc1.actor, { pledgeId, moneyDate: today, accountId: w.bankAccountId, paymentRef: 'UTR900' });
    const [c] = await t.db.select().from(pledgeChanges).where(eq(pledgeChanges.id, ch.changeId));
    expect(c).toMatchObject({ kind: 'AMOUNT_CHANGE', effectiveDate: today, carriedInterestPaise: 110_959n });
    expect(await balances()).toEqual([{ code: 'PLEDGE_LOAN:IPL-0001', b: '17000000' }]);
    expect((await getPledge(t.db, w.md.actor, pledgeId))!.principalPaise).toBe(17_000_000n);
    // One more day on ₹1,70,000 at 9 % = ₹41.92.
    expect((await runPledgeAccrual(t.db, addDays(today, 1))).postedPaise).toBe(4_192n);
    await expect(t.db.execute(sql`UPDATE pledge_changes SET new_principal_paise = 1 WHERE id = ${ch.changeId}`)).rejects.toMatchObject(dbError(/only moves forward/));
    expect(await trialBalanceZero(t.db)).toBe(true);
  });

  it('DV 7.153 part release: one customer\'s gold back while the pledge runs on the smaller amount (two people pay / confirm)', async () => {
    await expect(requestPledgePartRelease(t.db, banker.actor, { pledgeId, lotIds: lots.map((l) => l.lotId), repayPaise: '7000000', reason: 'Customer closing' })).rejects.toThrow(/all the gold/);
    const pr = await requestPledgePartRelease(t.db, banker.actor, { pledgeId, lotIds: [lots[1]!.lotId], repayPaise: '7000000', reason: 'Customer closing' });
    const pay = { changeId: pr.changeId, paidOn: today, accountId: w.bankAccountId, paymentRef: 'UTR901', slipFileKey: pledgeKey(pledgeId) };
    await expect(recordPartReleasePayment(t.db, w.acc1.actor, pay)).rejects.toThrow(/not approved/);
    await approveAll(pr.requestId);
    await applyPledgePartRelease(t.db, banker.actor, { changeId: pr.changeId });
    await recordPartReleasePayment(t.db, w.acc1.actor, pay);
    await expect(confirmPartReleasePayment(t.db, w.acc1.actor, { changeId: pr.changeId })).rejects.toThrow(/same/);
    await expect(startPledgeCollection(t.db, dev(banker.actor), { pledgeId, lotId: lots[1]!.lotId, carrierStaffId: w.ops.id, geo })).rejects.toThrow(/release payment/);
    await confirmPartReleasePayment(t.db, w.acc2.actor, { changeId: pr.changeId });
    expect(await balances()).toEqual([{ code: 'PLEDGE_LOAN:IPL-0001', b: '10000000' }]);
    await expect(startPledgeCollection(t.db, dev(banker.actor), { pledgeId, lotId: lots[0]!.lotId, carrierStaffId: w.ops.id, geo })).rejects.toThrow(/release payment/);
    expect((await collect(lots[1]!.lotId)).status).toBe('RECEIVED');
    const [lot1] = await t.db.select().from(goldLots).where(eq(goldLots.id, lots[1]!.lotId));
    expect([lot1!.status, lot1!.location]).toEqual(['UNDER_LOAN', 'STAFF']);
    const pls = await t.db.select().from(pledgeLots).where(eq(pledgeLots.pledgeId, pledgeId));
    expect(pls.map((l) => [l.lotId === lots[1]!.lotId, l.open]).sort()).toEqual([[false, true], [true, false]]);
    expect((await t.db.select().from(pledges).where(eq(pledges.id, pledgeId)))[0]!.status).toBe('ACTIVE');
    expect(await custodyConsistencyViolations(t.db)).toEqual([]);
    expect(await trialBalanceZero(t.db)).toBe(true);
    expect((await t.db.select().from(actionItems).where(eq(actionItems.kind, 'funding.pledgeGoldToCollect'))).every((i) => i.doneAt)).toBe(true);
  });

  it('DV 7.145 a jewel missing on return: the lot is frozen; letter approved by an MD (not the Banker), sent, resolved', async () => {
    await expect(raisePledgeComplaint(t.db, banker.actor, { pledgeId, lotId: lots[0]!.lotId, kind: 'MISSING', description: 'One ring', letterText: 'Dear Sir, one ring is missing.' }))
      .rejects.toThrow(/came back/);
    const { complaintId } = await raisePledgeComplaint(t.db, banker.actor, {
      pledgeId, lotId: lots[1]!.lotId, kind: 'MISSING', description: 'One ring (2.1 g) not in the packet', letterText: 'Dear Sir, one ring of 2.1 g is missing from packet CB/GL/0900.',
    });
    expect((await t.db.select().from(goldLots).where(eq(goldLots.id, lots[1]!.lotId)))[0]!.frozen).toBe(true);
    const items = (await t.db.select().from(actionItems).where(sql`${actionItems.kind} IN ('funding.pledgeComplaint', 'funding.pledgeComplaintLetter')`)).map((i) => i.assigneeRole).sort();
    expect(items).toEqual(['MD', 'OH']);
    await expect(sendPledgeComplaint(t.db, banker.actor, { complaintId, sentOn: today })).rejects.toThrow(/approved/);
    await expect(approvePledgeComplaintLetter(t.db, banker.actor, { complaintId })).rejects.toBeInstanceOf(ForbiddenError);
    await approvePledgeComplaintLetter(t.db, w.md.actor, { complaintId });
    await sendPledgeComplaint(t.db, banker.actor, { complaintId, sentOn: today });
    await resolvePledgeComplaint(t.db, w.md.actor, { complaintId, resolution: 'The bank found the ring and returned it' });
    await expect(t.db.execute(sql`UPDATE pledge_complaints SET description = 'x' WHERE id = ${complaintId}`)).rejects.toMatchObject(dbError(/only moves forward/));
    expect((await getPledge(t.db, w.md.actor, pledgeId))!.complaints.map((c) => c.status)).toEqual(['RESOLVED']);
  });

  it('B2d tile: borrowed now, interest owed, what falls due within 7 / 30 days', async () => {
    const tile = await pledgesDueTile(t.db, w.md.actor, today);
    expect(tile).toMatchObject({ count: 1, borrowedPaise: 10_000_000n, overdue: { count: 0 }, within7: { count: 0 } });
    expect(tile.interestOwedPaise).toBeGreaterThan(0n);
    expect((await pledgesDueTile(t.db, w.md.actor, addDays(today, 140))).overdue).toEqual({ count: 0, paise: 0n });
    expect((await pledgesDueTile(t.db, w.md.actor, addDays(today, 151))).overdue).toEqual({ count: 1, paise: 10_000_000n });
    await expect(pledgesDueTile(t.db, w.ops.actor, today)).rejects.toBeInstanceOf(ForbiddenError);
  });

  it('B2d AI read (DV 7.104): off until an MD turns it on; suggestions only, cleaned; another pledge\'s file refused', async () => {
    const objects = new Map<string, Uint8Array>();
    const s3 = { send: async (cmd: { constructor: { name: string }; input: { Key: string } }) => {
      const o = objects.get(cmd.input.Key);
      if (!o) throw Object.assign(new Error('NoSuchKey'), { name: 'NoSuchKey' });
      return { Body: { transformToByteArray: async () => o, async *[Symbol.asyncIterator]() { yield o; } } };
    } } as never;
    const key = pledgeKey(pledgeId);
    objects.set(key, new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]));
    const seen: string[] = [];
    const ai = { extractDocument: async (input: { purpose: string }) => {
      seen.push(input.purpose);
      return { fields: {
        pledgeNo: { value: ' CB/GL/0900 ', confidence: 0.97 }, receiptDate: { value: '2026-11-02', confidence: 0.9 }, dueDate: { value: '02/03/2027', confidence: 0.6 },
        amountRupees: { value: '₹1,50,000', confidence: 0.95 }, ratePercentPerYear: { value: '9 %', confidence: 0.8 }, chargesRupees: { value: null, confidence: 0 },
        grossWeightGrams: { value: '41.2 g', confidence: 0.9 }, netWeightGrams: { value: '40', confidence: 0.9 }, nameOnReceipt: { value: 'Meena Raj', confidence: 0.99 },
      } };
    } };
    await expect(readPledgeReceipt(t.db, s3, banker.actor, { pledgeId, fileKey: key }, ai)).rejects.toThrow(/off/);
    await updateSetting(t.db, w.md.actor, 'pledging.operations', { memberStatement: 'MONTHLY', aiReadReceipts: true });
    await expect(readPledgeReceipt(t.db, s3, banker.actor, { pledgeId, fileKey: key }, null)).rejects.toThrow(/not set up/);
    await expect(readPledgeReceipt(t.db, s3, banker.actor, { pledgeId, fileKey: pledgeKey(randomUUID()) }, ai)).rejects.toThrow(/not found/);
    await expect(readPledgeReceipt(t.db, s3, w.acc1.actor, { pledgeId, fileKey: key }, ai)).rejects.toBeInstanceOf(ForbiddenError);
    const r = await readPledgeReceipt(t.db, s3, banker.actor, { pledgeId, fileKey: key }, ai);
    expect(seen).toEqual(['PLEDGE_RECEIPT']);
    expect(r).toMatchObject({
      institutionPledgeNo: { value: 'CB/GL/0900' }, receiptDate: { value: '2026-11-02' }, dueDate: { value: null, confidence: 0 }, received: { value: '150000.00' },
      ratePct: { value: '9.00', confidence: 0.8 }, charges: { value: null }, grossGrams: { value: '41.200' }, netGrams: { value: '40.000' }, valuation: { value: null },
    });
  });

  it('B2d member statement (DV 7.037 / 7.039): one per member per month; sent; signed back or disputed (MD told); a snapshot', async () => {
    const asOf = addDays(today, 40);
    const period = ipmStatementPeriod(asOf, 'MONTHLY')!;
    expect((await runIpmMemberStatements(t.db, asOf)).statements).toBe(1);
    expect((await runIpmMemberStatements(t.db, asOf)).statements).toBe(0);
    const [st] = await listIpmStatements(t.db, banker.actor, memberId);
    expect(st).toMatchObject({ periodFrom: period.from, periodTo: period.to, status: 'TO_SEND', totalPaise: 10_000_000n });
    expect(st!.lines).toEqual([expect.objectContaining({ ref: 'IPL-0001', institutionPledgeNo: 'CB/GL/0900', principalPaise: '10000000', status: 'OPEN' })]);
    await expect(answerIpmStatement(t.db, banker.actor, { statementId: st!.id, outcome: 'DISPUTED', note: 'Not mine' })).rejects.toThrow(/Send the statement/);
    await markIpmStatementSent(t.db, banker.actor, { statementId: st!.id });
    await expect(markIpmStatementSent(t.db, banker.actor, { statementId: st!.id })).rejects.toThrow(/already sent/);
    await expect(answerIpmStatement(t.db, banker.actor, { statementId: st!.id, outcome: 'CONFIRMED', signedFileKey: `ipm-members/${randomUUID()}/${randomUUID()}.pdf` })).rejects.toThrow(/signed copy/);
    await answerIpmStatement(t.db, banker.actor, { statementId: st!.id, outcome: 'DISPUTED', note: 'The member does not recognise CB/GL/0900' });
    const md = await t.db.select().from(actionItems).where(eq(actionItems.kind, 'funding.ipmStatementDisputed'));
    expect(md.map((i) => [i.assigneeRole, i.doneAt])).toEqual([['MD', null]]);
    await expect(t.db.execute(sql`UPDATE ipm_member_statements SET total_paise = 1 WHERE id = ${st!.id}`)).rejects.toMatchObject(dbError(/only moves forward/));
    await expect(t.db.execute(sql`DELETE FROM ipm_member_statements WHERE id = ${st!.id}`)).rejects.toMatchObject(dbError(/never deleted/));
    // The next month: signed back with the copy.
    expect((await runIpmMemberStatements(t.db, addDays(asOf, 31))).statements).toBe(1);
    const next = (await listIpmStatements(t.db, banker.actor, memberId))[0]!;
    await markIpmStatementSent(t.db, banker.actor, { statementId: next.id });
    await answerIpmStatement(t.db, banker.actor, { statementId: next.id, outcome: 'CONFIRMED', signedFileKey: `ipm-members/${memberId}/${randomUUID()}.pdf` });
    expect((await t.db.select().from(ipmMemberStatements).where(eq(ipmMemberStatements.id, next.id)))[0]!.status).toBe('CONFIRMED');
    await updateSetting(t.db, w.md.actor, 'pledging.operations', { memberStatement: 'OFF', aiReadReceipts: true });
    expect((await runIpmMemberStatements(t.db, addDays(asOf, 62))).period).toBeNull();
  });

  it('C optimiser: a plan or the rules that block it (never a pledge); morning refresh, dismissed with a reason, not raised again', async () => {
    await expect(planFunding(t.db, w.acc1.actor, { shortfallPaise: '100000', neededDays: 30 })).rejects.toBeInstanceOf(ForbiddenError);
    const huge = await planFunding(t.db, banker.actor, { shortfallPaise: '999999999999', neededDays: 30 });
    expect(huge.ok).toBe(false);
    if (!huge.ok) expect(huge.blockedBy.length).toBeGreaterThan(0);
    const before = await t.db.select({ n: sql<number>`count(*)::int` }).from(pledges);
    await planFunding(t.db, banker.actor, { shortfallPaise: '1000000', neededDays: 45 });
    expect(await t.db.select({ n: sql<number>`count(*)::int` }).from(pledges)).toEqual(before);

    // The reserve not set: no early release from spare money (IPL-0001 is not for a closing).
    expect(await runOptimiserRefresh(t.db, today)).toMatchObject({ added: 0, spareCashPaise: null });
    // Reserve ₹0 and any saving: ₹1,00,000 at 9 % = ₹750 a month — recommended once.
    await updateSetting(t.db, w.md.actor, 'optimiser.rules', { bufferBps: 1000, unknownValuationBps: 7000, closingSoonDays: 30, plansShown: 3, minMonthlySavingPaise: '0', suggestMoves: true, keepInBankPaise: '0' });
    // The bank holds ₹1,00,000: less than the loan plus its interest — the money does not reach.
    expect(await runOptimiserRefresh(t.db, today)).toMatchObject({ added: 0, spareCashPaise: 10_000_000n });
    // A customer closing waits for this gold (DV 7.152): recommended first, the money coming from the closing.
    await createActionItem(t.db, { kind: 'funding.pledgeReleaseForClosing', assigneeRole: 'BANKER', branchId: w.branchId, entityType: 'pledge', entityId: pledgeId, href: '/', params: { ref: 'IPL-0001' }, dedupeKey: `funding.pledgeReleaseForClosing:${pledgeId}` });
    expect((await runOptimiserRefresh(t.db, today)).added).toBe(1);
    expect((await runOptimiserRefresh(t.db, today)).added).toBe(0);
    const list = await listRecommendations(t.db, w.md.actor);
    expect(list.open.map((x) => [x.kind, x.ref, x.monthlySavingPaise])).toEqual([['CLOSING_RELEASE', 'IPL-0001', 75_000n]]);
    expect((await t.db.select().from(actionItems).where(eq(actionItems.kind, 'funding.optimiserRecommendations'))).map((i) => i.assigneeRole)).toEqual(['BANKER']);
    await expect(dismissRecommendation(t.db, w.acc1.actor, { recommendationId: list.open[0]!.id, reason: 'Keep cash' })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(dismissRecommendation(t.db, banker.actor, { recommendationId: list.open[0]!.id, reason: '' })).rejects.toThrow(/correct/);
    await dismissRecommendation(t.db, banker.actor, { recommendationId: list.open[0]!.id, reason: 'Cash kept for the Pongal rush' });
    expect(await listRecommendations(t.db, w.md.actor)).toMatchObject({ open: [], lostMonthlyPaise: 75_000n });
    expect((await runOptimiserRefresh(t.db, today)).added).toBe(0);
    await expect(t.db.execute(sql`UPDATE optimiser_recommendations SET monthly_saving_paise = 1`)).rejects.toMatchObject(dbError(/only an open/));
    await completeActionItemsByDedupeKey(t.db, `funding.pledgeReleaseForClosing:${pledgeId}`);
    await updateSetting(t.db, w.md.actor, 'optimiser.rules', { bufferBps: 1000, unknownValuationBps: 7000, closingSoonDays: 30, plansShown: 3, minMonthlySavingPaise: '500000', suggestMoves: true, keepInBankPaise: null });
  });

  it('the rest released: the request carries what is borrowed now (₹1,00,000); gold back; loan and interest cleared', async () => {
    const r = await requestPledgeRelease(t.db, banker.actor, { pledgeId, reason: 'Close the pledge' });
    const req = await getRequest(t.db, w.md.actor, r.requestId);
    expect(req.amountPaise).toBe(10_000_000n);
    await approveAll(r.requestId);
    await applyPledgeRelease(t.db, banker.actor, { pledgeId });
    await recordPledgeReleasePayment(t.db, w.acc1.actor, { pledgeId, paidOn: today, interestPaise: '120000', fromAccountId: w.bankAccountId, paymentRef: 'UTR902', slipFileKey: pledgeKey(pledgeId) });
    await confirmPledgeReleasePayment(t.db, w.acc2.actor, { pledgeId });
    expect((await collect(lots[0]!.lotId)).status).toBe('RECEIVED');
    expect((await t.db.select().from(pledges).where(eq(pledges.id, pledgeId)))[0]!.status).toBe('RELEASED');
    expect(await balances()).toEqual([{ code: 'PLEDGE_LOAN:IPL-0001', b: '0' }]);
    expect(await custodyConsistencyViolations(t.db)).toEqual([]);
    expect(await trialBalanceZero(t.db)).toBe(true);
  });
});
