// Owner: 3b track A (new file). What a gold loan's servicing needs from the database, in one place: the loan (locked),
// its events and pinned scheme version, the engine's dues (servicingDues / settlementQuote — one derivation, 3a I3), the
// ledger's receivables so far, and interest recognition as the DIFFERENCE (3a money M-7). Engine refusals become plain
// messages (AM-15: EngineRuleRequiredError is never a 500 and never ₹0).
//
// For H / the controller: `goldServicingDues` is the body dues-provider.ts's `goldLoanDues` stub waits for (contract §12
// "Merging s3b-engine"); `planGoldPayment` is the gold half of `planPayment`.
import {
  and, asc, concerns, customers, eq, ledgerAccounts, ledgerEntries, ledgerTransactions, loanEvents, loans, payouts, schemeVersions, sql, type DbOrTx, type Tx,
} from '@mmgc/db';
import {
  EngineRuleRequiredError, LoanEventError, SchemeConfigError, accountCode, interestToRecognise, parseStoredSchemeConfig, paymentPlan,
  servicingDues, settlementQuote, schemeConfigForAccrual,
  type AllocationBucket, type ExcessChoice, type LoanEventLike, type LoanType, type PaymentPlan, type ServicingDues, type ServicingOptions,
  type StoredSchemeConfig,
} from '@mmgc/domain';
import { post, ensureServicingAccounts, postFeeRecognition, postInterestRecognition, type LoanPostingContext } from '@mmgc/ledger';
import { ConflictError, NotFoundError, ValidationError, type Actor } from '@mmgc/platform';
import type { LoanDues, PaymentSplitPlan } from './types-3b';

/** The loan columns servicing reads (customer branch = the loan's branch for scoping, cash and receipts). */
export interface ServicingLoan {
  id: string;
  subHead: string;
  type: LoanType;
  status: 'OPEN' | 'REVIEW' | 'CLOSED';
  source: 'NATIVE' | 'IMPORT';
  customerId: string;
  customerName: string;
  customerCid: string;
  concernId: string;
  concernCode: string;
  branchId: string;
  loanDate: string | null;
  openingAnchor: 'AS_OF_DATE' | 'ORIGINAL_LOAN_DATE' | null;
  schemeId: string | null;
  schemeVersion: number | null;
  goldLotId: string | null;
}

/** Plain refusals shared by every servicing screen (product owner 2 Dec: an imported loan waits for its scheme). */
export const SERVICING_MESSAGES = {
  notFound: 'This loan was not found.',
  closed: 'This loan is closed.',
  review: 'This imported loan is still being reviewed. Finish the import review before taking money on it.',
  schemeNotAssigned:
    'This imported loan has no scheme yet, so its interest cannot be worked out. An MD must assign its scheme (Imported loans) before any payment or other change is recorded on it.',
  openingNotPosted:
    'This imported loan’s opening balance is not in the ledger yet. Ask Accounts to post the opening balances (Ledger → Opening balances) first.',
  schemeUnreadable: 'This loan’s scheme settings cannot be read. Ask an MD to open the scheme and save it again.',
  eventsUnreadable: 'This loan’s history cannot be read, so nothing can be recorded on it. Ask IT to check it (quote the loan number).',
  engineRule:
    'This loan’s scheme is missing a rule MMGC still has to confirm (how the rest of a part month is charged). An MD must open the scheme, choose it and save a new version before this loan can be serviced.',
} as const;

const loanColumns = {
  id: loans.id, subHead: loans.subHead, type: loans.type, status: loans.status, source: loans.source, customerId: loans.customerId,
  customerName: customers.fullName, customerCid: customers.cid, concernId: loans.concernId, concernCode: concerns.code, branchId: customers.branchId,
  loanDate: loans.loanDate, openingAnchor: loans.openingAnchor, schemeId: loans.schemeId, schemeVersion: loans.schemeVersion, goldLotId: loans.goldLotId,
};

/** The loan (FOR UPDATE of the loans row when `lock`), or NotFoundError. Callers check the actor's branch. */
export async function servicingLoan(db: DbOrTx, loanId: string, opts: { lock?: boolean } = {}): Promise<ServicingLoan> {
  if (opts.lock) {
    // Lock the loans row only (AM-6: loans after the request / payment row, before credit and counters).
    const [locked] = await db.select({ id: loans.id }).from(loans).where(eq(loans.id, loanId)).for('update');
    if (!locked) throw new NotFoundError(SERVICING_MESSAGES.notFound);
  }
  const [l] = await db.select(loanColumns).from(loans)
    .innerJoin(customers, eq(customers.id, loans.customerId))
    .innerJoin(concerns, eq(concerns.id, loans.concernId))
    .where(eq(loans.id, loanId));
  if (!l) throw new NotFoundError(SERVICING_MESSAGES.notFound);
  return l as ServicingLoan;
}

/** The posting dimensions of a loan on a business date. */
export const postingContext = (l: ServicingLoan, businessDate: string): LoanPostingContext => ({
  loanId: l.id, subHead: l.subHead, concernId: l.concernId, concernCode: l.concernCode, loanType: l.type, branchId: l.branchId, businessDate,
});

/**
 * Refuses a loan that cannot take money or another servicing event: closed, under import review, or an imported loan
 * whose scheme (and opening anchor) an MD has not assigned yet (product owner 2 Dec; AM-7 I2).
 */
export function assertServiceable(l: ServicingLoan): void {
  if (l.status === 'CLOSED') throw new ConflictError(SERVICING_MESSAGES.closed);
  if (l.status === 'REVIEW') throw new ConflictError(SERVICING_MESSAGES.review);
  if (l.source === 'IMPORT' && (l.schemeId === null || l.schemeVersion === null || l.openingAnchor === null)) {
    throw new ConflictError(SERVICING_MESSAGES.schemeNotAssigned);
  }
}

/** Every event of the loan, in order (the id is needed: a REVERSAL names the event it reverses). */
export async function loanEventsOf(db: DbOrTx, loanId: string): Promise<(LoanEventLike & { id: string })[]> {
  return db.select({
    id: loanEvents.id, seq: loanEvents.seq, kind: loanEvents.kind, eventDate: loanEvents.eventDate, principalPaise: loanEvents.principalPaise,
    interestPaise: loanEvents.interestPaise, payload: loanEvents.payload,
  }).from(loanEvents).where(eq(loanEvents.loanId, loanId)).orderBy(asc(loanEvents.seq));
}

/**
 * The events still in force: neither a REVERSAL nor reversed by one (the engine leaves both out the same way). Final
 * review C-1 / I-17 / C-4: back-dating and reversal refuse when one of these comes after the payment.
 */
export function liveEvents<T extends { id: string; kind: string; payload: unknown }>(events: readonly T[]): T[] {
  const reversed = new Set(events.filter((e) => e.kind === 'REVERSAL').map((e) => (e.payload as { reversesEventId?: string } | null)?.reversesEventId));
  return events.filter((e) => e.kind !== 'REVERSAL' && !reversed.has(e.id));
}

/** The next free seq of the loan's events (the loan row is locked by the caller). */
export async function nextEventSeq(db: DbOrTx, loanId: string): Promise<number> {
  const [r] = await db.select({ max: sql<number | null>`max(${loanEvents.seq})` }).from(loanEvents).where(eq(loanEvents.loanId, loanId));
  return Number(r?.max ?? 0) + 1;
}

/** The pinned scheme version, parsed (chargeable — not necessarily bookable: AM-15). */
export async function pinnedScheme(db: DbOrTx, l: ServicingLoan): Promise<StoredSchemeConfig> {
  if (l.schemeId === null || l.schemeVersion === null) throw new ConflictError(l.source === 'IMPORT' ? SERVICING_MESSAGES.schemeNotAssigned : SERVICING_MESSAGES.schemeUnreadable);
  const [sv] = await db.select({ config: schemeVersions.config }).from(schemeVersions)
    .where(and(eq(schemeVersions.schemeId, l.schemeId), eq(schemeVersions.version, l.schemeVersion)));
  if (!sv) throw new ValidationError(SERVICING_MESSAGES.schemeUnreadable);
  try {
    const s = parseStoredSchemeConfig(sv.config);
    schemeConfigForAccrual(s);
    return s;
  } catch (e) {
    if (e instanceof SchemeConfigError) throw new ValidationError(SERVICING_MESSAGES.schemeUnreadable);
    throw e;
  }
}

/** The engine options of a loan: an imported loan's opening anchor (its scheme assignment). Never the engine-test option for the I-2 part-month rule (AM-15): the scheme version holds it. */
export function servicingOptions(l: ServicingLoan): ServicingOptions {
  if (l.source !== 'IMPORT' || l.openingAnchor === null) return {};
  return {
    openingAnchor: l.openingAnchor === 'AS_OF_DATE' ? { kind: 'AS_OF_DATE' } : { kind: 'ORIGINAL_LOAN_DATE', loanDate: l.loanDate ?? '' },
  };
}

/** Runs an engine call; EngineRuleRequiredError / LoanEventError become plain refusals (AM-15). */
export function engine<T>(fn: () => T): T {
  try {
    return fn();
  } catch (e) {
    if (e instanceof EngineRuleRequiredError) throw new ValidationError(SERVICING_MESSAGES.engineRule);
    if (e instanceof LoanEventError) {
      if (/already closed/i.test(e.message)) throw new ConflictError(SERVICING_MESSAGES.closed);
      throw new ValidationError(SERVICING_MESSAGES.eventsUnreadable);
    }
    if (e instanceof SchemeConfigError) throw new ValidationError(SERVICING_MESSAGES.schemeUnreadable);
    throw e;
  }
}

export interface GoldEngineState {
  loan: ServicingLoan;
  events: (LoanEventLike & { id: string })[];
  scheme: StoredSchemeConfig;
  opts: ServicingOptions;
  order: AllocationBucket[];
}

/** The engine's inputs for a gold loan. */
export async function goldEngineState(db: DbOrTx, l: ServicingLoan): Promise<GoldEngineState> {
  if (l.type !== 'GOLD') throw new ValidationError('Only a gold loan is serviced by the gold servicing engine.');
  // Final review m-A4: one after the other — inside a transaction `db` is one connection (pg 9 refuses overlap).
  const scheme = await pinnedScheme(db, l);
  const events = await loanEventsOf(db, l.id);
  return { loan: l, events, scheme, opts: servicingOptions(l), order: [...scheme.config.allocationOrder] };
}

/** The engine's dues: ordinary (servicingDues) or for settling the loan today (settlementQuote — closing rules, AM-17). */
export function goldDues(s: GoldEngineState, asOf: string, mode: 'ORDINARY' | 'SETTLEMENT', creditPaise = 0n): ServicingDues {
  return engine(() => (mode === 'SETTLEMENT'
    ? settlementQuote(s.events, s.scheme, asOf, { customerCreditPaise: creditPaise }, s.opts)
    : servicingDues(s.events, s.scheme, asOf, s.opts)));
}

/** ServicingDues → the contract's LoanDues (one counter screen for every loan type). */
export function loanDuesFromEngine(l: ServicingLoan, d: ServicingDues, order: readonly AllocationBucket[]): LoanDues {
  const due = [
    { bucket: 'INTEREST' as const, paise: d.interestDuePaise },
    { bucket: 'PENAL' as const, paise: d.penalDuePaise },
  ];
  const explain = d.accrual.breakdown.map((x) => x.formula);
  return {
    loanId: l.id, loanType: l.type, asOf: d.asOf, due, totalDuePaise: d.interestDuePaise + d.penalDuePaise,
    outstanding: [...due, { bucket: 'PRINCIPAL', paise: d.principalPaise }], totalOutstandingPaise: d.totalPaise,
    allocationOrder: [...order], explain,
  };
}

/** For H (dues-provider.ts goldLoanDues): a gold loan's dues from the servicing engine. */
export async function goldServicingDues(db: DbOrTx, loanId: string, asOf: string): Promise<LoanDues> {
  const l = await servicingLoan(db, loanId);
  assertServiceable(l);
  const s = await goldEngineState(db, l);
  return loanDuesFromEngine(l, goldDues(s, asOf, 'ORDINARY'), s.order);
}

/** For H (dues-provider.ts planPayment, gold half): the engine's paymentPlan as the contract's PaymentSplitPlan. */
export function planGoldPayment(dues: LoanDues, amountPaise: bigint, excessChoice: ExcessChoice | null): { plan: PaymentPlan; split: PaymentSplitPlan } {
  const of = (b: string) => dues.outstanding.find((x) => x.bucket === b)?.paise ?? 0n;
  const plan = paymentPlan(amountPaise, { interestDuePaise: of('INTEREST'), penalDuePaise: of('PENAL'), principalPaise: of('PRINCIPAL') },
    dues.allocationOrder.filter((b): b is AllocationBucket => b !== 'FEES'), { excessChoice });
  if (!plan.ok) return { plan, split: { lines: [], excessPaise: plan.excessPaise, explain: [plan.message] } };
  return {
    plan,
    split: {
      lines: [
        { bucket: 'INTEREST', paise: plan.split.interestPaise }, { bucket: 'PENAL', paise: plan.split.penalPaise },
        { bucket: 'PRINCIPAL', paise: plan.split.principalPaise },
      ],
      excessPaise: plan.excessPaise,
      explain: plan.lines.map((x) => x.text),
    },
  };
}

// ---------- ledger: receivables so far, and recognition as the difference (3a money M-7) ----------

/** What the ledger holds as receivable on this loan (interest, penal): Σ DR − Σ CR of its receivable accounts' lines. */
export async function ledgerReceivables(db: DbOrTx, l: ServicingLoan): Promise<{ interestPaise: bigint; penalPaise: bigint; feesPaise: bigint }> {
  const codes = [
    accountCode.interestReceivable(l.concernCode, l.type), accountCode.penalReceivable(l.concernCode, l.type), accountCode.feeReceivable(l.concernCode, l.type),
  ];
  const rows = await db.select({
    code: ledgerAccounts.code,
    net: sql<string>`coalesce(sum(CASE WHEN ${ledgerEntries.side} = 'DR' THEN ${ledgerEntries.amountPaise} ELSE -${ledgerEntries.amountPaise} END), 0)`,
  }).from(ledgerEntries)
    .innerJoin(ledgerAccounts, eq(ledgerAccounts.id, ledgerEntries.accountId))
    .where(and(eq(ledgerEntries.loanId, l.id), sql`${ledgerAccounts.code} IN (${sql.join(codes.map((c) => sql`${c}`), sql`, `)})`))
    .groupBy(ledgerAccounts.code);
  const of = (c: string) => BigInt(rows.find((r) => r.code === c)?.net ?? '0');
  return { interestPaise: of(codes[0]!), penalPaise: of(codes[1]!), feesPaise: of(codes[2]!) };
}

/** M2 C-7: the refusal while a top-up's money may already have left (its payout prepared, not yet checked or cancelled). */
export const TOP_UP_PAYOUT_IN_FLIGHT_MESSAGE =
  'A top-up of this loan is being paid out (its payout is prepared and waits for the check). Accounts must check or cancel that payout before anything else is recorded on this loan.';

/**
 * M2 C-7: refuses while a TOPUP payout of the loan is PREPARED — the money may have left at prepare, and the top-up is
 * booked at the check on the figures approved; a payment, closing, part release or renewal in between would make the
 * check refuse after the money left. Call it after the loan row is locked (prepare locks the same row, AM-6).
 */
export async function assertNoTopUpPayoutInFlight(db: DbOrTx, loanId: string): Promise<void> {
  const [p] = await db.select({ id: payouts.id }).from(payouts)
    .where(and(eq(payouts.loanId, loanId), eq(payouts.purpose, 'TOPUP'), eq(payouts.status, 'PREPARED'))).limit(1);
  if (p) throw new ConflictError(TOP_UP_PAYOUT_IN_FLIGHT_MESSAGE);
}

/** Whether an imported loan's opening balance has been posted (its OPENING_BALANCE event consumed by the ledger). */
export async function openingBalancePosted(db: DbOrTx, loanId: string): Promise<boolean> {
  const [ob] = await db.select({ id: loanEvents.id, principalPaise: loanEvents.principalPaise, interestPaise: loanEvents.interestPaise })
    .from(loanEvents).where(and(eq(loanEvents.loanId, loanId), eq(loanEvents.kind, 'OPENING_BALANCE')));
  if (!ob) return true;
  if (ob.principalPaise === 0n && ob.interestPaise === 0n) return true;
  const [t] = await db.select({ id: ledgerTransactions.id }).from(ledgerTransactions)
    .where(and(eq(ledgerTransactions.loanId, loanId), eq(ledgerTransactions.sourceType, 'loan_event'), eq(ledgerTransactions.sourceId, ob.id))).limit(1);
  return !!t;
}

/**
 * Recognises interest and penal up to `dues` (the engine's figures as of the event) — the difference from what the
 * ledger already holds (interestToRecognise; negative = take that much back). Posts 0–2 drafts with `source`; returns
 * their transaction ids (interest first). Call inside the business transaction, BEFORE the event's own posting.
 */
export async function recogniseInterestInTx(
  tx: Tx, actor: Actor | null, l: ServicingLoan, dues: { interestPaise: bigint; penalPaise: bigint; feesPaise?: bigint }, businessDate: string,
  source: { type: string; id: string },
): Promise<{
  transactionIds: string[]; interestPaise: bigint; penalPaise: bigint; feesPaise: bigint;
  /** M2 I-1: the first INTEREST_CHARGE / PENAL_CHARGE posted (a payment names it; a charge-only recognition names none). */
  interestTransactionId: string | null;
}> {
  const held = await ledgerReceivables(tx, l);
  const interestPaise = interestToRecognise(dues.interestPaise, held.interestPaise);
  const penalPaise = interestToRecognise(dues.penalPaise, held.penalPaise);
  // H: EMI charges (late charges are derived, never stored) are recognised the same way — the difference between the
  // charges due and the fee receivable (stored charges such as a foreclosure charge are already in it). Gold: none.
  const feesPaise = l.type === 'GOLD' || dues.feesPaise === undefined ? 0n : interestToRecognise(dues.feesPaise, held.feesPaise);
  const drafts = [
    ...postInterestRecognition({ ...postingContext(l, businessDate), interestPaise, penalPaise, source }),
    ...postFeeRecognition({ ...postingContext(l, businessDate), feesPaise, source }),
  ];
  if (drafts.length > 0) await ensureServicingAccounts(tx, { concernId: l.concernId, concernCode: l.concernCode, loanType: l.type });
  const transactionIds: string[] = [];
  let interestTransactionId: string | null = null;
  for (const d of drafts) {
    const id = (await post(tx, actor, d)).transactionId;
    transactionIds.push(id);
    if (interestTransactionId === null && (d.kind === 'INTEREST_CHARGE' || d.kind === 'PENAL_CHARGE')) interestTransactionId = id;
  }
  return { transactionIds, interestPaise, penalPaise, feesPaise, interestTransactionId };
}
