// Owner: 3b track C. What part release, closing and hand-back read about a loan: the loan with its customer's branch
// and concern, its events and its pinned scheme version — the inputs of the servicing engine (one derivation, 3a I3:
// the same rows deriveLoanBalances reads). Also the plain refusal for a scheme missing a rule (AM-15), the customer's
// credit in the loan's concern (shown, never netted), the latest approved gold rate (appraisal.maxRateAgeDays) and the
// loan's ledger subledger.
import {
  and, asc, concerns, customerCreditEntries, customers, desc, eq, goldRates, inArray, ledgerAccounts, ledgerEntries, loanEvents, loans, lte, schemeVersions, sql,
  type DbOrTx,
} from '@mmgc/db';
import {
  EngineRuleRequiredError, GoldRateMissingError, formatINR, LoanEventError, SchemeConfigError, accountCode, addDays, isChargeableSchemeConfig, parseStoredSchemeConfig,
  type ApprovedGoldRate, type LoanEventLike, type LoanSource, type LoanStatus, type LoanType, type ServicingOptions, type StoredSchemeConfig,
} from '@mmgc/domain';
import { NotFoundError, SettingNotSetError, ValidationError, branchScope, getRequiredSetting, type Actor, type Permission } from '@mmgc/platform';
import { approvedGoldRatesOn, dayLabel } from './appraisal';

export interface ServicingLoan {
  id: string;
  subHead: string;
  customerId: string;
  customerName: string;
  customerCid: string;
  concernId: string;
  concernCode: string;
  /** The customer's branch (the loan's branch for scoping, postings and action items). */
  branchId: string;
  type: LoanType;
  status: LoanStatus;
  source: LoanSource;
  loanDate: string | null;
  goldLotId: string | null;
  openingAnchor: 'AS_OF_DATE' | 'ORIGINAL_LOAN_DATE' | null;
  schemeId: string | null;
  schemeVersion: number | null;
  events: LoanEventLike[];
}

/**
 * The loan and its events (ascending seq). `lock` takes the loan row FOR UPDATE first (lock order: loans before lots,
 * credit, counters and the audit row). NotFound when it does not exist.
 */
export async function loadServicingLoan(db: DbOrTx, loanId: string, opts: { lock?: boolean } = {}): Promise<ServicingLoan> {
  if (!/^[0-9a-f-]{36}$/i.test(loanId)) throw new NotFoundError('This loan was not found.');
  if (opts.lock) {
    const [locked] = await db.select({ id: loans.id }).from(loans).where(eq(loans.id, loanId)).for('update');
    if (!locked) throw new NotFoundError('This loan was not found.');
  }
  const [row] = await db
    .select({
      id: loans.id, subHead: loans.subHead, customerId: loans.customerId, customerName: customers.fullName, customerCid: customers.cid,
      concernId: loans.concernId, concernCode: concerns.code, branchId: customers.branchId, type: loans.type, status: loans.status,
      source: loans.source, loanDate: loans.loanDate, goldLotId: loans.goldLotId, openingAnchor: loans.openingAnchor, schemeId: loans.schemeId,
      schemeVersion: loans.schemeVersion,
    })
    .from(loans)
    .innerJoin(customers, eq(customers.id, loans.customerId))
    .innerJoin(concerns, eq(concerns.id, loans.concernId))
    .where(eq(loans.id, loanId));
  if (!row) throw new NotFoundError('This loan was not found.');
  const events = await db
    .select({
      id: loanEvents.id, seq: loanEvents.seq, kind: loanEvents.kind, eventDate: loanEvents.eventDate, principalPaise: loanEvents.principalPaise,
      interestPaise: loanEvents.interestPaise, payload: loanEvents.payload,
    })
    .from(loanEvents).where(eq(loanEvents.loanId, loanId)).orderBy(asc(loanEvents.seq));
  return { ...row, openingAnchor: row.openingAnchor ?? null, events };
}

/** The loan in the actor's branch scope for `permission` (NotFound otherwise — never says it exists elsewhere). */
export async function scopedServicingLoan(
  db: DbOrTx, actor: Actor, loanId: string, permission: Permission, opts: { lock?: boolean } = {},
): Promise<ServicingLoan> {
  const loan = await loadServicingLoan(db, loanId, opts);
  const scope = branchScope(actor, permission);
  if (scope && loan.branchId !== scope) throw new NotFoundError('This loan was not found.');
  return loan;
}

/** The pinned scheme version's rules for the engine (chargeable, AM-15: a loan keeps its figures under an old version). */
export async function servicingScheme(db: DbOrTx, loan: ServicingLoan): Promise<StoredSchemeConfig> {
  if (!loan.schemeId || loan.schemeVersion === null) {
    throw new ValidationError(loan.source === 'IMPORT'
      ? 'This imported loan has no scheme yet. An MD must assign its scheme before it can be serviced.'
      : 'This loan has no scheme, so its figures cannot be worked out.');
  }
  const [v] = await db.select({ config: schemeVersions.config }).from(schemeVersions)
    .where(and(eq(schemeVersions.schemeId, loan.schemeId), eq(schemeVersions.version, loan.schemeVersion)));
  if (!v) throw new NotFoundError('This loan’s scheme version was not found.');
  let stored: StoredSchemeConfig;
  try {
    stored = parseStoredSchemeConfig(v.config);
  } catch (e) {
    if (e instanceof SchemeConfigError) throw new ValidationError('This loan’s scheme version cannot be read. Ask an MD to check the scheme.');
    throw e;
  }
  if (!isChargeableSchemeConfig(stored)) {
    throw new ValidationError('This loan’s scheme version is missing rules, so its figures cannot be worked out. An MD must open the scheme, choose them and save a new version.');
  }
  return stored;
}

/**
 * The engine options of this loan: an imported loan's opening anchor (the MD's choice); never the part-month option
 * (that rule comes from the scheme version, AM-15).
 */
export function servicingOptionsOf(loan: ServicingLoan): ServicingOptions {
  if (loan.source !== 'IMPORT') return {};
  if (loan.openingAnchor === null) {
    throw new ValidationError('This imported loan has no opening anchor yet. An MD must assign its scheme before it can be serviced.');
  }
  return loan.openingAnchor === 'AS_OF_DATE'
    ? { openingAnchor: { kind: 'AS_OF_DATE' } }
    : { openingAnchor: { kind: 'ORIGINAL_LOAN_DATE', loanDate: loan.loanDate ?? '' } };
}

/**
 * Runs an engine call and turns its refusals into plain messages (AM-15): a scheme missing a rule MMGC still has to
 * confirm, or events the engine cannot read — never a 500 and never ₹0.
 */
export function withEngine<T>(fn: () => T): T {
  try {
    return fn();
  } catch (e) {
    if (e instanceof EngineRuleRequiredError) {
      throw new ValidationError(
        'This loan’s scheme is missing a rule MMGC still has to confirm (how the rest of a part month is charged). An MD must open the scheme, choose it and save a new version; then try again.',
      );
    }
    if (e instanceof LoanEventError) throw new ValidationError(`This loan’s figures cannot be worked out: ${e.message}`);
    throw e;
  }
}

/** The customer's credit balance in this concern (customer_credit_entries): shown on a quote, never netted from it. */
export async function customerCreditPaise(db: DbOrTx, customerId: string, concernId: string): Promise<bigint> {
  const [r] = await db.select({ total: sql<string>`coalesce(sum(${customerCreditEntries.deltaPaise}), 0)` })
    .from(customerCreditEntries)
    .where(and(eq(customerCreditEntries.customerId, customerId), eq(customerCreditEntries.concernId, concernId)));
  return BigInt(r?.total ?? '0');
}

/**
 * The latest approved gold rate for `purities` on or before `today`, no older than appraisal.maxRateAgeDays (required,
 * no default — refused with its message while unset; the same reading as booking). One rate date for all purities.
 */
export async function latestApprovedRates(db: DbOrTx, purities: readonly number[], today: string): Promise<ApprovedGoldRate[]> {
  let maxAge: number;
  try {
    maxAge = await getRequiredSetting(db, 'appraisal.maxRateAgeDays');
  } catch (e) {
    if (e instanceof SettingNotSetError) throw new ValidationError(e.message);
    throw e;
  }
  const needed = [...new Set(purities)];
  const oldest = addDays(today, -maxAge);
  const dates = await db.selectDistinct({ d: goldRates.rateDate }).from(goldRates)
    .where(and(eq(goldRates.status, 'APPROVED'), inArray(goldRates.purity, needed), lte(goldRates.rateDate, today)))
    .orderBy(desc(goldRates.rateDate)).limit(maxAge + 1);
  for (const { d } of dates) {
    if (d < oldest) break;
    const rates = await approvedGoldRatesOn(db, d, needed);
    if (rates.length === needed.length) return rates;
  }
  throw new ValidationError(
    `No gold rate has been approved for every purity of these jewels since ${dayLabel(oldest)} (the rate may be at most ${maxAge} day(s) old). Ask an MD to approve today’s rate.`,
  );
}

/** Re-exported for callers that value gold (valueGold throws it for a purity with no rate). */
export { GoldRateMissingError };

/** A loan's subledger: what its principal, interest receivable and penal receivable accounts hold for it (DR − CR). */
export interface LoanSubledger {
  principalPaise: bigint;
  interestReceivablePaise: bigint;
  penalReceivablePaise: bigint;
  /** Final review m-C2: an EMI loan's charges receivable (0 for gold). */
  feeReceivablePaise: bigint;
}

export async function loanSubledger(db: DbOrTx, loan: Pick<ServicingLoan, 'id' | 'concernCode' | 'type'>): Promise<LoanSubledger> {
  const codes = {
    principalPaise: accountCode.loanPrincipal(loan.concernCode, loan.type),
    interestReceivablePaise: accountCode.interestReceivable(loan.concernCode, loan.type),
    penalReceivablePaise: accountCode.penalReceivable(loan.concernCode, loan.type),
    feeReceivablePaise: accountCode.feeReceivable(loan.concernCode, loan.type),
  };
  const rows = await db
    .select({
      code: ledgerAccounts.code,
      net: sql<string>`coalesce(sum(CASE WHEN ${ledgerEntries.side} = 'DR' THEN ${ledgerEntries.amountPaise} ELSE -${ledgerEntries.amountPaise} END), 0)`,
    })
    .from(ledgerEntries)
    .innerJoin(ledgerAccounts, eq(ledgerAccounts.id, ledgerEntries.accountId))
    .where(and(eq(ledgerEntries.loanId, loan.id), inArray(ledgerAccounts.code, Object.values(codes))))
    .groupBy(ledgerAccounts.code);
  const of = (code: string) => BigInt(rows.find((r) => r.code === code)?.net ?? '0');
  return {
    principalPaise: of(codes.principalPaise), interestReceivablePaise: of(codes.interestReceivablePaise), penalReceivablePaise: of(codes.penalReceivablePaise),
    feeReceivablePaise: of(codes.feeReceivablePaise),
  };
}

/** Money in a message: "₹91,350.00" (paise always shown). */
export const rupees = (paise: bigint): string => formatINR(paise, { paise: 'always' });

/** "1 Dec 2026". */
export const shownDate = dayLabel;
