// Stage 7 · D1 on a real database: an investor (eligibility, KYC by Compliance ≠ Investment, consent, TDS profile, holds,
// payout account by two people) and an investment from recording to the schedule: refused until the settings are set;
// recorded by Investment, an MD approves when the amount needs it, confirmed by Accounts (≠ the recorder) with the
// date the money reached the bank; the receipt posted and the schedule built; terms frozen by the DB.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { actionItems, eq, investmentScheduleLines, investments, investors, ledgerEntries, ledgerAccounts, requests, sql } from '@mmgc/db';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { addDays, todayIST, type InvestmentTerms } from '@mmgc/domain';
import { ensureAccount } from '@mmgc/ledger';
import { ForbiddenError, TwoPersonViolation, updateSetting } from '@mmgc/platform';
import { makeStaff, seedBranch, type TestStaff } from '@mmgc/platform/testing';
import { decideStep, getRequest } from '@mmgc/workflow';
import {
  addInvestorAccount, cancelRecordedInvestment, clearInvestorHold, confirmInvestment, createInvestor, getInvestment, getInvestor, listInvestors,
  placeInvestorHold, recordInvestment, setInvestorConsent, setInvestorFiles, setInvestorTds, verifyInvestorAccount, verifyInvestorKyc, verifiedPayoutAccount,
} from './index';

let t: TestDb;
let inv: TestStaff; let compliance: TestStaff; let acc: TestStaff; let acc2: TestStaff; let md: TestStaff;
let branchId: string; let investorId: string; let bankId: string;
const today = todayIST();
const key = (id: string) => `investors/${id}/${randomUUID()}.pdf`;
const dbError = (re: RegExp) => ({ cause: { message: expect.stringMatching(re) } });
const openItems = async (kind: string) => (await t.db.select().from(actionItems).where(eq(actionItems.kind, kind))).filter((i) => !i.doneAt);

const TERMS: InvestmentTerms = {
  method: 'DAILY_365', leapYear366: false, interestFrom: 'MONEY_DAY', frequencies: ['MONTHLY', 'QUARTERLY', 'AT_MATURITY'], compounding: 'NONE',
  payoutDay: 'OWN_DATE', fixedDay: null, firstPeriod: 'PRO_RATA', lastPeriod: 'PRO_RATA', rounding: 'NEAREST_RUPEE', tenureMonths: [12, 24, 36],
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
  bankId = (await ensureAccount(t.db, { code: 'BANK:INV-TEST', name: 'MMGC current account', type: 'ASSET', kind: 'BANK', bankName: 'Sample Bank', bankAccountLast4: '4321' })).id;
});
afterAll(async () => { await t.drop(); });

describe('investors (PDF §7.7; DV 7.168–7.175, 7.216, 7.234)', () => {
  it('nobody is entered until an MD records who may invest (the lawyer\'s answer); then only those relations and forms', async () => {
    const base = { fullName: 'Lakshmi Narayanan', phone: '9876511111', branchId, relation: 'RELATIVE' as const, form: 'INDIVIDUAL' as const, dateOfBirth: '1958-06-01', pan: 'ABCDE1234F' };
    await expect(createInvestor(t.db, inv.actor, base)).rejects.toThrow(/who may invest/);
    await updateSetting(t.db, md.actor, 'investors.eligibility', { relations: ['MD_PARTNER_DIRECTOR', 'RELATIVE'], forms: ['INDIVIDUAL', 'HUF'] });
    await expect(createInvestor(t.db, inv.actor, { ...base, relation: 'OTHER_PERSON' })).rejects.toThrow(/does not take investments from this kind/);
    await expect(createInvestor(t.db, inv.actor, { ...base, form: 'FIRM' })).rejects.toThrow(/legal form/);
    await expect(createInvestor(t.db, acc.actor, base)).rejects.toBeInstanceOf(ForbiddenError);
    const r = await createInvestor(t.db, inv.actor, { ...base, nomineeName: 'Arun N', nomineeRelation: 'Son', nomineePhone: '9876511112' });
    investorId = r.investorId;
    expect(r.ref).toBe('INV0001');
    const [row] = await t.db.select().from(investors).where(eq(investors.id, investorId));
    expect(row).toMatchObject({ panLast4: '234F', panStatus: 'VALID' });
    expect(row!.panCiphertext).toMatch(/^v2\./);
    expect(JSON.stringify(await getInvestor(t.db, md.actor, investorId))).not.toContain('ABCDE1234F');
    await expect(createInvestor(t.db, inv.actor, { ...base, phone: '9876511113' })).rejects.toThrow(/PAN is already recorded/);
  });

  it('KYC: files of this investor only; Compliance (not Investment) verifies, with a nominee', async () => {
    await expect(setInvestorFiles(t.db, inv.actor, { investorId, kycFileKeys: [key(randomUUID())] })).rejects.toThrow(/does not belong/);
    await setInvestorFiles(t.db, inv.actor, { investorId, kycFileKeys: [key(investorId), key(investorId), key(investorId)] });
    expect(await openItems('funding.investorKycToVerify')).toHaveLength(1);
    await expect(verifyInvestorKyc(t.db, inv.actor, { investorId })).rejects.toBeInstanceOf(ForbiddenError);
    await verifyInvestorKyc(t.db, compliance.actor, { investorId });
    expect(await openItems('funding.investorKycToVerify')).toHaveLength(0);
    await expect(t.db.execute(sql`UPDATE investors SET kyc_verified_by = created_by WHERE id = ${investorId}`)).rejects.toMatchObject(dbError(/investors_kyc_two_person/));
  });

  it('consent to WhatsApp statements is recorded and dated; the TDS profile is Accounts\' to set', async () => {
    await setInvestorConsent(t.db, inv.actor, { investorId, given: true });
    expect((await getInvestor(t.db, md.actor, investorId)).investor.whatsappConsentAt).not.toBeNull();
    const tds = { investorId, panStatus: 'VALID' as const, rateBps: 1000, form15Fy: null, form15FileKey: null, lowerCert: null };
    await expect(setInvestorTds(t.db, inv.actor, tds)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(setInvestorTds(t.db, acc.actor, { ...tds, form15Fy: '2026-05-01', form15FileKey: key(investorId) })).rejects.toThrow(/1 April/);
    await setInvestorTds(t.db, acc.actor, { ...tds, form15Fy: '2026-04-01', form15FileKey: key(investorId) });
    expect((await getInvestor(t.db, md.actor, investorId)).investor).toMatchObject({ tdsRateBps: 1000, form15Fy: '2026-04-01' });
  });

  it('holds: one open of a kind; cleared by someone else, with a note', async () => {
    const { holdId } = await placeInvestorHold(t.db, inv.actor, { investorId, kind: 'DISPUTE', note: 'Investor disputes the last payout' });
    await expect(placeInvestorHold(t.db, acc.actor, { investorId, kind: 'DISPUTE', note: 'Again' })).rejects.toThrow(/already open/);
    await expect(clearInvestorHold(t.db, inv.actor, { holdId, note: 'Settled' })).rejects.toBeInstanceOf(TwoPersonViolation);
    await clearInvestorHold(t.db, acc.actor, { holdId, note: 'Settled with the investor' });
    expect((await getInvestor(t.db, md.actor, investorId)).holds[0]).toMatchObject({ kind: 'DISPUTE', clearNote: 'Settled with the investor' });
    await expect(t.db.execute(sql`UPDATE investor_holds SET note = 'x' WHERE id = ${holdId}`)).rejects.toMatchObject(dbError(/only cleared, once/));
  });

  it('a payout account: added with a proof by Investment, verified by Accounts (not the adder); a newer one replaces it', async () => {
    const add = (n: string) => addInvestorAccount(t.db, inv.actor, { investorId, holderName: 'Lakshmi N', accountNumber: n, ifsc: 'SBIN0001234', bankName: 'SBI', proofKind: 'TEST_TRANSFER', proofFileKey: key(investorId) });
    const { accountId } = await add('123456789012');
    await expect(add('123456789012')).rejects.toThrow(/already recorded/);
    await expect(verifyInvestorAccount(t.db, inv.actor, { accountId })).rejects.toBeInstanceOf(ForbiddenError);
    await verifyInvestorAccount(t.db, acc.actor, { accountId });
    expect((await verifiedPayoutAccount(t.db, investorId))?.id).toBe(accountId);
    const second = await add('999988887777');
    await verifyInvestorAccount(t.db, acc2.actor, { accountId: second.accountId });
    expect((await verifiedPayoutAccount(t.db, investorId))?.id).toBe(second.accountId);
    expect((await getInvestor(t.db, md.actor, investorId)).accounts.find((a) => a.id === accountId)?.retireReason).toMatch(/Replaced/);
    await expect(t.db.execute(sql`UPDATE investor_bank_accounts SET last4 = '0000' WHERE id = ${accountId}`)).rejects.toMatchObject(dbError(/only verified once/));
  });
});

describe('investments: record → (MD) → confirm → schedule (DV 7.196, 7.205, 7.209)', () => {
  const rec = (over: Record<string, unknown> = {}) => recordInvestment(t.db, inv.actor, {
    investorId, amountPaise: '50000000', rateBpsPerYear: 1200, tenureMonths: 12, frequency: 'MONTHLY', mode: 'BANK', intoAccountId: bankId,
    paymentRef: 'NEFT-REF-001', claimedDate: addDays(today, -3), receiptDate: addDays(today, -2), ...over,
  });

  it('refused until the terms, rates and approval rules are set; then only what the terms offer', async () => {
    await expect(rec()).rejects.toThrow(/investment terms/);
    await updateSetting(t.db, md.actor, 'investments.terms', TERMS);
    await expect(rec()).rejects.toThrow(/rates/);
    await updateSetting(t.db, md.actor, 'investments.rates', { mode: 'CARD_DEFAULT', seniorExtraBps: 50, card: [{ minAmountPaise: '0', minMonths: 12, rateBpsPerYear: 1100 }] });
    await expect(rec()).rejects.toThrow(/an MD/);
    await updateSetting(t.db, md.actor, 'investments.approvalLimits', { mdApproval: 'ABOVE', abovePaise: '100000000' });
    await expect(rec({ amountPaise: '5000000' })).rejects.toThrow(/smallest/);
    await expect(rec({ tenureMonths: 18 })).rejects.toThrow(/tenures of 12, 24, 36/);
    await expect(rec({ frequency: 'YEARLY' })).rejects.toThrow(/frequency/);
    await expect(rec({ mode: 'CASH' })).rejects.toThrow(/CA's rule/);
  });

  it('₹5,00,000 at the senior card rate (11 % + 0.5 %) needs no MD; Accounts confirms; the receipt is posted and the schedule built', async () => {
    const r = await rec({ rateBpsPerYear: 1150 });
    expect(r).toMatchObject({ ref: 'INVT00001', needsMd: false });
    expect(await openItems('funding.investmentToConfirm')).toHaveLength(1);
    await expect(confirmInvestment(t.db, inv.actor, { investmentId: r.investmentId, moneyDate: addDays(today, -3) })).rejects.toBeInstanceOf(ForbiddenError);
    const moneyDate = addDays(today, -3);
    const c = await confirmInvestment(t.db, acc.actor, { investmentId: r.investmentId, moneyDate });
    expect(c.lines).toBe(12);
    const d = await getInvestment(t.db, md.actor, r.investmentId);
    expect(d.investment).toMatchObject({ status: 'CONFIRMED', moneyDate, startDate: moneyDate, cardRateBps: 1150, confirmedBy: acc.id });
    expect(d.lines[0]!.periodFrom).toBe(moneyDate);
    expect(d.lines.at(-1)!.principalPaise).toBe(50_000_000n);
    // Every pay date is a working day (not a Sunday) on or before its due date.
    for (const l of d.lines) {
      expect(l.payDate <= l.dueDate).toBe(true);
      expect(new Date(`${l.payDate}T00:00:00Z`).getUTCDay()).not.toBe(0);
    }
    const [dep] = await t.db.select().from(ledgerAccounts).where(eq(ledgerAccounts.code, 'INVESTOR_DEPOSIT:INVT00001'));
    const entries = await t.db.select().from(ledgerEntries).where(eq(ledgerEntries.transactionId, c.transactionId));
    expect(entries.map((e) => [e.accountId === dep!.id ? 'DEPOSIT' : e.accountId === bankId ? 'BANK' : '?', e.side, e.amountPaise]).sort())
      .toEqual([['BANK', 'DR', 50_000_000n], ['DEPOSIT', 'CR', 50_000_000n]]);
    expect(await openItems('funding.investmentToConfirm')).toHaveLength(0);
    await expect(confirmInvestment(t.db, acc2.actor, { investmentId: r.investmentId, moneyDate })).rejects.toThrow(/not waiting/);
  });

  it('the DB freezes a confirmed investment\'s terms and schedule; never deleted', async () => {
    const [i] = await t.db.select().from(investments).where(eq(investments.ref, 'INVT00001'));
    await expect(t.db.execute(sql`UPDATE investments SET rate_bps_per_year = 1300 WHERE id = ${i!.id}`)).rejects.toMatchObject(dbError(/never changes/));
    await expect(t.db.execute(sql`UPDATE investments SET start_date = start_date + 1 WHERE id = ${i!.id}`)).rejects.toMatchObject(dbError(/frozen/));
    await expect(t.db.execute(sql`UPDATE investment_schedule_lines SET interest_paise = interest_paise + 100 WHERE investment_id = ${i!.id}`)).rejects.toMatchObject(dbError(/never change/));
    await expect(t.db.execute(sql`DELETE FROM investments WHERE id = ${i!.id}`)).rejects.toMatchObject(dbError(/never deleted/));
    await expect(t.db.execute(sql`UPDATE investments SET status = 'RECORDED' WHERE id = ${i!.id}`)).rejects.toMatchObject(dbError(/not allowed/));
  });

  it('₹15,00,000 at 12 % (off the card) → INVESTMENT_IN to an MD for both reasons; not confirmed before the MD approves', async () => {
    const r = await rec({ amountPaise: '150000000', paymentRef: 'NEFT-REF-002' });
    expect(r.needsMd).toBe(true);
    const [i] = await t.db.select().from(investments).where(eq(investments.id, r.investmentId));
    const [q] = await t.db.select().from(requests).where(eq(requests.id, i!.approvalRequestId!));
    expect(q).toMatchObject({ type: 'INVESTMENT_IN', subjectType: 'INVESTOR', subjectId: investorId, amountPaise: 150_000_000n, currentStep: 'MD_APPROVAL' });
    expect((q!.data as { reasons: string[] }).reasons).toEqual(['AMOUNT', 'RATE_OFF_CARD']);
    await expect(confirmInvestment(t.db, acc.actor, { investmentId: r.investmentId, moneyDate: today })).rejects.toThrow(/MD must approve/);
    await expect(t.db.execute(sql`UPDATE investments SET status = 'CONFIRMED', confirmed_by = ${acc.id}, confirmed_at = now(), money_date = current_date, start_date = current_date, maturity_date = current_date + 365, receipt_transaction_id = (SELECT id FROM ledger_transactions LIMIT 1) WHERE id = ${r.investmentId}`))
      .rejects.toMatchObject(dbError(/before an MD approves/));
    const g = await getRequest(t.db, md.actor, q!.id);
    await decideStep(t.db, md.actor, { requestId: q!.id, expectedVersion: g.version, decision: 'APPROVE' });
    await confirmInvestment(t.db, acc.actor, { investmentId: r.investmentId, moneyDate: today });
    const [after] = await t.db.select().from(requests).where(eq(requests.id, q!.id));
    expect(after!.status).toBe('COMPLETED');
    const lines = await t.db.select().from(investmentScheduleLines).where(eq(investmentScheduleLines.investmentId, r.investmentId));
    expect(lines).toHaveLength(12);
  });

  it('a recording that does not match the bank is cancelled with a reason; nothing posted', async () => {
    const r = await rec({ paymentRef: 'NEFT-REF-003' });
    await expect(cancelRecordedInvestment(t.db, acc.actor, { investmentId: r.investmentId, reason: '' })).rejects.toThrow(/correct/);
    await cancelRecordedInvestment(t.db, acc.actor, { investmentId: r.investmentId, reason: 'No such credit on the bank statement' });
    const [i] = await t.db.select().from(investments).where(eq(investments.id, r.investmentId));
    expect(i).toMatchObject({ status: 'CANCELLED', receiptTransactionId: null });
    expect((await listInvestors(t.db, md.actor)).find((x) => x.id === investorId)).toMatchObject({ liveInvestments: 2, livePaise: 200_000_000n });
  });
});
