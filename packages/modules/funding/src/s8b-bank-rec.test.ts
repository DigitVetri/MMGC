// Stage 8 · B on a real database: a statement is imported (balances must add up; the same file or lines never twice;
// the next statement must start where the last ended); the line with the investment's UTR and amount is matched at once
// (AUTO); another is proposed by one Accounts person and confirmed only by another; a bank charge is posted from its line;
// unmatch keeps the row; statementFigure gives the closing balance for a date or PENDING; matches are never deleted.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bankMatches, eq, sql } from '@mmgc/db';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { addDays, todayIST, type InvestmentTerms } from '@mmgc/domain';
import {
  bankAccountDetail, confirmBankMatch, ensureAccount, importBankStatement, matchCandidates, postBankLine, proposeBankMatch, statementFigure, unmatchBankLine,
  type ParsedStatementLine,
} from '@mmgc/ledger';
import { ForbiddenError, TwoPersonViolation, updateSetting } from '@mmgc/platform';
import { makeStaff, seedBranch, type TestStaff } from '@mmgc/platform/testing';
import { addInvestorAccount, confirmInvestment, createInvestor, recordInvestment, setInvestorFiles, verifyInvestorAccount, verifyInvestorKyc } from './index';

let t: TestDb;
let inv: TestStaff; let compliance: TestStaff; let acc1: TestStaff; let acc2: TestStaff; let md: TestStaff;
let branchId: string; let bankId: string;
const today = todayIST();
const d = (n: number) => addDays(today, n);
const sha = () => randomUUID().replace(/-/g, '').padEnd(64, '0');
const MAP = { date: 'Date', description: 'Narration', reference: 'Ref', amount: 'Amount', debit: null, credit: null, balance: 'Balance' };
const TERMS: InvestmentTerms = {
  method: 'DAILY_365', leapYear366: false, interestFrom: 'MONEY_DAY', frequencies: ['MONTHLY'], compounding: 'NONE',
  payoutDay: 'OWN_DATE', fixedDay: null, firstPeriod: 'PRO_RATA', lastPeriod: 'PRO_RATA', rounding: 'NEAREST_RUPEE', tenureMonths: [12],
  minAmountPaise: '10000000', maxAmountPaise: '1000000000', lockInMonths: 6,
};
const line = (txnDate: string, amount: number, balance: number, reference: string | null, description = 'NEFT'): ParsedStatementLine =>
  ({ txnDate, description, reference, amountPaise: BigInt(amount) * 100n, balancePaise: BigInt(balance) * 100n });
const importIt = (lines: ParsedStatementLine[], fileSha256 = sha(), actor = acc1) => importBankStatement(t.db, actor.actor, { accountId: bankId, fileName: 'stmt.csv', fileSha256, mapping: MAP, lines });

beforeAll(async () => {
  t = await createTestDb();
  branchId = (await seedBranch(t.db)).id;
  [inv, compliance, acc1, acc2, md] = await Promise.all([
    makeStaff(t.db, { roles: ['INVESTMENT'], name: 'Investment One' }), makeStaff(t.db, { roles: ['COMPLIANCE'], name: 'Compliance One' }),
    makeStaff(t.db, { roles: ['ACCOUNTS'], name: 'Accounts One' }), makeStaff(t.db, { roles: ['ACCOUNTS'], name: 'Accounts Two' }), makeStaff(t.db, { roles: ['MD'], name: 'MD One' }),
  ]);
  bankId = (await ensureAccount(t.db, { code: 'BANK:S8B', name: 'MMGC current account', type: 'ASSET', kind: 'BANK', bankName: 'Sample Bank', bankAccountLast4: '9999' })).id;
  await updateSetting(t.db, md.actor, 'investors.eligibility', { relations: ['RELATIVE'], forms: ['INDIVIDUAL'] });
  await updateSetting(t.db, md.actor, 'investments.terms', TERMS);
  await updateSetting(t.db, md.actor, 'investments.rates', { mode: 'CARD', seniorExtraBps: 0, card: [{ minAmountPaise: '0', minMonths: 12, rateBpsPerYear: 1100 }] });
  await updateSetting(t.db, md.actor, 'investments.approvalLimits', { mdApproval: 'ABOVE', abovePaise: '900000000' });
  const { investorId } = await createInvestor(t.db, inv.actor, { fullName: 'Investor B', phone: '9876500111', branchId, relation: 'RELATIVE', form: 'INDIVIDUAL', dateOfBirth: '1975-01-01', pan: 'BBBPB1111B', nomineeName: 'Nominee', nomineeRelation: 'Son', nomineePhone: '9876511100' });
  const key = `investors/${investorId}/${randomUUID()}.pdf`;
  await setInvestorFiles(t.db, inv.actor, { investorId, kycFileKeys: [key] });
  await verifyInvestorKyc(t.db, compliance.actor, { investorId });
  const { accountId } = await addInvestorAccount(t.db, inv.actor, { investorId, holderName: 'Investor B', accountNumber: '123456789011', ifsc: 'SBIN0001234', bankName: 'SBI', proofKind: 'TEST_TRANSFER', proofFileKey: key });
  await verifyInvestorAccount(t.db, acc1.actor, { accountId });
  // ₹5,00,000 in on d(-10) with UTR NEFT-S8B-001 (the auto match); ₹2,00,000 on d(-9) with UTR NEFT-S8B-002 (the bank shows another ref).
  for (const [ref, amt, day] of [['NEFT-S8B-001', '50000000', -10], ['NEFT-S8B-002', '20000000', -9]] as const) {
    const r = await recordInvestment(t.db, inv.actor, { investorId, amountPaise: amt, rateBpsPerYear: 1100, tenureMonths: 12, frequency: 'MONTHLY', mode: 'BANK', intoAccountId: bankId, paymentRef: ref, claimedDate: d(day), receiptDate: d(day) });
    await confirmInvestment(t.db, acc1.actor, { investmentId: r.investmentId, moneyDate: d(day) });
  }
}, 120_000);
afterAll(async () => { await t?.drop(); });

describe('Stage 8 · B — bank statements and reconciliation', () => {
  let chargeLineId = ''; let nearLineId = '';
  it('refuses a statement whose balances do not add up; Accounts only', async () => {
    await expect(importIt([line(d(-10), 500000, 500000, 'x'), line(d(-9), 200000, 600000, 'y')])).rejects.toThrow(/Line 2: the balance does not add up/);
    await expect(importIt([line(d(-10), 500000, 500000, 'x')], sha(), md)).rejects.toBeInstanceOf(ForbiddenError);
  });

  it('imports; the equal amount + equal UTR line is matched at once; the same file or lines are refused', async () => {
    const file = sha();
    const lines = [line(d(-10), 500000, 500000, 'neft-s8b-001'), line(d(-9), 200000, 700000, 'UTR-OTHER-9'), line(d(-8), -590, 699410, null, 'SMS CHARGES')];
    const r = await importIt(lines, file);
    expect(r).toMatchObject({ lines: 3, autoMatched: 1 });
    await expect(importIt(lines, file)).rejects.toThrow(/imported before/);
    await expect(importIt([lines[2]!])).rejects.toThrow(/imported before/);
    const det = await bankAccountDetail(t.db, md.actor, bankId);
    expect(det.unmatched.map((l) => l.description)).toEqual(['NEFT', 'SMS CHARGES']);
    nearLineId = det.unmatched[0]!.id; chargeLineId = det.unmatched[1]!.id;
    expect(det.lastMapping).toEqual(MAP);
  });

  it('a near match: candidates by amount and date; one proposes, the same person cannot confirm, another does; unmatch keeps the row', async () => {
    const c = await matchCandidates(t.db, acc1.actor, nearLineId);
    expect(c).toHaveLength(1);
    expect(c[0]).toMatchObject({ reference: 'NEFT-S8B-002', sameReference: false });
    const { matchId } = await proposeBankMatch(t.db, acc1.actor, { lineId: nearLineId, entryId: c[0]!.entryId });
    await expect(confirmBankMatch(t.db, acc1.actor, { matchId })).rejects.toBeInstanceOf(TwoPersonViolation);
    await confirmBankMatch(t.db, acc2.actor, { matchId });
    await unmatchBankLine(t.db, acc2.actor, { matchId, reason: 'Wrong investor' });
    const again = await proposeBankMatch(t.db, acc2.actor, { lineId: nearLineId, entryId: c[0]!.entryId });
    await confirmBankMatch(t.db, acc1.actor, { matchId: again.matchId });
    expect(await t.db.select().from(bankMatches).where(eq(bankMatches.lineId, nearLineId))).toHaveLength(2);
    await expect(t.db.delete(bankMatches).where(eq(bankMatches.id, matchId))).rejects.toMatchObject({ cause: { message: expect.stringMatching(/never deleted/) } });
  });

  it('a bank charge is posted from its line and matched; then nothing is left to match', async () => {
    await expect(postBankLine(t.db, acc1.actor, { lineId: chargeLineId, kind: 'INTEREST', branchId })).rejects.toThrow(/money into the account/);
    await postBankLine(t.db, acc1.actor, { lineId: chargeLineId, kind: 'CHARGE', branchId });
    expect((await bankAccountDetail(t.db, acc1.actor, bankId)).unmatched).toHaveLength(0);
    const [bal] = (await t.db.execute(sql`SELECT sum(CASE WHEN e.side = 'DR' THEN e.amount_paise ELSE -e.amount_paise END)::text AS b FROM ledger_entries e WHERE e.account_id = ${bankId}`)).rows as { b: string }[];
    expect(BigInt(bal!.b)).toBe(69_941_000n); // book = bank: ₹6,99,410
  });

  it('the next statement must start where the last ended; statementFigure reads the closing balance or PENDING', async () => {
    await expect(importIt([line(d(-7), 1000, 701000, null)])).rejects.toMatchObject({ cause: { message: expect.stringMatching(/add the missing statement/) } });
    expect(await statementFigure(t.db, bankId, d(-9))).toEqual({ closingPaise: 70_000_000n });
    expect(await statementFigure(t.db, bankId, d(-11))).toEqual({ closingPaise: 0n });
    expect(await statementFigure(t.db, bankId, d(-1))).toBe('PENDING');
  });
});
