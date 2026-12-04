// Stage 7 · D4 on a real database: an investment running at go-live — refused until the opening rule is set; paid up to a
// payout date (or whole payouts by amount); entered by Investment, confirmed by Accounts; the schedule from the original
// start with the paid lines marked paid; the deposit posted as an opening balance; this year's interest before go-live
// counts towards the TDS threshold in the first payout run; the figures frozen by the DB.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asc, eq, investmentScheduleLines, investments, ledgerAccounts, ledgerEntries, sql } from '@mmgc/db';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { addDays, todayIST, type InvestmentTerms } from '@mmgc/domain';
import { ForbiddenError, updateSetting } from '@mmgc/platform';
import { makeStaff, seedBranch, type TestStaff } from '@mmgc/platform/testing';
import {
  addInvestorAccount, cancelRecordedInvestment, confirmOpeningInvestment, createInvestor, getPayoutRun, preparePayoutRun, registerOpeningInvestment, setInvestorFiles,
  setInvestorTds, verifyInvestorAccount, verifyInvestorKyc,
} from './index';

let t: TestDb;
let inv: TestStaff; let compliance: TestStaff; let acc: TestStaff; let md: TestStaff;
let branchId: string; let investorId: string;
const today = todayIST();
const start = addDays(today, -100);
const key = (id: string) => `investors/${id}/${randomUUID()}.pdf`;
const dbError = (re: RegExp) => ({ cause: { message: expect.stringMatching(re) } });
const TERMS: InvestmentTerms = {
  method: 'DAILY_365', leapYear366: false, interestFrom: 'MONEY_DAY', frequencies: ['MONTHLY'], compounding: 'NONE',
  payoutDay: 'OWN_DATE', fixedDay: null, firstPeriod: 'PRO_RATA', lastPeriod: 'PRO_RATA', rounding: 'NEAREST_RUPEE', tenureMonths: [12],
  minAmountPaise: '10000000', maxAmountPaise: '1000000000', lockInMonths: 6,
};
const base = () => ({
  investorId, amountPaise: '50000000', rateBpsPerYear: 1000, tenureMonths: 12, frequency: 'MONTHLY', startDate: start, oldRef: 'FD/2025/112',
  paidUpTo: null as string | null, paidPaise: null as string | null, fyInterestPaise: '490000', fyTdsPaise: '0', fileKey: key(investorId),
});

beforeAll(async () => {
  t = await createTestDb();
  branchId = (await seedBranch(t.db)).id;
  [inv, compliance, acc, md] = await Promise.all([
    makeStaff(t.db, { roles: ['INVESTMENT'], name: 'Investment One' }), makeStaff(t.db, { roles: ['COMPLIANCE'], name: 'Compliance One' }),
    makeStaff(t.db, { roles: ['ACCOUNTS'], name: 'Accounts One' }), makeStaff(t.db, { roles: ['MD'], name: 'MD One' }),
  ]);
  await updateSetting(t.db, md.actor, 'investors.eligibility', { relations: ['RELATIVE'], forms: ['INDIVIDUAL'] });
  await updateSetting(t.db, md.actor, 'investments.terms', TERMS);
  await updateSetting(t.db, md.actor, 'tds.investor', { mode: 'FIXED', section: '194A', rateBps: 1000, formRates: {}, thresholdPaise: '500000', seniorThresholdPaise: null, countPer: 'INVESTOR',
    onCrossing: 'FROM_CROSSING', noPan: 'BLOCK', noPanRateBps: null, inoperativePan: 'HOLD', form15WarnAbovePaise: null, rounding: 'NEAREST_RUPEE' });
  await updateSetting(t.db, md.actor, 'investments.payoutApproval', { mode: 'ACCOUNTS', abovePaise: null });
  ({ investorId } = await createInvestor(t.db, inv.actor, { fullName: 'Investor O', phone: '9876500021', branchId, relation: 'RELATIVE', form: 'INDIVIDUAL', dateOfBirth: '1975-01-01', pan: 'OOOPO1111O', nomineeName: 'Son O', nomineeRelation: 'Son', nomineePhone: '9876500022' }));
  await setInvestorFiles(t.db, inv.actor, { investorId, kycFileKeys: [key(investorId)] });
  await verifyInvestorKyc(t.db, compliance.actor, { investorId });
  const { accountId } = await addInvestorAccount(t.db, inv.actor, { investorId, holderName: 'Investor O', accountNumber: '123456789021', ifsc: 'SBIN0001234', bankName: 'SBI', proofKind: 'TEST_TRANSFER', proofFileKey: key(investorId) });
  await verifyInvestorAccount(t.db, acc.actor, { accountId });
  await setInvestorTds(t.db, acc.actor, { investorId, panStatus: 'VALID', rateBps: null, form15Fy: null, form15FileKey: null, lowerCert: null });
});
afterAll(async () => { await t.drop(); });

describe('opening investments (plan §4 D; investments.openingInterestFrom)', () => {
  let id: string; let dues: string[] = [];

  it('refused until the rule is set; paid up to must be a payout date; Accounts cannot enter one', async () => {
    await expect(registerOpeningInvestment(t.db, inv.actor, { ...base(), paidUpTo: start })).rejects.toThrow(/earn interest/);
    await updateSetting(t.db, md.actor, 'investments.openingInterestFrom', 'PAID_UP_TO');
    await expect(registerOpeningInvestment(t.db, inv.actor, { ...base(), paidUpTo: addDays(start, 10) })).rejects.toThrow(/payout date/);
    await expect(registerOpeningInvestment(t.db, acc.actor, { ...base(), paidUpTo: start })).rejects.toBeInstanceOf(ForbiddenError);
  });

  it('entered by Investment, confirmed by Accounts: schedule from the start, two lines paid before go-live, opening balance posted', async () => {
    // A wrong paid-up-to date is refused with the schedule's payout dates; take them from the message.
    const err = await registerOpeningInvestment(t.db, inv.actor, { ...base(), paidUpTo: addDays(start, 62) }).catch((e: Error) => e.message);
    dues = String(err).match(/\d{4}-\d{2}-\d{2}/g) ?? [];
    expect(dues.length).toBeGreaterThanOrEqual(3);
    const r = await registerOpeningInvestment(t.db, inv.actor, { ...base(), paidUpTo: dues[1]! });
    id = r.investmentId;
    await expect(confirmOpeningInvestment(t.db, inv.actor, { investmentId: id })).rejects.toBeInstanceOf(ForbiddenError);
    const c = await confirmOpeningInvestment(t.db, acc.actor, { investmentId: id });
    expect(c).toMatchObject({ lines: 12, paidBefore: 2 });
    const lines = await t.db.select().from(investmentScheduleLines).where(eq(investmentScheduleLines.investmentId, id)).orderBy(asc(investmentScheduleLines.seq));
    expect(lines.map((l) => l.status).slice(0, 3)).toEqual(['PAID', 'PAID', 'DUE']);
    const [i] = await t.db.select().from(investments).where(eq(investments.id, id));
    expect(i).toMatchObject({ status: 'CONFIRMED', opening: true, startDate: start, openingFyInterestPaise: 490000n });
    const entries = await t.db.select({ code: ledgerAccounts.code, side: ledgerEntries.side, amount: ledgerEntries.amountPaise }).from(ledgerEntries)
      .innerJoin(ledgerAccounts, eq(ledgerAccounts.id, ledgerEntries.accountId)).where(eq(ledgerEntries.transactionId, i!.receiptTransactionId!));
    expect(entries).toEqual(expect.arrayContaining([
      { code: 'OPENING_EQUITY_INVESTORS', side: 'DR', amount: 50000000n }, { code: `INVESTOR_DEPOSIT:${i!.ref}`, side: 'CR', amount: 50000000n },
    ]));
    await expect(t.db.execute(sql`UPDATE investments SET opening_fy_tds_paise = 1 WHERE id = ${id}`)).rejects.toMatchObject(dbError(/never change/));
  });

  it('the first payout run takes the third line; this year\'s interest before go-live pushes it over the TDS threshold', async () => {
    const r = await preparePayoutRun(t.db, acc.actor, { branchId, upTo: today });
    const p = (await getPayoutRun(t.db, acc.actor, r.runId)).payouts;
    expect(p).toHaveLength(1);
    expect(p[0]!.interestPaise).toBeLessThan(500000n);
    expect(p[0]!.tdsPaise).toBeGreaterThan(0n);
  });

  it('START_DATE: the interest paid so far must be whole payouts', async () => {
    await updateSetting(t.db, md.actor, 'investments.openingInterestFrom', 'START_DATE');
    await expect(registerOpeningInvestment(t.db, inv.actor, { ...base(), paidPaise: '12345', oldRef: 'FD/2025/113' })).rejects.toThrow(/whole payouts/);
    const r = await registerOpeningInvestment(t.db, inv.actor, { ...base(), paidPaise: '0', oldRef: 'FD/2025/113' });
    expect((await confirmOpeningInvestment(t.db, acc.actor, { investmentId: r.investmentId })).paidBefore).toBe(0);
    const wrong = await registerOpeningInvestment(t.db, inv.actor, { ...base(), paidPaise: '0', oldRef: 'FD/2025/114' });
    await cancelRecordedInvestment(t.db, inv.actor, { investmentId: wrong.investmentId, reason: 'Entered twice' });
    expect((await t.db.select().from(investments).where(eq(investments.id, wrong.investmentId)))[0]!.status).toBe('CANCELLED');
    await expect(confirmOpeningInvestment(t.db, acc.actor, { investmentId: wrong.investmentId })).rejects.toThrow(/not an opening investment waiting/);
  });
});
