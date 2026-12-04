// Stage 7 · D4 — investments running at go-live (plan §4 D "opening investments (interest from per setting; this year's
// TDS so far)"). Investment enters each one from the old register (with its scan): amount, rate, tenure, frequency, the
// original start date, what interest was already paid — up to a date or an amount, per investments.openingInterestFrom —
// and this financial year's interest and TDS before go-live. Accounts (≠ the person who entered it) confirms it against
// the register: the full schedule is built from the original start, the lines already paid are marked paid (before
// go-live, no payout of ours), the deposit is posted as an opening balance (Dr opening balances, Cr the investor's
// deposit), and the payout runs carry on from the first unpaid line. Before confirmation a wrong entry is cancelled.
import { and, eq, inArray, investmentScheduleLines, investments, investors, sql, type DbOrTx } from '@mmgc/db';
import {
  INVESTOR_FILE_KEY, PAYOUT_FREQUENCIES, financialYearStart, investmentTermsSchema, investorInterestSchedule, payoutWorkingDay,
  type PayoutFrequency, type ScheduleLine,
} from '@mmgc/domain';
import { ensureAccount, post } from '@mmgc/ledger';
import {
  ConflictError, NotFoundError, ValidationError, assertCan, assertDifferentPeople, can, completeActionItemsByDedupeKey, createActionItem,
  getRequiredSetting, getSetting, parseInput, recordAudit, type Actor,
} from '@mmgc/platform';
import { z } from 'zod';
import { investmentHolidays, nextInvestmentRef } from './investments';
import { lockInvestor } from './investors';

const uuid = z.uuid();
const isoDate = z.iso.date('Enter a date');
const paiseStr = z.string().regex(/^(0|[1-9][0-9]{0,14})$/, 'Enter the amount');
const istToday = (now = new Date()) => new Date(now.getTime() + 330 * 60_000).toISOString().slice(0, 10);
const OPENING_EQUITY = 'OPENING_EQUITY_INVESTORS';

const registerSchema = z.object({
  investorId: uuid,
  amountPaise: z.string().regex(/^[1-9][0-9]{0,14}$/, 'Enter the amount'),
  rateBpsPerYear: z.number().int().min(1, 'Enter the rate').max(10000),
  tenureMonths: z.number().int().min(1).max(240),
  frequency: z.enum(PAYOUT_FREQUENCIES, 'Choose the payout frequency'),
  startDate: isoDate,
  oldRef: z.string().trim().min(1, 'Enter the old register number').max(60),
  /** PAID_UP_TO: interest paid up to this date (a payout date of the schedule, or the start date when nothing was paid). */
  paidUpTo: isoDate.nullable(),
  /** START_DATE: the interest paid so far, in paise (whole payouts of the schedule). */
  paidPaise: paiseStr.nullable(),
  fyInterestPaise: paiseStr,
  fyTdsPaise: paiseStr,
  fileKey: z.string(),
}).strict();

/** Which schedule lines were paid before go-live: by date (due on or before paidUpTo) or by amount (whole lines, in order). */
export function openingPaidLines(lines: readonly ScheduleLine[], rule: 'PAID_UP_TO' | 'START_DATE', paidUpTo: string | null, paidPaise: bigint | null): number {
  if (rule === 'PAID_UP_TO') {
    if (paidUpTo === null) throw new ValidationError('Enter the date interest is paid up to (Settings: opening investments earn from the paid-up-to date).', { paidUpTo: 'Enter the date' });
    const n = lines.filter((l) => l.dueDate <= paidUpTo).length;
    if (n > 0 ? lines[n - 1]!.dueDate !== paidUpTo : paidUpTo !== lines[0]!.periodFrom) throw new ValidationError(`Paid up to must be a payout date of the schedule (${lines.slice(0, 4).map((l) => l.dueDate).join(', ')} …), or the start date if nothing was paid.`, { paidUpTo: 'A payout date' });
    return n;
  }
  if (paidPaise === null) throw new ValidationError('Enter the interest paid so far (Settings: opening investments earn from the start date less what was paid).', { paidPaise: 'Enter the amount' });
  let left = paidPaise; let n = 0;
  while (n < lines.length && left >= lines[n]!.interestPaise && lines[n]!.principalPaise === 0n && left > 0n) { left -= lines[n]!.interestPaise; n++; }
  if (left !== 0n) throw new ValidationError('The interest paid so far does not add up to whole payouts of the schedule — check the register.', { paidPaise: 'Whole payouts only' });
  return n;
}

/** investments.record — Investment enters an investment running at go-live. Refused until investments.openingInterestFrom and investments.terms are set. */
export async function registerOpeningInvestment(db: DbOrTx, actor: Actor, input: unknown): Promise<{ investmentId: string; ref: string }> {
  assertCan(actor, 'investments.record');
  const inp = parseInput(registerSchema, input);
  const rule = await getRequiredSetting(db, 'investments.openingInterestFrom');
  const terms = await getRequiredSetting(db, 'investments.terms');
  const today = istToday();
  if (inp.startDate > today) throw new ValidationError('An opening investment started before go-live.', { startDate: 'Not in the future' });
  if (BigInt(inp.fyTdsPaise) > BigInt(inp.fyInterestPaise)) throw new ValidationError('The TDS this year is more than the interest this year.', { fyTdsPaise: 'Check the amount' });
  const lines = investorInterestSchedule({ principalPaise: BigInt(inp.amountPaise), rateBpsPerYear: inp.rateBpsPerYear, startDate: inp.startDate, tenureMonths: inp.tenureMonths, frequency: inp.frequency, terms });
  if (lines.at(-1)!.dueDate <= today) throw new ValidationError('This investment has already matured; repay or renew it outside the opening list.', { tenureMonths: 'Already matured' });
  openingPaidLines(lines, rule, inp.paidUpTo, inp.paidPaise === null ? null : BigInt(inp.paidPaise));
  return db.transaction(async (tx) => {
    const v = await lockInvestor(tx, actor, inp.investorId, 'investments.record');
    if (v.status !== 'ACTIVE') throw new ValidationError('This investor cannot have an investment entered now.');
    if (INVESTOR_FILE_KEY.exec(inp.fileKey)?.[1] !== v.id) throw new ValidationError('Upload the register page or agreement again (the file does not belong to this investor).', { fileKey: 'Upload the scan' });
    const eq0 = await ensureAccount(tx, { code: OPENING_EQUITY, name: 'Opening balances (investor deposits at go-live)', type: 'EQUITY', kind: 'OTHER' });
    const ref = await nextInvestmentRef(tx);
    const [row] = await tx.insert(investments).values({
      ref, investorId: v.id, branchId: v.branchId, amountPaise: BigInt(inp.amountPaise), rateBpsPerYear: inp.rateBpsPerYear, cardRateBps: null, tenureMonths: inp.tenureMonths,
      frequency: inp.frequency, terms, mode: 'BANK', intoAccountId: eq0.id, paymentRef: inp.oldRef, claimedDate: inp.startDate, receiptDate: inp.startDate,
      recordedBy: actor.staffId, opening: true, openingPaidUpTo: rule === 'PAID_UP_TO' ? inp.paidUpTo : null, openingPaidPaise: rule === 'START_DATE' ? BigInt(inp.paidPaise!) : null,
      openingFyStart: financialYearStart(today), openingFyInterestPaise: BigInt(inp.fyInterestPaise), openingFyTdsPaise: BigInt(inp.fyTdsPaise), openingFileKey: inp.fileKey,
    }).returning({ id: investments.id });
    const id = row!.id;
    await createActionItem(tx, {
      kind: 'funding.openingInvestmentToConfirm', assigneeRole: 'ACCOUNTS', branchId: v.branchId, entityType: 'investment', entityId: id,
      href: `/investments/${id}`, params: { ref, name: v.fullName, oldRef: inp.oldRef }, dedupeKey: `investment.openingToConfirm:${id}`,
    });
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'investment.opening_registered', entityType: 'investment', entityId: id,
      after: { ref, oldRef: inp.oldRef, amountPaise: inp.amountPaise, rateBpsPerYear: inp.rateBpsPerYear, startDate: inp.startDate, rule, paidUpTo: inp.paidUpTo, paidPaise: inp.paidPaise, fyInterestPaise: inp.fyInterestPaise, fyTdsPaise: inp.fyTdsPaise },
      ip: actor.ip,
    });
    return { investmentId: id, ref };
  });
}

/**
 * investments.confirm — Accounts (≠ who entered it) confirms an opening investment against the register: the schedule from
 * the original start, the lines paid before go-live marked paid, the deposit posted as an opening balance.
 */
export async function confirmOpeningInvestment(db: DbOrTx, actor: Actor, input: unknown): Promise<{ investmentId: string; lines: number; paidBefore: number }> {
  assertCan(actor, 'investments.confirm');
  const inp = parseInput(z.object({ investmentId: uuid }).strict(), input);
  const rule = await getRequiredSetting(db, 'investments.openingInterestFrom');
  const notices = await getSetting(db, 'investments.notices');
  return db.transaction(async (tx) => {
    const [i] = await tx.select().from(investments).where(eq(investments.id, inp.investmentId)).for('update');
    if (!i || !can(actor, 'investments.confirm', { branchId: i.branchId })) throw new NotFoundError('This investment was not found.');
    if (!i.opening || i.status !== 'RECORDED') throw new ConflictError('This is not an opening investment waiting for confirmation.');
    assertDifferentPeople(i.recordedBy, actor.staffId, 'enter and confirm the same opening investment');
    const terms = investmentTermsSchema.parse(i.terms);
    const lines = investorInterestSchedule({ principalPaise: i.amountPaise, rateBpsPerYear: i.rateBpsPerYear, startDate: i.claimedDate, tenureMonths: i.tenureMonths, frequency: i.frequency as PayoutFrequency, terms });
    const paidBefore = openingPaidLines(lines, i.openingPaidUpTo !== null ? 'PAID_UP_TO' : 'START_DATE', i.openingPaidUpTo, i.openingPaidPaise);
    const maturityDate = lines.at(-1)!.dueDate;
    const hol = await investmentHolidays(tx, i.claimedDate, maturityDate);
    const [v] = await tx.select({ fullName: investors.fullName, ref: investors.ref }).from(investors).where(eq(investors.id, i.investorId));
    await ensureAccount(tx, { code: `INVESTOR_DEPOSIT:${i.ref}`, name: `Investment ${i.ref} · ${v!.fullName} (${v!.ref})`, type: 'LIABILITY', kind: 'INVESTOR_DEPOSIT', branchId: i.branchId });
    const t = await post(tx, actor, {
      kind: 'OPENING_BALANCE', businessDate: istToday(), branchId: i.branchId, source: { type: 'opening_investment', id: i.id },
      narration: `Investment ${i.ref} running at go-live (old register ${i.paymentRef}) · ${v!.fullName} (${v!.ref})`,
      entries: [{ accountCode: OPENING_EQUITY, side: 'DR', amountPaise: i.amountPaise }, { accountCode: `INVESTOR_DEPOSIT:${i.ref}`, side: 'CR', amountPaise: i.amountPaise }],
    });
    await tx.update(investments).set({
      status: 'CONFIRMED', confirmedBy: actor.staffId, confirmedAt: new Date(), moneyDate: i.claimedDate, startDate: i.claimedDate, maturityDate, receiptTransactionId: t.transactionId,
      version: i.version + 1,
    }).where(eq(investments.id, i.id));
    await tx.insert(investmentScheduleLines).values(lines.map((l) => ({
      investmentId: i.id, seq: l.seq, periodFrom: l.periodFrom, periodTo: l.periodTo, dueDate: l.dueDate, payDate: payoutWorkingDay(l.dueDate, hol, notices.holiday),
      days: l.days, interestPaise: l.interestPaise, principalPaise: l.principalPaise, basis: l.basis,
    })));
    if (paidBefore > 0) {
      await tx.update(investmentScheduleLines).set({ status: 'PAID' })
        .where(and(eq(investmentScheduleLines.investmentId, i.id), sql`${investmentScheduleLines.seq} <= ${lines[paidBefore - 1]!.seq}`));
    }
    await completeActionItemsByDedupeKey(tx, `investment.openingToConfirm:${i.id}`, actor.staffId);
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'investment.opening_confirmed', entityType: 'investment', entityId: i.id,
      after: { status: 'CONFIRMED', lines: lines.length, paidBefore, maturityDate, transactionId: t.transactionId, rule }, ip: actor.ip,
    });
    return { investmentId: i.id, lines: lines.length, paidBefore };
  });
}

/** For preparePayoutRun's TDS: interest and TDS of the financial year before go-live, per opening investment of these investors. */
export async function openingTdsSoFar(db: DbOrTx, investorIds: string[], fromFy: string): Promise<{ investorId: string; investmentId: string; fy: string; interestPaise: bigint; tdsPaise: bigint }[]> {
  if (investorIds.length === 0) return [];
  const rows = await db.select({
    investorId: investments.investorId, investmentId: investments.id, fy: investments.openingFyStart, interestPaise: investments.openingFyInterestPaise, tdsPaise: investments.openingFyTdsPaise,
  }).from(investments).where(and(eq(investments.opening, true), inArray(investments.investorId, investorIds), sql`${investments.openingFyStart} >= ${fromFy}`,
    sql`${investments.status} IN ('CONFIRMED', 'MATURED', 'CLOSED')`));
  return rows.map((r) => ({ investorId: r.investorId, investmentId: r.investmentId, fy: r.fy!, interestPaise: r.interestPaise!, tdsPaise: r.tdsPaise! }));
}
