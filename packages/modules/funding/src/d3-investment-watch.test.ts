// Stage 7 · D3 on a real database: maturity flags and the ask-the-investor item (idempotent), MATURED on the date; the
// maturity payout held until the instruction is REPAY (the investor's, or investments.maturity.noInstruction); a death
// recorded once with the certificate holds every payout and asks an MD; a statement for a period.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { actionItems, eq, investments, investors, sql } from '@mmgc/db';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { addDays, todayIST, type InvestmentTerms } from '@mmgc/domain';
import { ensureAccount } from '@mmgc/ledger';
import { ForbiddenError, updateSetting } from '@mmgc/platform';
import { makeStaff, seedBranch, type TestStaff } from '@mmgc/platform/testing';
import {
  addInvestorAccount, cancelPayoutRun, confirmInvestment, confirmInvestorPayment, createInvestor, getPayoutRun, investorStatement, markInvestorDeath,
  preparePayoutRun, recordInvestment, recordInvestorPayment, recordMaturityInstruction, runInvestmentMaturityWatch, setInvestorFiles, setInvestorTds,
  statementPeriods, verifyInvestorAccount, verifyInvestorKyc,
} from './index';

let t: TestDb;
let inv: TestStaff; let compliance: TestStaff; let acc: TestStaff; let acc2: TestStaff; let md: TestStaff;
let branchId: string; let bankId: string; let investorId: string; let investmentId: string;
const today = todayIST();
const key = (id: string) => `investors/${id}/${randomUUID()}.pdf`;
const dbError = (re: RegExp) => ({ cause: { message: expect.stringMatching(re) } });
const items = async (kind: string) => (await t.db.select().from(actionItems).where(eq(actionItems.kind, kind))).filter((i) => !i.doneAt);

const TERMS: InvestmentTerms = {
  method: 'DAILY_365', leapYear366: false, interestFrom: 'MONEY_DAY', frequencies: ['AT_MATURITY'], compounding: 'NONE',
  payoutDay: 'OWN_DATE', fixedDay: null, firstPeriod: 'PRO_RATA', lastPeriod: 'PRO_RATA', rounding: 'NEAREST_RUPEE', tenureMonths: [12],
  minAmountPaise: '10000000', maxAmountPaise: '1000000000', lockInMonths: 6,
};

beforeAll(async () => {
  t = await createTestDb();
  branchId = (await seedBranch(t.db)).id;
  [inv, compliance, acc, acc2, md] = await Promise.all([
    makeStaff(t.db, { roles: ['INVESTMENT'], name: 'Investment One' }), makeStaff(t.db, { roles: ['COMPLIANCE'], name: 'Compliance One' }),
    makeStaff(t.db, { roles: ['ACCOUNTS'], name: 'Accounts One' }), makeStaff(t.db, { roles: ['ACCOUNTS'], name: 'Accounts Two' }),
    makeStaff(t.db, { roles: ['MD'], name: 'MD One' }),
  ]);
  bankId = (await ensureAccount(t.db, { code: 'BANK:INV-D3', name: 'MMGC current account', type: 'ASSET', kind: 'BANK', bankName: 'Sample Bank', bankAccountLast4: '4321' })).id;
  await updateSetting(t.db, md.actor, 'investors.eligibility', { relations: ['RELATIVE'], forms: ['INDIVIDUAL'] });
  await updateSetting(t.db, md.actor, 'investments.terms', TERMS);
  await updateSetting(t.db, md.actor, 'investments.rates', { mode: 'CARD', seniorExtraBps: 0, card: [{ minAmountPaise: '0', minMonths: 12, rateBpsPerYear: 1000 }] });
  await updateSetting(t.db, md.actor, 'investments.approvalLimits', { mdApproval: 'ABOVE', abovePaise: '900000000' });
  await updateSetting(t.db, md.actor, 'tds.investor', { mode: 'FIXED', section: '194A', rateBps: 1000, formRates: {}, thresholdPaise: '0', seniorThresholdPaise: null, countPer: 'INVESTOR',
    onCrossing: 'FROM_CROSSING', noPan: 'BLOCK', noPanRateBps: null, inoperativePan: 'HOLD', form15WarnAbovePaise: null, rounding: 'NEAREST_RUPEE' });
  await updateSetting(t.db, md.actor, 'investments.payoutApproval', { mode: 'ACCOUNTS', abovePaise: null });
  ({ investorId } = await createInvestor(t.db, inv.actor, { fullName: 'Investor M', phone: '9876500011', branchId, relation: 'RELATIVE', form: 'INDIVIDUAL', dateOfBirth: '1975-01-01', pan: 'MMMPM1111M', nomineeName: 'Son M', nomineeRelation: 'Son', nomineePhone: '9876500012' }));
  await setInvestorFiles(t.db, inv.actor, { investorId, kycFileKeys: [key(investorId)] });
  await verifyInvestorKyc(t.db, compliance.actor, { investorId });
  const { accountId } = await addInvestorAccount(t.db, inv.actor, { investorId, holderName: 'Investor M', accountNumber: '123456789011', ifsc: 'SBIN0001234', bankName: 'SBI', proofKind: 'TEST_TRANSFER', proofFileKey: key(investorId) });
  await verifyInvestorAccount(t.db, acc.actor, { accountId });
  await setInvestorTds(t.db, acc.actor, { investorId, panStatus: 'VALID', rateBps: null, form15Fy: null, form15FileKey: null, lowerCert: null });
  // Money in a year less 20 days ago: one line, principal + interest, paid at maturity in 20 days.
  const moneyDate = addDays(today, -345);
  const r = await recordInvestment(t.db, inv.actor, { investorId, amountPaise: '20000000', rateBpsPerYear: 1000, tenureMonths: 12, frequency: 'AT_MATURITY', mode: 'BANK', intoAccountId: bankId, paymentRef: 'NEFT-M-1', claimedDate: moneyDate, receiptDate: moneyDate });
  await confirmInvestment(t.db, acc.actor, { investmentId: r.investmentId, moneyDate });
  investmentId = r.investmentId;
});
afterAll(async () => { await t.drop(); });

describe('maturities (DV 7.198–7.202)', () => {
  it('flags at 30 days to Investment, Accounts and MDs and asks Investment to get the instruction — once; then at 7 days again', async () => {
    const [i] = await t.db.select().from(investments).where(eq(investments.id, investmentId));
    const left = Math.round((Date.parse(i!.maturityDate!) - Date.parse(today)) / 86_400_000);
    expect(left).toBeGreaterThan(7);
    const first = await runInvestmentMaturityWatch(t.db, today);
    expect(first).toMatchObject({ flags: 3, asks: 1, matured: 0 });
    expect(await runInvestmentMaturityWatch(t.db, today)).toMatchObject({ flags: 0, asks: 0 });
    expect((await runInvestmentMaturityWatch(t.db, addDays(i!.maturityDate!, -7))).flags).toBe(3);
    expect(await items('funding.investmentAskInvestor')).toHaveLength(1);
  });

  it('the maturity payout is held until the instruction is REPAY; the investor\'s instruction closes the ask', async () => {
    const [i] = await t.db.select().from(investments).where(eq(investments.id, investmentId));
    const upTo = addDays(i!.maturityDate!, 5);
    const r1 = await preparePayoutRun(t.db, acc.actor, { branchId, upTo });
    const d1 = await getPayoutRun(t.db, acc.actor, r1.runId);
    expect(d1.payouts[0]).toMatchObject({ status: 'HELD', holdCode: 'MATURITY_INSTRUCTION', holdNote: expect.stringMatching(/No maturity instruction/) });
    await expect(recordMaturityInstruction(t.db, acc.actor, { investmentId, instruction: 'REPAY', note: 'Called the investor' })).rejects.toBeInstanceOf(ForbiddenError);
    await recordMaturityInstruction(t.db, inv.actor, { investmentId, instruction: 'HOLD', note: 'Investor on the phone: keep it for now' });
    expect(await items('funding.investmentAskInvestor')).toHaveLength(0);
    await recordMaturityInstruction(t.db, inv.actor, { investmentId, instruction: 'REPAY', note: 'Investor wrote on WhatsApp: pay it back' });
    const r2 = await preparePayoutRun(t.db, acc.actor, { branchId, upTo });
    const p = (await getPayoutRun(t.db, acc.actor, r2.runId)).payouts[0]!;
    expect(p).toMatchObject({ status: 'TO_PAY', principalPaise: 20000000n });
    await expect(recordMaturityInstruction(t.db, inv.actor, { investmentId, instruction: 'RENEW', note: 'Changed mind' })).rejects.toThrow(/already in a payout run/);
    await cancelPayoutRun(t.db, acc.actor, { runId: r2.runId, reason: 'Pay on the date' });
  });

  it('MATURED on the date; repaying the principal closes the investment', async () => {
    const [i] = await t.db.select().from(investments).where(eq(investments.id, investmentId));
    expect((await runInvestmentMaturityWatch(t.db, i!.maturityDate!)).matured).toBe(1);
    expect((await t.db.select().from(investments).where(eq(investments.id, investmentId)))[0]!.status).toBe('MATURED');
    const r = await preparePayoutRun(t.db, acc.actor, { branchId, upTo: addDays(i!.maturityDate!, 5) });
    const p = (await getPayoutRun(t.db, acc.actor, r.runId)).payouts[0]!;
    await recordInvestorPayment(t.db, acc.actor, { payoutId: p.id, fromAccountId: bankId, paidOn: today, paymentRef: 'UTR-MAT-1', proofFileKey: key(investorId) });
    await confirmInvestorPayment(t.db, acc2.actor, { payoutId: p.id });
    expect((await t.db.select().from(investments).where(eq(investments.id, investmentId)))[0]!.status).toBe('CLOSED');
    const s = await investorStatement(t.db, md.actor, { investorId, from: addDays(today, -1), to: today });
    expect(s.payouts).toHaveLength(1);
    expect(s.totals).toMatchObject({ principalPaise: 20000000n, netPaise: p.netPaise, tdsPaise: p.tdsPaise });
    expect(s.totals.tdsPaise).toBeGreaterThan(0n);
    expect(statementPeriods('2026-12-04').map((x) => [x.key, x.from, x.to])).toEqual([
      ['thisQuarter', '2026-10-01', '2026-12-04'], ['lastQuarter', '2026-07-01', '2026-09-30'], ['thisYear', '2026-04-01', '2026-12-04'], ['lastYear', '2025-04-01', '2026-03-31'],
    ]);
  });
});

describe('death (DV 7.216; investments.onDeath)', () => {
  it('refused until the rule is set; recorded once with the certificate; payouts held; an MD asked; never undone', async () => {
    const input = { investorId, diedOn: addDays(today, -2), note: 'Son informed the branch', certificateFileKey: key(investorId) };
    await expect(markInvestorDeath(t.db, inv.actor, input)).rejects.toThrow(/dies/);
    await updateSetting(t.db, md.actor, 'investments.onDeath', { interest: 'RUNS_UNTIL_SETTLED', documents: 'Death certificate, nominee KYC, claim form' });
    await expect(markInvestorDeath(t.db, inv.actor, { ...input, certificateFileKey: key(randomUUID()) })).rejects.toThrow(/does not belong/);
    await markInvestorDeath(t.db, inv.actor, input);
    await expect(markInvestorDeath(t.db, acc.actor, input)).rejects.toThrow(/already recorded/);
    expect((await t.db.select().from(investors).where(eq(investors.id, investorId)))[0]).toMatchObject({ status: 'DECEASED', diedOn: input.diedOn });
    expect(await items('funding.investorDeath')).toHaveLength(1);
    await expect(t.db.execute(sql`UPDATE investors SET status = 'ACTIVE' WHERE id = ${investorId}`)).rejects.toMatchObject(dbError(/not undone/));
  });
});
