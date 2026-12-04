// Stage 7 · D2 on a real database: an investor payout run — refused until the TDS rule and the payout approval are set;
// due lines taken up to a date, held with the reason (TDS profile not set, an open hold), TDS worked out per line; an MD
// approves the run; one Accounts person records each transfer, another confirms it (INVESTOR_PAYOUT posted: interest
// expense, TDS payable, bank); a wrong one goes back to be paid; a payout taken out goes back to due; the run completes;
// the next run re-takes what was held or taken out; a run is cancelled; the DB keeps amounts and TDS frozen.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { actionItems, and, eq, investmentScheduleLines, investorPayoutRuns, investorPayouts, ledgerAccounts, ledgerEntries, requests, sql } from '@mmgc/db';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { addDays, todayIST, type InvestmentTerms } from '@mmgc/domain';
import { ensureAccount } from '@mmgc/ledger';
import { ForbiddenError, TwoPersonViolation, updateSetting } from '@mmgc/platform';
import { makeStaff, seedBranch, type TestStaff } from '@mmgc/platform/testing';
import { decideStep, getRequest } from '@mmgc/workflow';
import {
  addInvestorAccount, cancelInvestorPayout, cancelPayoutRun, confirmInvestment, confirmInvestorPayment, createInvestor, getPayoutRun, listPayoutRuns,
  placeInvestorHold, preparePayoutRun, recordInvestment, recordInvestorPayment, rejectInvestorPayment, setInvestorFiles, setInvestorTds, verifyInvestorAccount,
  verifyInvestorKyc,
} from './index';

let t: TestDb;
let inv: TestStaff; let compliance: TestStaff; let acc: TestStaff; let acc2: TestStaff; let md: TestStaff;
let branchId: string; let bankId: string;
const ids: Record<'a' | 'b' | 'c', string> = { a: '', b: '', c: '' };
const today = todayIST();
const key = (id: string) => `investors/${id}/${randomUUID()}.pdf`;
const dbError = (re: RegExp) => ({ cause: { message: expect.stringMatching(re) } });
const openItems = async (kind: string) => (await t.db.select().from(actionItems).where(eq(actionItems.kind, kind))).filter((i) => !i.doneAt);

const TERMS: InvestmentTerms = {
  method: 'DAILY_365', leapYear366: false, interestFrom: 'MONEY_DAY', frequencies: ['MONTHLY'], compounding: 'NONE',
  payoutDay: 'OWN_DATE', fixedDay: null, firstPeriod: 'PRO_RATA', lastPeriod: 'PRO_RATA', rounding: 'NEAREST_RUPEE', tenureMonths: [12],
  minAmountPaise: '10000000', maxAmountPaise: '1000000000', lockInMonths: 6,
};
const TDS = {
  mode: 'PER_INVESTOR', section: '194A', rateBps: 1000, formRates: {}, thresholdPaise: '0', seniorThresholdPaise: null, countPer: 'INVESTOR',
  onCrossing: 'FROM_CROSSING', noPan: 'BLOCK', noPanRateBps: null, inoperativePan: 'HOLD', form15WarnAbovePaise: null, rounding: 'NEAREST_RUPEE',
} as const;

async function investor(tag: 'a' | 'b' | 'c', pan: string, phone: string) {
  const { investorId } = await createInvestor(t.db, inv.actor, { fullName: `Investor ${tag.toUpperCase()}`, phone, branchId, relation: 'RELATIVE', form: 'INDIVIDUAL', dateOfBirth: '1975-01-01', pan, nomineeName: 'Nominee', nomineeRelation: 'Son', nomineePhone: `98765111${phone.slice(-2)}` });
  await setInvestorFiles(t.db, inv.actor, { investorId, kycFileKeys: [key(investorId)] });
  await verifyInvestorKyc(t.db, compliance.actor, { investorId });
  const { accountId } = await addInvestorAccount(t.db, inv.actor, { investorId, holderName: `Investor ${tag}`, accountNumber: `1234567890${phone.slice(-2)}`, ifsc: 'SBIN0001234', bankName: 'SBI', proofKind: 'TEST_TRANSFER', proofFileKey: key(investorId) });
  await verifyInvestorAccount(t.db, acc.actor, { accountId });
  const r = await recordInvestment(t.db, inv.actor, {
    investorId, amountPaise: '50000000', rateBpsPerYear: 1100, tenureMonths: 12, frequency: 'MONTHLY', mode: 'BANK', intoAccountId: bankId,
    paymentRef: `NEFT-${tag}-001`, claimedDate: addDays(today, -101), receiptDate: addDays(today, -101),
  });
  await confirmInvestment(t.db, acc.actor, { investmentId: r.investmentId, moneyDate: addDays(today, -100) });
  ids[tag] = investorId;
}

beforeAll(async () => {
  t = await createTestDb();
  branchId = (await seedBranch(t.db)).id;
  [inv, compliance, acc, acc2, md] = await Promise.all([
    makeStaff(t.db, { roles: ['INVESTMENT'], name: 'Investment One' }), makeStaff(t.db, { roles: ['COMPLIANCE'], name: 'Compliance One' }),
    makeStaff(t.db, { roles: ['ACCOUNTS'], name: 'Accounts One' }), makeStaff(t.db, { roles: ['ACCOUNTS'], name: 'Accounts Two' }),
    makeStaff(t.db, { roles: ['MD'], name: 'MD One' }),
  ]);
  bankId = (await ensureAccount(t.db, { code: 'BANK:INV-D2', name: 'MMGC current account', type: 'ASSET', kind: 'BANK', bankName: 'Sample Bank', bankAccountLast4: '4321' })).id;
  await updateSetting(t.db, md.actor, 'investors.eligibility', { relations: ['RELATIVE'], forms: ['INDIVIDUAL'] });
  await updateSetting(t.db, md.actor, 'investments.terms', TERMS);
  await updateSetting(t.db, md.actor, 'investments.rates', { mode: 'CARD', seniorExtraBps: 0, card: [{ minAmountPaise: '0', minMonths: 12, rateBpsPerYear: 1100 }] });
  await updateSetting(t.db, md.actor, 'investments.approvalLimits', { mdApproval: 'ABOVE', abovePaise: '900000000' });
  await investor('a', 'AAAPA1111A', '9876500001');
  await investor('b', 'BBBPB2222B', '9876500002');
  await investor('c', 'CCCPC3333C', '9876500003');
  for (const tag of ['a', 'c'] as const) await setInvestorTds(t.db, acc.actor, { investorId: ids[tag], panStatus: 'VALID', rateBps: 1000, form15Fy: null, form15FileKey: null, lowerCert: null });
  await placeInvestorHold(t.db, inv.actor, { investorId: ids.c, kind: 'DISPUTE', note: 'Disputes the rate' });
});
afterAll(async () => { await t.drop(); });

describe('investor payout runs (PDF §7.7; DV 7.210–7.216)', () => {
  let runId: string;

  it('refused until the TDS rule and the payout approval are set; Investment cannot prepare one', async () => {
    await expect(preparePayoutRun(t.db, inv.actor, { branchId, upTo: today })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(preparePayoutRun(t.db, acc.actor, { branchId, upTo: today })).rejects.toThrow(/TDS/);
    await updateSetting(t.db, md.actor, 'tds.investor', TDS);
    await expect(preparePayoutRun(t.db, acc.actor, { branchId, upTo: today })).rejects.toThrow(/approves investor payouts/);
    await updateSetting(t.db, md.actor, 'investments.payoutApproval', { mode: 'MD_RUN', abovePaise: null });
    await expect(preparePayoutRun(t.db, acc.actor, { branchId, upTo: addDays(today, -95) })).rejects.toThrow(/No payout is due/);
  });

  it('takes the due lines; B held (TDS not set), C held (open hold); A paid net of 10 % TDS; an MD approves every run', async () => {
    const r = await preparePayoutRun(t.db, acc.actor, { branchId, upTo: today });
    runId = r.runId;
    expect(r).toMatchObject({ ref: 'IPR00001', needsMd: true });
    expect(r.toPay).toBeGreaterThanOrEqual(2);
    expect(r.held).toBe(r.toPay * 2);
    const d = await getPayoutRun(t.db, md.actor, runId);
    const held = d.payouts.filter((p) => p.status === 'HELD');
    expect(new Set(held.map((p) => p.holdCode))).toEqual(new Set(['TDS_NOT_SET', 'INVESTOR_HOLD']));
    for (const p of d.payouts.filter((x) => x.status === 'TO_PAY')) {
      expect(p.investorId).toBe(ids.a);
      expect(p.tdsPaise).toBe(((p.interestPaise * 1000n / 10000n + 50n) / 100n) * 100n);
      expect(p.netPaise).toBe(p.interestPaise - p.tdsPaise);
      expect(p).toMatchObject({ tdsSection: '194A', tdsRateBps: 1000, accountLast4: expect.any(String) });
    }
    expect(d.run.netPaise).toBe(d.payouts.filter((x) => x.status === 'TO_PAY').reduce((s, p) => s + p.netPaise, 0n));
    const [q] = await t.db.select().from(requests).where(eq(requests.id, d.run.requestId!));
    expect(q).toMatchObject({ type: 'INVESTOR_PAYOUT_RUN', subjectType: 'PAYOUT_RUN', subjectId: runId, amountPaise: d.run.netPaise, currentStep: 'MD_APPROVAL' });
    await expect(preparePayoutRun(t.db, acc2.actor, { branchId, upTo: today })).rejects.toThrow(/still open/);
    const lines = await t.db.select().from(investmentScheduleLines).where(eq(investmentScheduleLines.payoutRunId, runId));
    expect(lines.filter((l) => l.status === 'IN_RUN')).toHaveLength(r.toPay);
    expect(lines.filter((l) => l.status === 'HELD')).toHaveLength(r.held);
  });

  it('not paid before the MD approves; one person records, a different one confirms — INVESTOR_PAYOUT posted', async () => {
    const d = await getPayoutRun(t.db, md.actor, runId);
    const [first, second, third] = d.payouts.filter((p) => p.status === 'TO_PAY');
    const pay = (who: TestStaff, payoutId: string, ref: string) => recordInvestorPayment(t.db, who.actor, { payoutId, fromAccountId: bankId, paidOn: today, paymentRef: ref, proofFileKey: key(ids.a) });
    await expect(pay(acc, first!.id, 'UTR-0001')).rejects.toThrow(/MD must approve/);
    await expect(t.db.execute(sql`UPDATE investor_payout_runs SET status = 'APPROVED' WHERE id = ${runId}`)).rejects.toMatchObject(dbError(/before an MD approves/));
    const g = await getRequest(t.db, md.actor, d.run.requestId!);
    await decideStep(t.db, md.actor, { requestId: g.id, expectedVersion: g.version, decision: 'APPROVE' });
    expect((await getPayoutRun(t.db, acc.actor, runId)).effectiveStatus).toBe('APPROVED');
    await expect(recordInvestorPayment(t.db, acc.actor, { payoutId: first!.id, fromAccountId: bankId, paidOn: today, paymentRef: 'UTR-0001', proofFileKey: key(ids.b) })).rejects.toThrow(/does not belong/);
    await pay(acc, first!.id, 'UTR-0001');
    expect((await t.db.select().from(investorPayoutRuns).where(eq(investorPayoutRuns.id, runId)))[0]!.status).toBe('APPROVED');
    expect(await openItems('funding.investorPayoutRunToPay')).toHaveLength(1);
    expect(await openItems('funding.investorPaymentToConfirm')).toHaveLength(1);
    await expect(confirmInvestorPayment(t.db, acc.actor, { payoutId: first!.id })).rejects.toBeInstanceOf(TwoPersonViolation);
    const c = await confirmInvestorPayment(t.db, acc2.actor, { payoutId: first!.id });
    expect(c.runCompleted).toBe(false);
    const entries = await t.db.select({ code: ledgerAccounts.code, side: ledgerEntries.side, amount: ledgerEntries.amountPaise }).from(ledgerEntries)
      .innerJoin(ledgerAccounts, eq(ledgerAccounts.id, ledgerEntries.accountId)).where(eq(ledgerEntries.transactionId, c.transactionId));
    expect(entries).toEqual(expect.arrayContaining([
      { code: 'INVESTOR_INTEREST_EXPENSE', side: 'DR', amount: first!.interestPaise },
      { code: 'TDS_PAYABLE_INVESTORS', side: 'CR', amount: first!.tdsPaise },
      { code: 'BANK:INV-D2', side: 'CR', amount: first!.netPaise },
    ]));
    const [line] = await t.db.select().from(investmentScheduleLines).where(eq(investmentScheduleLines.payoutId, first!.id));
    expect(line).toMatchObject({ status: 'PAID', paidOn: today, tdsPaise: first!.tdsPaise });
    await expect(t.db.execute(sql`UPDATE investor_payouts SET tds_paise = 0, net_paise = interest_paise + principal_paise WHERE id = ${first!.id}`)).rejects.toMatchObject(dbError(/never change/));
    await expect(t.db.execute(sql`DELETE FROM investor_payouts WHERE id = ${first!.id}`)).rejects.toMatchObject(dbError(/never deleted/));

    // A wrong recording goes back to be paid; the same UTR is not used twice.
    await expect(pay(acc, second!.id, 'utr-0001')).rejects.toThrow();
    await pay(acc, second!.id, 'UTR-0002');
    await expect(rejectInvestorPayment(t.db, acc.actor, { payoutId: second!.id, reason: 'Not on the statement' })).rejects.toBeInstanceOf(TwoPersonViolation);
    await rejectInvestorPayment(t.db, acc2.actor, { payoutId: second!.id, reason: 'Not on the statement' });
    expect((await getPayoutRun(t.db, acc.actor, runId)).payouts.find((p) => p.id === second!.id)).toMatchObject({ status: 'TO_PAY', paymentRef: null });
    await pay(acc2, second!.id, 'UTR-0003');
    await confirmInvestorPayment(t.db, acc.actor, { payoutId: second!.id });

    // Any other is taken out (back to due); the run completes when nothing is left to pay.
    let done = false;
    for (const p of d.payouts.filter((x) => x.status === 'TO_PAY').slice(2)) done = (await cancelInvestorPayout(t.db, acc.actor, { payoutId: p.id, reason: 'Investor asked to wait' })).runCompleted;
    if (!third) done = (await getPayoutRun(t.db, acc.actor, runId)).run.status === 'COMPLETED';
    expect(done).toBe(true);
    expect(await openItems('funding.investorPayoutRunToPay')).toHaveLength(0);
    expect((await listPayoutRuns(t.db, md.actor))[0]).toMatchObject({ ref: 'IPR00001', status: 'COMPLETED', paid: 2 });
  });

  it('the next run takes again what was held or taken out; a run is cancelled and its lines go back to due', async () => {
    const r = await preparePayoutRun(t.db, acc.actor, { branchId, upTo: today });
    expect(r.held).toBeGreaterThanOrEqual(4);
    const before = await t.db.select().from(investorPayouts).where(and(eq(investorPayouts.runId, r.runId), eq(investorPayouts.status, 'TO_PAY')));
    await cancelPayoutRun(t.db, acc.actor, { runId: r.runId, reason: 'Prepared too early' });
    const [run] = await t.db.select().from(investorPayoutRuns).where(eq(investorPayoutRuns.id, r.runId));
    expect(run!.status).toBe('CANCELLED');
    for (const p of before) {
      const [l] = await t.db.select().from(investmentScheduleLines).where(eq(investmentScheduleLines.id, p.scheduleLineId));
      expect(l).toMatchObject({ status: 'DUE', payoutRunId: null });
    }
    await expect(t.db.execute(sql`UPDATE investor_payout_runs SET status = 'APPROVED' WHERE id = ${r.runId}`)).rejects.toMatchObject(dbError(/not allowed/));
  });
});
