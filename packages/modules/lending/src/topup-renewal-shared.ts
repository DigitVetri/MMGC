// Owner: 3b track B. What top-up and renewal both read about a loan — one loader, one rate lookup, one way to call the
// servicing engine (one derivation, 3a I3): the loan's events and pinned scheme version, its gold lot's jewels, the
// latest approved gold rate within appraisal.maxRateAgeDays, the engine's refusals as plain messages (AM-15), and what
// the ledger already holds as the loan's interest / penal receivable (for the difference posting, 3a M-7).
import {
  actionItems, and, asc, concerns, customers, desc, eq, goldRates, inArray, isNull, jewels, ledgerAccounts, ledgerEntries, loanEvents, loans, lte, requests,
  schemeVersions, schemes, sql, type DbOrTx,
} from '@mmgc/db';
import {
  EngineRuleRequiredError, LoanEventError, SchemeConfigError, accountCode, addDays, isChargeableSchemeConfig, parseStoredSchemeConfig,
  schemeConfigForAccrual, valueGold, type ApprovedGoldRate, type JewelMeasure, type LoanEventLike, type OpeningAnchor, type SchemeCandidate,
  type StoredSchemeConfig,
} from '@mmgc/domain';
import {
  NotFoundError, SettingNotSetError, ValidationError, assertCan, branchScope, getRequiredSetting, type Actor, type Permission,
} from '@mmgc/platform';
import { approvedGoldRatesOn, dayLabel } from './appraisal';
import { SERVICING_MESSAGES, openingBalancePosted } from './servicing-state';

/** A gold loan as top-up and renewal read it (the customer's branch is the loan's branch). */
export interface ServicedLoan {
  id: string;
  customerId: string;
  customerName: string;
  customerCid: string;
  customerLanguage: string;
  marketingOptIn: boolean;
  branchId: string;
  concernId: string;
  concernCode: string;
  /** M2 I-15: whether the loan's concern still lends (G-1: no new lending under a switched-off concern). */
  concernActive: boolean;
  subHead: string;
  status: 'OPEN' | 'REVIEW' | 'CLOSED';
  source: 'NATIVE' | 'IMPORT';
  loanDate: string | null;
  openingAnchor: OpeningAnchor | null;
  goldLotId: string | null;
  scheme: { schemeId: string; schemeVersion: number; code: string; name: string; active: boolean; stored: StoredSchemeConfig } | null;
  events: LoanEventLike[];
}

const NOT_FOUND = 'This loan was not found.';

/**
 * The loan with its events and pinned scheme version. Checks `permission` in the loan's branch (a loan outside the
 * person's branches is "not found"). `lock` takes the loan row FOR UPDATE (AM-6: loans after the request, before lots).
 */
export async function loadServicedLoan(
  db: DbOrTx, actor: Actor, permission: Permission, loanId: string, opts: { lock?: boolean } = {},
): Promise<ServicedLoan> {
  assertCan(actor, permission);
  const scope = branchScope(actor, permission);
  const q = db.select({ l: loans, c: { name: customers.fullName, cid: customers.cid, branchId: customers.branchId, language: customers.preferredLanguage, optIn: customers.marketingOptIn }, concernCode: concerns.code, concernActive: concerns.active })
    .from(loans).innerJoin(customers, eq(customers.id, loans.customerId)).innerJoin(concerns, eq(concerns.id, loans.concernId))
    .where(and(eq(loans.id, loanId), scope ? eq(customers.branchId, scope) : undefined));
  const [row] = opts.lock ? await q.for('update', { of: loans }) : await q;
  if (!row || row.l.type !== 'GOLD') throw new NotFoundError(NOT_FOUND);
  assertCan(actor, permission, { branchId: row.c.branchId });
  return withSchemeAndEvents(db, row.l, { ...row.c, concernCode: row.concernCode, concernActive: row.concernActive });
}

async function withSchemeAndEvents(
  db: DbOrTx, l: typeof loans.$inferSelect,
  c: { name: string; cid: string; branchId: string; language: string; optIn: boolean; concernCode: string; concernActive: boolean },
): Promise<ServicedLoan> {
  let scheme: ServicedLoan['scheme'] = null;
  if (l.schemeId && l.schemeVersion !== null) {
    const [sv] = await db.select({ config: schemeVersions.config, code: schemes.code, name: schemes.name, active: schemes.active })
      .from(schemeVersions).innerJoin(schemes, eq(schemes.id, schemeVersions.schemeId))
      .where(and(eq(schemeVersions.schemeId, l.schemeId), eq(schemeVersions.version, l.schemeVersion)));
    if (sv) {
      try {
        scheme = { schemeId: l.schemeId, schemeVersion: l.schemeVersion, code: sv.code, name: sv.name, active: sv.active, stored: parseStoredSchemeConfig(sv.config) };
      } catch (e) {
        if (!(e instanceof SchemeConfigError)) throw e;
        throw new ValidationError('This loan’s scheme version could not be read. Ask IT to check the scheme.');
      }
    }
  }
  const events = await db.select({
    id: loanEvents.id, seq: loanEvents.seq, kind: loanEvents.kind, eventDate: loanEvents.eventDate, principalPaise: loanEvents.principalPaise,
    interestPaise: loanEvents.interestPaise, payload: loanEvents.payload,
  }).from(loanEvents).where(eq(loanEvents.loanId, l.id)).orderBy(asc(loanEvents.seq));
  return {
    id: l.id, customerId: l.customerId, customerName: c.name, customerCid: c.cid, customerLanguage: c.language, marketingOptIn: c.optIn,
    branchId: c.branchId, concernId: l.concernId, concernCode: c.concernCode, concernActive: c.concernActive, subHead: l.subHead, status: l.status, source: l.source,
    // M2 I-13 / C-8: the stored anchor is the MD's choice ('AS_OF_DATE' | 'ORIGINAL_LOAN_DATE'); the engine takes its own
    // shape (with the original loan date) — the raw string was passed before, so an imported loan's figures were wrong.
    loanDate: l.loanDate, openingAnchor: anchorOf(l.openingAnchor, l.loanDate), goldLotId: l.goldLotId, scheme, events,
  };
}

/** The engine's opening anchor of an imported loan from the stored choice (null while not chosen). */
export function anchorOf(stored: string | null, loanDate: string | null): OpeningAnchor | null {
  if (stored === 'AS_OF_DATE') return { kind: 'AS_OF_DATE' };
  if (stored === 'ORIGINAL_LOAN_DATE') return { kind: 'ORIGINAL_LOAN_DATE', loanDate: loanDate ?? '' };
  return null;
}

/** Every open native-or-assigned gold loan with a gold lot, in `branchId` (null = all branches) — the lists' candidates. */
export async function openGoldLoansWithLot(db: DbOrTx, branchId: string | null): Promise<ServicedLoan[]> {
  const rows = await db.select({ l: loans, c: { name: customers.fullName, cid: customers.cid, branchId: customers.branchId, language: customers.preferredLanguage, optIn: customers.marketingOptIn }, concernCode: concerns.code, concernActive: concerns.active })
    .from(loans).innerJoin(customers, eq(customers.id, loans.customerId)).innerJoin(concerns, eq(concerns.id, loans.concernId))
    .where(and(eq(loans.type, 'GOLD'), eq(loans.status, 'OPEN'), sql`${loans.goldLotId} IS NOT NULL`, sql`${loans.schemeId} IS NOT NULL`,
      branchId ? eq(customers.branchId, branchId) : undefined))
    .orderBy(asc(loans.subHead));
  const out: ServicedLoan[] = [];
  for (const r of rows) {
    try {
      out.push(await withSchemeAndEvents(db, r.l, { ...r.c, concernCode: r.concernCode, concernActive: r.concernActive }));
    } catch (e) {
      if (!(e instanceof ValidationError)) throw e; // an unreadable scheme is left out of a list, never shown as ₹0
    }
  }
  return out;
}

/**
 * What a top-up or a renewal (both lend on the loan) needs before any figure is worked out: M2 I-15 the loan's concern
 * still lends (G-1, as booking re-checks); M2 C-8 an imported loan's opening balance is in the ledger (else the opening
 * interest would be recognised as income here and posted again by the opening run — payments refuse it the same way).
 */
export async function assertLendable(db: DbOrTx, loan: ServicedLoan): Promise<void> {
  if (!loan.concernActive) throw new ValidationError('This loan’s concern has been switched off, so nothing more can be lent on it.');
  if (loan.source === 'IMPORT' && !(await openingBalancePosted(db, loan.id))) throw new ValidationError(SERVICING_MESSAGES.openingNotPosted);
}

/** The scheme the engine charges the loan by; refuses a loan with none (an imported loan before its scheme is assigned). */
export function pinnedScheme(loan: ServicedLoan): NonNullable<ServicedLoan['scheme']> {
  if (!loan.scheme) throw new ValidationError('This loan has no scheme yet. An MD must assign one before it can be topped up or renewed.');
  if (!isChargeableSchemeConfig(loan.scheme.stored)) {
    throw new ValidationError('This loan’s scheme version was saved before every interest rule existed. Ask IT to check the scheme.');
  }
  return loan.scheme;
}

/** The pinned version as an eligibility candidate (used whether or not the scheme is still offered for new loans). */
export function pinnedCandidate(loan: ServicedLoan): SchemeCandidate {
  const s = pinnedScheme(loan);
  return { schemeId: s.schemeId, schemeVersion: s.schemeVersion, code: s.code, name: s.name, active: true, bookable: true, config: schemeConfigForAccrual(s.stored) };
}

/** The engine options of a loan: an imported loan's opening anchor (AM-15: never the part-month option). */
export const engineOptions = (loan: ServicedLoan): { openingAnchor?: OpeningAnchor } =>
  (loan.source === 'IMPORT' && loan.openingAnchor ? { openingAnchor: loan.openingAnchor } : {});

/** AM-15: the engine's refusal of a missing scheme rule, as a plain message (never a 500, never ₹0). */
export const MISSING_SCHEME_RULE_MESSAGE =
  'This loan’s scheme is missing a rule MMGC still has to confirm (how a part month is charged after days charged by days). An MD must open the scheme, choose it and save a new version.';

/** Runs an engine calculation; its refusals become ValidationErrors with plain messages. */
export function fromEngine<T>(fn: () => T): T {
  try {
    return fn();
  } catch (e) {
    if (e instanceof EngineRuleRequiredError) throw new ValidationError(MISSING_SCHEME_RULE_MESSAGE);
    if (e instanceof LoanEventError) throw new ValidationError(`This loan’s figures could not be worked out: ${e.message}`);
    throw e;
  }
}

/** The jewels still in the lot (not part-released), as valued. */
export async function lotJewels(db: DbOrTx, lotId: string): Promise<(JewelMeasure & { id: string })[]> {
  return db.select({ id: jewels.id, netMg: jewels.netMg, purityPpt: jewels.purityPpt }).from(jewels)
    .where(and(eq(jewels.goldLotId, lotId), isNull(jewels.releasedAt))).orderBy(asc(jewels.lineNo));
}

/** The gold a loan holds: its lot and the jewels in it (refused without either). */
export async function loanGold(db: DbOrTx, loan: ServicedLoan): Promise<{ lotId: string; jewels: (JewelMeasure & { id: string })[] }> {
  if (!loan.goldLotId) throw new ValidationError('This loan has no gold lot recorded, so its gold cannot be valued.');
  const js = await lotJewels(db, loan.goldLotId);
  if (js.length === 0) throw new ValidationError('This loan’s gold lot has no jewels recorded, so its gold cannot be valued.');
  return { lotId: loan.goldLotId, jewels: js };
}

export type RateLookup = { ok: true; rateDate: string; rates: ApprovedGoldRate[] } | { ok: false; message: string };

/**
 * The latest approved gold rate on or before `today` that has every purity needed (one date: valueGold values at one
 * date), refused when it is older than appraisal.maxRateAgeDays (required, no default) — the same age rule as booking.
 */
export async function latestApprovedRates(db: DbOrTx, purities: readonly number[], today: string): Promise<RateLookup> {
  let maxAge: number;
  try {
    maxAge = await getRequiredSetting(db, 'appraisal.maxRateAgeDays');
  } catch (e) {
    if (e instanceof SettingNotSetError) {
      return { ok: false, message: 'An MD must first set the oldest gold rate a loan may use (Appraisals → Settings → Age of the gold rate at booking).' };
    }
    throw e;
  }
  const ps = [...new Set(purities)].sort((a, b) => a - b);
  const [d] = await db.select({ rateDate: goldRates.rateDate }).from(goldRates)
    .where(and(eq(goldRates.status, 'APPROVED'), inArray(goldRates.purity, ps), lte(goldRates.rateDate, today)))
    .groupBy(goldRates.rateDate).having(sql`count(distinct ${goldRates.purity}) = ${ps.length}`)
    .orderBy(desc(goldRates.rateDate)).limit(1);
  if (!d) return { ok: false, message: 'No gold rate has been approved for this gold’s purity yet. Ask an MD to approve today’s rate.' };
  if (addDays(d.rateDate, maxAge) < today) {
    return { ok: false, message: `The latest approved gold rate is of ${dayLabel(d.rateDate)}, more than ${maxAge} day(s) ago. Ask an MD to approve today’s rate.` };
  }
  return { ok: true, rateDate: d.rateDate, rates: await approvedGoldRatesOn(db, d.rateDate, ps) };
}

/** latestApprovedRates, refused with its message. */
export async function requireLatestRates(db: DbOrTx, purities: readonly number[], today: string): Promise<{ rateDate: string; rates: ApprovedGoldRate[] }> {
  const r = await latestApprovedRates(db, purities, today);
  if (!r.ok) throw new ValidationError(r.message);
  return r;
}

/**
 * What the ledger holds today as this loan's interest and penal receivable (DR − CR of its lines on the two accounts):
 * the "already receivable" of interestToRecognise (3a M-7 — recognise only the difference).
 */
export async function loanReceivables(db: DbOrTx, loan: Pick<ServicedLoan, 'id' | 'concernCode'>): Promise<{ interestPaise: bigint; penalPaise: bigint }> {
  const codes = [accountCode.interestReceivable(loan.concernCode, 'GOLD'), accountCode.penalReceivable(loan.concernCode, 'GOLD')];
  const rows = await db.select({
    code: ledgerAccounts.code,
    net: sql<string>`coalesce(sum(case when ${ledgerEntries.side} = 'DR' then ${ledgerEntries.amountPaise} else -${ledgerEntries.amountPaise} end), 0)`,
  }).from(ledgerEntries).innerJoin(ledgerAccounts, eq(ledgerAccounts.id, ledgerEntries.accountId))
    .where(and(eq(ledgerEntries.loanId, loan.id), inArray(ledgerAccounts.code, codes)))
    .groupBy(ledgerAccounts.code);
  const of = (code: string) => BigInt(rows.find((r) => r.code === code)?.net ?? '0');
  return { interestPaise: of(codes[0]!), penalPaise: of(codes[1]!) };
}

/** The next event number of a loan (events are written under the loan's row lock). */
export const nextSeq = (loan: Pick<ServicedLoan, 'events'>): number => (loan.events.at(-1)?.seq ?? 0) + 1;

/** What an approval summary of a top-up / renewal shows besides the request data: the loan, its scheme, and the gold valued at the request's rates. */
export interface ServicingSummaryFacts {
  subHead: string;
  principalPaise: bigint;
  scheme: { code: string; name: string; version: number } | null;
  netMg: number;
  metalValuePaise: bigint | null;
  rateDate: string | null;
}

/** Facts for the approval summaries (no permission check: the Approvals screen already checked the request). */
export async function servicingSummaryFacts(db: DbOrTx, loanId: string, goldRateIds: readonly string[]): Promise<ServicingSummaryFacts | null> {
  const [l] = await db.select({ subHead: loans.subHead, principalPaise: loans.principalPaise, goldLotId: loans.goldLotId, schemeId: loans.schemeId, schemeVersion: loans.schemeVersion, code: schemes.code, name: schemes.name })
    .from(loans).leftJoin(schemes, eq(schemes.id, loans.schemeId)).where(eq(loans.id, loanId));
  if (!l) return null;
  const js = l.goldLotId ? await lotJewels(db, l.goldLotId) : [];
  const rates = goldRateIds.length
    ? await db.select({ id: goldRates.id, purity: goldRates.purity, rateDate: goldRates.rateDate, ratePaisePerGram: goldRates.ratePaisePerGram }).from(goldRates).where(inArray(goldRates.id, [...goldRateIds]))
    : [];
  let metalValuePaise: bigint | null = null;
  try {
    if (js.length && rates.length) metalValuePaise = valueGold(js, rates).metalValuePaise;
  } catch {
    metalValuePaise = null; // a jewel's purity without one of these rates: the value is not shown rather than guessed
  }
  return {
    subHead: l.subHead, principalPaise: l.principalPaise,
    scheme: l.schemeId && l.code && l.name && l.schemeVersion !== null ? { code: l.code, name: l.name, version: l.schemeVersion } : null,
    netMg: js.reduce((t, j) => t + j.netMg, 0), metalValuePaise, rateDate: rates[0]?.rateDate ?? null,
  };
}

/** A LOAN_TOPUP / LOAN_RENEWAL request as its own screen resumes it (?request=…): only its raiser's branch sees it. */
export async function servicingRequestForEdit(db: DbOrTx, actor: Actor, requestId: string, type: 'LOAN_TOPUP' | 'LOAN_RENEWAL') {
  const permission: Permission = type === 'LOAN_TOPUP' ? 'topup.request' : 'renewal.request';
  assertCan(actor, permission);
  const [r] = await db.select({ id: requests.id, ref: requests.ref, type: requests.type, loanId: requests.loanId, version: requests.version, status: requests.status, branchId: requests.branchId, raisedBy: requests.raisedBy, amountPaise: requests.amountPaise })
    .from(requests).where(eq(requests.id, requestId));
  const scope = branchScope(actor, permission);
  if (!r || r.type !== type || !r.loanId || (scope && r.branchId !== scope)) throw new NotFoundError('This request was not found.');
  return { ...r, loanId: r.loanId, mine: r.raisedBy === actor.staffId };
}

/** One offer per loan per month at most (operational placeholder, not a money rule): `renewal.topUpOffer:<loanId>:<YYYY-MM>`. */
export const topUpOfferKeyPrefix = (loanId: string) => `renewal.topUpOffer:${loanId}:`;

/** m-B1: closes every open top-up offer of a loan (closed, renewed, topped up, or no longer eligible). */
export async function closeTopUpOffers(db: DbOrTx, loanId: string, doneBy: string | null): Promise<number> {
  const r = await db.update(actionItems).set({ doneAt: sql`now()`, doneBy })
    .where(and(eq(actionItems.kind, 'renewal.topUpOffer'), isNull(actionItems.doneAt), sql`${actionItems.dedupeKey} LIKE ${`${topUpOfferKeyPrefix(loanId)}%`}`))
    .returning({ id: actionItems.id });
  return r.length;
}
