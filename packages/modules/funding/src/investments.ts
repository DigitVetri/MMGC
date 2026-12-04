// Stage 7 · D — investments (PDF §7.7 "recorded by two people … payout schedules generated automatically"; DV 7.196,
// 7.205, 7.207, 7.209). Investment records each new money as a new investment, with the terms in force snapshotted;
// an MD approves when investments.approvalLimits or a rate off the card asks for it (INVESTMENT_IN); Accounts (≠ the
// recorder) confirms the money against the bank line with the date it reached the bank, and only then is the receipt
// posted (Dr MMGC's bank / cash, Cr the investor's deposit) and the payout schedule built. Before confirmation a
// recording that does not match is cancelled with a reason; nothing is posted.
import {
  and, asc, counters, desc, eq, gte, holidays, inArray, investmentScheduleLines, investments, investors, ledgerAccounts, lte, requests, sql, staff, type DbOrTx,
} from '@mmgc/db';
import {
  INVESTMENT_MONEY_MODES, PAYOUT_FREQUENCIES, addDays, cardRateBps, interestStartDate, investmentTermsSchema, investorInterestSchedule, payoutWorkingDay,
  type InvestmentStatus, type InvestmentTerms, type PayoutFrequency,
} from '@mmgc/domain';
import { ensureAccount, post } from '@mmgc/ledger';
import {
  ConflictError, NotFoundError, ValidationError, assertCan, assertDifferentPeople, can, completeActionItemsByDedupeKey, createActionItem,
  getRequiredSetting, getSetting, getSettingStrict, parseInput, recordAudit, type Actor,
} from '@mmgc/platform';
import { closeToCompleteItem, raiseRequest } from '@mmgc/workflow';
import { z } from 'zod';
import { lockInvestor } from './investors';

const uuid = z.uuid();
const isoDate = z.iso.date('Enter a date');
const istToday = (now = new Date()) => new Date(now.getTime() + 330 * 60_000).toISOString().slice(0, 10);

const recordSchema = z.object({
  investorId: uuid,
  amountPaise: z.string().regex(/^[1-9][0-9]{0,14}$/, 'Enter the amount'),
  rateBpsPerYear: z.number().int().min(1, 'Enter the rate').max(10000),
  tenureMonths: z.number().int().min(1).max(240),
  frequency: z.enum(PAYOUT_FREQUENCIES, 'Choose the payout frequency'),
  mode: z.enum(INVESTMENT_MONEY_MODES, 'Choose how the money came'),
  intoAccountId: uuid,
  paymentRef: z.string().trim().min(3, 'Enter the transfer reference').max(60),
  claimedDate: isoDate,
  receiptDate: isoDate,
}).strict();
const confirmSchema = z.object({ investmentId: uuid, moneyDate: isoDate }).strict();
const cancelSchema = z.object({ investmentId: uuid, reason: z.string().trim().min(3, 'Write a few words').max(1000) }).strict();

export async function nextInvestmentRef(tx: DbOrTx): Promise<string> {
  await tx.insert(counters).values({ name: 'investment.ref', nextValue: 1 }).onConflictDoNothing();
  const [r] = await tx.update(counters).set({ nextValue: sql`${counters.nextValue} + 1` }).where(eq(counters.name, 'investment.ref'))
    .returning({ issued: sql<number>`${counters.nextValue} - 1` });
  return `INVT${String(r!.issued).padStart(5, '0')}`;
}

const isSenior = (dob: string | null, on: string) => dob !== null && `${Number(on.slice(0, 4)) - 60}${on.slice(4)}` >= dob;

/**
 * investments.record — Investment records an investment (a new one each time money comes — DV 7.196). Refused until
 * the terms, rates and approval settings are set; the amount, tenure and frequency must be ones the terms offer; the rate
 * the card's when rates are by card. Cash only when the CA's rule allows it, below cash.limits. Accounts is asked to
 * confirm; an MD first when the amount or an off-card rate needs one.
 */
export async function recordInvestment(db: DbOrTx, actor: Actor, input: unknown): Promise<{ investmentId: string; ref: string; needsMd: boolean }> {
  assertCan(actor, 'investments.record');
  const inp = parseInput(recordSchema, input);
  const terms = await getRequiredSetting(db, 'investments.terms');
  const rates = await getRequiredSetting(db, 'investments.rates');
  const approval = await getRequiredSetting(db, 'investments.approvalLimits');
  const amount = BigInt(inp.amountPaise);
  const today = istToday();
  if (inp.claimedDate > today || inp.receiptDate > today) throw new ValidationError('Not a future date.', { claimedDate: 'Not in the future' });
  if (amount < BigInt(terms.minAmountPaise)) throw new ValidationError('Below the smallest investment MMGC takes (Settings: investment terms).', { amountPaise: 'Below the minimum' });
  if (terms.maxAmountPaise !== null && amount > BigInt(terms.maxAmountPaise)) throw new ValidationError('Above the largest investment MMGC takes (Settings: investment terms).', { amountPaise: 'Above the maximum' });
  if (!terms.tenureMonths.includes(inp.tenureMonths)) throw new ValidationError(`MMGC offers tenures of ${terms.tenureMonths.join(', ')} months.`, { tenureMonths: 'Not a tenure on offer' });
  if (!terms.frequencies.includes(inp.frequency)) throw new ValidationError('MMGC does not offer this payout frequency (Settings: investment terms).', { frequency: 'Not on offer' });
  if (inp.mode === 'CASH') {
    const cash = await getSetting(db, 'funding.cashAllowed');
    if (!cash) throw new ValidationError('Investor money in cash waits for the CA\'s rule (Settings: funding cash). Record a bank transfer.', { mode: 'Not allowed yet' });
    if (cash.investorMoneyIn !== 'CASH_BELOW_LIMIT') throw new ValidationError('Investor money is taken by bank transfer only (Settings: funding cash).', { mode: 'Bank only' });
    const limits = await getSettingStrict(db, 'cash.limits');
    if (amount >= BigInt(limits.receiptBlockAtPaise)) throw new ValidationError('Cash at or above the legal limit is not taken (Settings: cash limits).', { amountPaise: 'Too much in cash' });
  }
  return db.transaction(async (tx) => {
    const v = await lockInvestor(tx, actor, inp.investorId, 'investments.record');
    if (v.status !== 'ACTIVE') throw new ValidationError('This investor cannot invest now.');
    if (!v.kycVerifiedAt) throw new ValidationError('Compliance must verify the investor\'s KYC first.');
    const tds = await getSetting(tx, 'tds.investor');
    if (tds && tds.noPan === 'BLOCK' && v.panStatus === 'NONE') throw new ValidationError('An investor without a PAN cannot invest (Settings: TDS).');
    const [acc] = await tx.select({ id: ledgerAccounts.id, kind: ledgerAccounts.kind, unavailable: ledgerAccounts.unavailable, branchId: ledgerAccounts.branchId }).from(ledgerAccounts).where(eq(ledgerAccounts.id, inp.intoAccountId));
    const wantKind = inp.mode === 'CASH' ? 'CASH' : 'BANK';
    if (!acc || acc.kind !== wantKind || acc.unavailable) throw new ValidationError(inp.mode === 'CASH' ? 'Choose the cash account the money went into.' : 'Choose the MMGC bank account the money reached.', { intoAccountId: 'Choose an account' });
    const card = rates.mode === 'NEGOTIATED' ? null : cardRateBps(rates, amount, inp.tenureMonths, isSenior(v.dateOfBirth, today));
    if (rates.mode !== 'NEGOTIATED' && card === null) throw new ValidationError('The rate card has no rate for this amount and tenure (Settings: investment rates).', { rateBpsPerYear: 'No card rate' });
    if (rates.mode === 'CARD' && inp.rateBpsPerYear !== card) throw new ValidationError(`The card's rate is ${(card! / 100).toFixed(2)} % a year (Settings: investment rates).`, { rateBpsPerYear: 'Use the card\'s rate' });
    const reasons: ('AMOUNT' | 'RATE_OFF_CARD')[] = [];
    if (approval.mdApproval === 'ALWAYS' || (approval.mdApproval === 'ABOVE' && amount > BigInt(approval.abovePaise!))) reasons.push('AMOUNT');
    if (rates.mode === 'CARD_DEFAULT' && inp.rateBpsPerYear !== card) reasons.push('RATE_OFF_CARD');
    const ref = await nextInvestmentRef(tx);
    const [inv] = await tx.insert(investments).values({
      ref, investorId: v.id, branchId: v.branchId, amountPaise: amount, rateBpsPerYear: inp.rateBpsPerYear, cardRateBps: card, tenureMonths: inp.tenureMonths,
      frequency: inp.frequency, terms, mode: inp.mode, intoAccountId: acc.id, paymentRef: inp.paymentRef, claimedDate: inp.claimedDate, receiptDate: inp.receiptDate,
      recordedBy: actor.staffId,
    }).returning({ id: investments.id });
    const id = inv!.id;
    if (reasons.length > 0) {
      const r = await raiseRequest(tx, actor, {
        type: 'INVESTMENT_IN', subject: { type: 'INVESTOR', id: v.id }, amountPaise: inp.amountPaise,
        data: { investorId: v.id, investmentId: id, amountPaise: inp.amountPaise, rateBpsPerYear: inp.rateBpsPerYear, cardRateBps: card, reasons },
      });
      await tx.update(investments).set({ status: 'AWAITING_APPROVAL', approvalRequestId: r.requestId, version: 2 }).where(eq(investments.id, id));
    }
    await createActionItem(tx, {
      kind: 'funding.investmentToConfirm', assigneeRole: 'ACCOUNTS', branchId: v.branchId, entityType: 'investment', entityId: id,
      href: `/investments/${id}`, params: { ref, name: v.fullName }, dedupeKey: `investment.toConfirm:${id}`,
    });
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'investment.recorded', entityType: 'investment', entityId: id,
      after: { ref, investorId: v.id, amountPaise: inp.amountPaise, rateBpsPerYear: inp.rateBpsPerYear, cardRateBps: card, tenureMonths: inp.tenureMonths, frequency: inp.frequency, mode: inp.mode, mdApproval: reasons },
      ip: actor.ip,
    });
    return { investmentId: id, ref, needsMd: reasons.length > 0 };
  });
}

async function lockInvestment(tx: DbOrTx, actor: Actor, investmentId: string, permission: Parameters<typeof can>[1]) {
  if (!uuid.safeParse(investmentId).success) throw new NotFoundError('This investment was not found.');
  const [i] = await tx.select().from(investments).where(eq(investments.id, investmentId)).for('update');
  if (!i || !can(actor, permission, { branchId: i.branchId })) throw new NotFoundError('This investment was not found.');
  return i;
}

export async function investmentHolidays(db: DbOrTx, from: string, to: string): Promise<Set<string>> {
  const rows = await db.select({ d: holidays.date }).from(holidays).where(and(gte(holidays.date, addDays(from, -31)), lte(holidays.date, addDays(to, 31))));
  return new Set(rows.map((r) => r.d));
}

/**
 * investments.confirm — Accounts (≠ the recorder) confirms the money reached MMGC on `moneyDate` (from the bank line —
 * DV 7.205, 7.209; that date counts, not the recording date). Waits for the MD when the INVESTMENT_IN request is open.
 * Interest runs per investments.terms.interestFrom; the schedule is built from the terms snapshotted at recording, with
 * pay dates moved off Sundays / holidays (investments.notices.holiday). Ledger INVESTMENT_RECEIPT.
 */
export async function confirmInvestment(db: DbOrTx, actor: Actor, input: unknown): Promise<{ investmentId: string; lines: number; transactionId: string }> {
  assertCan(actor, 'investments.confirm');
  const inp = parseInput(confirmSchema, input);
  if (inp.moneyDate > istToday()) throw new ValidationError('Not a future date.', { moneyDate: 'Not in the future' });
  const notices = await getSetting(db, 'investments.notices');
  return db.transaction(async (tx) => {
    const i = await lockInvestment(tx, actor, inp.investmentId, 'investments.confirm');
    if (i.status !== 'RECORDED' && i.status !== 'AWAITING_APPROVAL') throw new ConflictError('This investment is not waiting for confirmation.');
    if (i.opening) throw new ConflictError('An investment running at go-live is confirmed against the old register (opening investments).');
    assertDifferentPeople(i.recordedBy, actor.staffId, 'record and confirm the same investment');
    let request: { id: string; status: string; withdrawnAt: Date | null } | undefined;
    if (i.approvalRequestId) {
      [request] = await tx.select({ id: requests.id, status: requests.status, withdrawnAt: requests.withdrawnAt }).from(requests).where(eq(requests.id, i.approvalRequestId));
      if (request?.status !== 'COMPLETED' || request.withdrawnAt) throw new ValidationError('An MD must approve this investment first.');
    }
    const terms: InvestmentTerms = investmentTermsSchema.parse(i.terms);
    const startDate = interestStartDate(terms.interestFrom, inp.moneyDate, i.receiptDate);
    const lines = investorInterestSchedule({ principalPaise: i.amountPaise, rateBpsPerYear: i.rateBpsPerYear, startDate, tenureMonths: i.tenureMonths, frequency: i.frequency as PayoutFrequency, terms });
    const maturityDate = lines.at(-1)!.dueDate;
    const hol = await investmentHolidays(tx, startDate, maturityDate);
    const [v] = await tx.select({ fullName: investors.fullName, ref: investors.ref }).from(investors).where(eq(investors.id, i.investorId));
    const [into] = await tx.select({ code: ledgerAccounts.code, unavailable: ledgerAccounts.unavailable }).from(ledgerAccounts).where(eq(ledgerAccounts.id, i.intoAccountId));
    if (!into || into.unavailable) throw new ValidationError('The account the money went into is marked unavailable; ask Accounts to correct the recording.');
    await ensureAccount(tx, { code: `INVESTOR_DEPOSIT:${i.ref}`, name: `Investment ${i.ref} · ${v!.fullName} (${v!.ref})`, type: 'LIABILITY', kind: 'INVESTOR_DEPOSIT', branchId: i.branchId });
    const t = await post(tx, actor, {
      kind: 'INVESTMENT_RECEIPT', businessDate: inp.moneyDate, branchId: i.branchId, source: { type: 'investment', id: i.id },
      narration: `Investment ${i.ref}: money in from ${v!.ref} (${i.paymentRef})`,
      entries: [{ accountCode: into.code, side: 'DR', amountPaise: i.amountPaise }, { accountCode: `INVESTOR_DEPOSIT:${i.ref}`, side: 'CR', amountPaise: i.amountPaise }],
    });
    await tx.update(investments).set({
      status: 'CONFIRMED', confirmedBy: actor.staffId, confirmedAt: new Date(), moneyDate: inp.moneyDate, startDate, maturityDate, receiptTransactionId: t.transactionId, version: i.version + 1,
    }).where(eq(investments.id, i.id));
    await tx.insert(investmentScheduleLines).values(lines.map((l) => ({
      investmentId: i.id, seq: l.seq, periodFrom: l.periodFrom, periodTo: l.periodTo, dueDate: l.dueDate, payDate: payoutWorkingDay(l.dueDate, hol, notices.holiday),
      days: l.days, interestPaise: l.interestPaise, principalPaise: l.principalPaise, basis: l.basis,
    })));
    if (request) await closeToCompleteItem(tx, request.id, actor.staffId);
    await completeActionItemsByDedupeKey(tx, `investment.toConfirm:${i.id}`, actor.staffId);
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'investment.confirmed', entityType: 'investment', entityId: i.id,
      before: { status: i.status }, after: { status: 'CONFIRMED', moneyDate: inp.moneyDate, startDate, maturityDate, lines: lines.length, transactionId: t.transactionId }, ip: actor.ip,
    });
    return { investmentId: i.id, lines: lines.length, transactionId: t.transactionId };
  });
}

/**
 * investments.confirm (Accounts) or the recorder — a recording that does not match the bank is cancelled with a reason
 * before confirmation; nothing was posted. (A confirmed investment whose money is reversed is cancelled from the start
 * by two people — D3.)
 */
export async function cancelRecordedInvestment(db: DbOrTx, actor: Actor, input: unknown): Promise<{ investmentId: string }> {
  if (!can(actor, 'investments.confirm')) assertCan(actor, 'investments.record');
  const inp = parseInput(cancelSchema, input);
  return db.transaction(async (tx) => {
    const i = await lockInvestment(tx, actor, inp.investmentId, can(actor, 'investments.confirm') ? 'investments.confirm' : 'investments.record');
    if (i.status !== 'RECORDED' && i.status !== 'AWAITING_APPROVAL') throw new ConflictError('Only an investment not yet confirmed is cancelled here.');
    if (!can(actor, 'investments.confirm') && i.recordedBy !== actor.staffId) throw new NotFoundError('This investment was not found.');
    await tx.update(investments).set({ status: 'CANCELLED', cancelledBy: actor.staffId, cancelledAt: new Date(), cancelReason: inp.reason, version: i.version + 1 }).where(eq(investments.id, i.id));
    await completeActionItemsByDedupeKey(tx, `investment.toConfirm:${i.id}`, actor.staffId);
    if (i.opening) await completeActionItemsByDedupeKey(tx, `investment.openingToConfirm:${i.id}`, actor.staffId);
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'investment.cancelled', entityType: 'investment', entityId: i.id, before: { status: i.status }, after: { status: 'CANCELLED' }, reason: inp.reason, ip: actor.ip });
    return { investmentId: i.id };
  });
}

// ---------------------------------------------------------------------------------------------------------------- reads

export interface InvestmentRow {
  id: string; ref: string; investorId: string; investorName: string; investorRef: string; amountPaise: bigint; rateBpsPerYear: number; tenureMonths: number;
  frequency: PayoutFrequency; status: InvestmentStatus; recordedAt: Date; startDate: string | null; maturityDate: string | null;
}

/** investors.view — investments (branch-scoped), newest first; optionally one status. */
export async function listInvestments(db: DbOrTx, actor: Actor, query: { status?: InvestmentStatus[]; opening?: boolean } = {}): Promise<InvestmentRow[]> {
  assertCan(actor, 'investors.view');
  const rows = await db.select({
    id: investments.id, ref: investments.ref, investorId: investments.investorId, investorName: investors.fullName, investorRef: investors.ref, amountPaise: investments.amountPaise,
    rateBpsPerYear: investments.rateBpsPerYear, tenureMonths: investments.tenureMonths, frequency: investments.frequency, status: investments.status, recordedAt: investments.recordedAt,
    startDate: investments.startDate, maturityDate: investments.maturityDate, branchId: investments.branchId,
  }).from(investments).innerJoin(investors, eq(investors.id, investments.investorId))
    .where(and(query.status?.length ? inArray(investments.status, query.status) : undefined, query.opening === undefined ? undefined : eq(investments.opening, query.opening))).orderBy(desc(investments.recordedAt)).limit(500);
  return rows.filter((r) => can(actor, 'investors.view', { branchId: r.branchId })).map(({ branchId: _b, ...r }) => r as InvestmentRow);
}

export interface InvestmentDetail {
  investment: typeof investments.$inferSelect;
  terms: InvestmentTerms;
  investor: { id: string; ref: string; fullName: string; phone: string; whatsappConsent: boolean };
  recordedByName: string; confirmedByName: string | null; intoAccountName: string;
  request: { id: string; ref: string; status: string } | null;
  lines: (typeof investmentScheduleLines.$inferSelect)[];
}

/** investors.view — one investment with its schedule. */
export async function getInvestment(db: DbOrTx, actor: Actor, investmentId: string): Promise<InvestmentDetail> {
  assertCan(actor, 'investors.view');
  if (!uuid.safeParse(investmentId).success) throw new NotFoundError('This investment was not found.');
  const [i] = await db.select().from(investments).where(eq(investments.id, investmentId));
  if (!i || !can(actor, 'investors.view', { branchId: i.branchId })) throw new NotFoundError('This investment was not found.');
  const [[v], [rec], conf, [acc], req, lines] = await Promise.all([
    db.select({ id: investors.id, ref: investors.ref, fullName: investors.fullName, phone: investors.phone, consent: investors.whatsappConsentAt }).from(investors).where(eq(investors.id, i.investorId)),
    db.select({ name: staff.name }).from(staff).where(eq(staff.id, i.recordedBy)),
    i.confirmedBy ? db.select({ name: staff.name }).from(staff).where(eq(staff.id, i.confirmedBy)) : Promise.resolve([]),
    db.select({ name: ledgerAccounts.name }).from(ledgerAccounts).where(eq(ledgerAccounts.id, i.intoAccountId)),
    i.approvalRequestId ? db.select({ id: requests.id, ref: requests.ref, status: requests.status }).from(requests).where(eq(requests.id, i.approvalRequestId)) : Promise.resolve([]),
    db.select().from(investmentScheduleLines).where(eq(investmentScheduleLines.investmentId, i.id)).orderBy(asc(investmentScheduleLines.seq)),
  ]);
  return {
    investment: i, terms: investmentTermsSchema.parse(i.terms),
    investor: { id: v!.id, ref: v!.ref, fullName: v!.fullName, phone: v!.phone, whatsappConsent: v!.consent !== null },
    recordedByName: rec!.name, confirmedByName: conf[0]?.name ?? null, intoAccountName: acc?.name ?? '', request: req[0] ?? null, lines,
  };
}

/** investments.record — MMGC's bank accounts (and branch cash accounts) investor money may come into. */
export async function investmentMoneyAccounts(db: DbOrTx, actor: Actor): Promise<{ id: string; name: string; kind: 'BANK' | 'CASH' }[]> {
  assertCan(actor, 'investments.record');
  const rows = await db.select({ id: ledgerAccounts.id, name: ledgerAccounts.name, kind: ledgerAccounts.kind, branchId: ledgerAccounts.branchId }).from(ledgerAccounts)
    .where(and(inArray(ledgerAccounts.kind, ['BANK', 'CASH']), eq(ledgerAccounts.unavailable, false))).orderBy(asc(ledgerAccounts.kind), asc(ledgerAccounts.name));
  return rows.filter((r) => r.kind === 'BANK' || (r.branchId !== null && can(actor, 'investments.record', { branchId: r.branchId })))
    .map((r) => ({ id: r.id, name: r.name, kind: r.kind as 'BANK' | 'CASH' }));
}
