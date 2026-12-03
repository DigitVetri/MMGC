// Owner: 3b track B. Renewal (spec §2.5; provisional answers 1.5 paid first / never capitalised, 1.6 a new loan number linked to the old one): re-value the lot today, new loan under a chosen scheme, the interest, penal and any principal above the new scheme's eligibility paid first (A's postPaymentInTx), the old loan's RENEWAL OUT, C's closeLoanInTx(reason RENEWAL), then the new loan on the same lot (RENEWAL_REPOINT) starting with its RENEWAL IN — the old loan's RENEWAL event before its CLOSURE (DB: nothing follows a closure).
// Replace the bodies, keep the signatures (s3b-contracts-report.md appendix). Services (db, actor, input: unknown) validate
// with parseInput; functions that compose into one business transaction take Tx. I6: callers run them inside
// gatedAction's transaction; S3 / PDFs only through the document_jobs outbox.
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  actionItems, and, concerns, customerEvents, documentJobs, eq, goldLotChanges, isNull, loanEvents, loanGoldRates, loans, max, requests,
  schemeVersions, schemes, sql, type DbOrTx, type Tx,
} from '@mmgc/db';
import {
  PAYMENT_MODES, SchemeConfigError, accountCode, addDays, assertBookableSchemeConfig, eligibilityForSchemes, eventColumnsFor, formatINR,
  isBookableSchemeConfig, paiseString, parseStoredSchemeConfig, renewalPayloadSchema, schemeConfigForAccrual, renewalRequestDataSchema, renewalRequirement, servicingDues,
  todayIST, valueGold, type ClosingRulesChoice, type GoldValuation, type JewelMeasure, type RenewalDayInterest, type RenewalRefusal,
  type IneligibleReason, type RenewalRequestData, type SchemeCandidate,
} from '@mmgc/domain';
import { ensureAccount, ensureServicingAccounts, post, postClosure, postRenewal } from '@mmgc/ledger';
import { NO_FINAL_AGREEMENT_MESSAGE, agreementForBooking } from '@mmgc/pdf';
import {
  ConflictError, NotFoundError, SETTINGS, StaleEditError, ValidationError, assertCan, branchScope, can, completeActionItemsByDedupeKey,
  createActionItem, getRequiredSetting, getSetting, getSettingStrict, parseInput, recordAudit, toAuditJson, type Actor,
} from '@mmgc/platform';
import { WITHDRAWN_APPROVAL_MESSAGE, closeToCompleteItem, raiseRequest, resubmitRequest } from '@mmgc/workflow';
import { schemeCandidates } from './appraisal';
import { closeLoanInTx } from './closing';
import { raiseTopUpOffers } from './topup';
import { nextLoanSubHead } from './loan-series';
import { postPaymentInTx } from './payments';
import {
  assertLendable, engineOptions, fromEngine, loadServicedLoan, loanGold, openGoldLoansWithLot, pinnedScheme, requireLatestRates, type ServicedLoan,
} from './topup-renewal-shared';
import { assertNoTopUpPayoutInFlight } from './servicing-state';
import { loanSubledger } from './servicing-loan';
import type { CompletedRenewal, RenewalDueRow, RenewalQuote } from './types-3b';

const uuid = (what: string) => z.uuid(`Choose ${what}`);
const reasonText = z.string().trim().max(500, 'Keep the reason under 500 characters').nullish();
const quoteInput = z.object({ loanId: uuid('a loan') }).strict();
const choice = {
  schemeId: uuid('a scheme'),
  schemeVersion: z.number().int().min(1),
  schemeChoiceReason: reasonText,
  /** The payment the person confirmed on screen (interest + penal + principal over the new eligibility). */
  expectedRequiredPaymentPaise: paiseString,
};
const requestInput = z.object({ loanId: uuid('a loan'), ...choice }).strict();
const resubmitInput = z.object({ requestId: uuid('a request'), expectedVersion: z.number().int().min(1), ...choice }).strict();
const completeInput = z.object({
  requestId: uuid('a request'),
  /** The payment the counter confirmed (re-worked out today: interest grows by the day). */
  expectedPaymentPaise: paiseString,
  /** How the customer pays it (null when nothing is to be paid). */
  payment: z.object({
    mode: z.enum(PAYMENT_MODES, 'Choose cash, UPI or bank'),
    reference: z.string().trim().min(4, 'Enter the UTR / reference (at least 4 characters)').max(64).nullable(),
    proofDocumentId: z.uuid().nullable(),
    /** H: UPI / bank — the MMGC bank account the money came into (needed when MMGC has more than one). */
    receivingAccountId: z.uuid('Choose MMGC’s bank account').nullable().optional(),
  }).strict().nullable(),
}).strict();

/**
 * Plain words for every code a renewal option can carry: the engine's RENEWAL_REFUSALS and the 3a eligibility reasons
 * (final review P-I7: typed over both, so a new code without words fails typecheck; no raw code reaches the screen).
 */
export const RENEWAL_REFUSAL_TEXT: Record<RenewalRefusal | IneligibleReason, string> = {
  LOAN_CLOSED: 'This loan is closed.',
  NEW_SCHEME_NOT_ELIGIBLE: 'The gold does not qualify under this scheme at today’s rate.',
  NOTHING_TO_CARRY: 'This scheme allows nothing on this gold, so there is no principal to carry.',
  SCHEME_INACTIVE: 'This scheme is switched off.',
  NOT_BOOKABLE: 'An MD must finish this scheme’s rules before it takes loans.',
  NO_RATE_FOR_PURITY: 'This scheme has no amount per gram for the purity of this gold.',
  BELOW_MIN_AMOUNT: 'The amount on this gold is below the scheme’s minimum.',
  ABOVE_MAX_AMOUNT: 'The amount on this gold is above the scheme’s maximum.',
  LTV_EXCEEDED: 'The loan would be above the scheme’s LTV limit.',
  WRONG_LOAN_TYPE: 'This is not a gold loan scheme.',
};

/** The sentences for a renewal option's reasons (a code with no words gives a general sentence, never the code). */
export function renewalRefusalWords(reasons: readonly string[]): string {
  return reasons.map((r) => RENEWAL_REFUSAL_TEXT[r as RenewalRefusal | IneligibleReason] ?? 'This scheme cannot be used for this gold.').join(' ');
}

/** The three renewal settings (required, no default — TBC with MMGC); null while unset, with what to tell the person. */
async function renewalSettings(db: DbOrTx) {
  const [scheme, closingRules, dayInterest] = await Promise.all([
    getSettingStrict(db, 'servicing.renewal.scheme'), getSettingStrict(db, 'servicing.renewal.oldLoanClosingRules'),
    getSettingStrict(db, 'servicing.renewal.renewalDayInterest'),
  ]);
  const notSet = [
    ...(scheme === null ? [SETTINGS['servicing.renewal.scheme'].notSetMessage!] : []),
    ...(closingRules === null ? [SETTINGS['servicing.renewal.oldLoanClosingRules'].notSetMessage!] : []),
    ...(dayInterest === null ? [SETTINGS['servicing.renewal.renewalDayInterest'].notSetMessage!] : []),
  ];
  return { scheme, closingRules: closingRules as ClosingRulesChoice | null, dayInterest: dayInterest as RenewalDayInterest | null, notSet };
}

/** Which scheme versions a renewal may use (servicing.renewal.scheme): any active scheme of the concern, or the loan's own scheme's latest version. */
async function renewalCandidates(db: DbOrTx, loan: ServicedLoan, rule: 'ANY_ACTIVE' | 'SAME_SCHEME_LATEST_VERSION'): Promise<SchemeCandidate[]> {
  if (rule === 'ANY_ACTIVE') return schemeCandidates(db, loan.concernId);
  const pinned = pinnedScheme(loan);
  const [latest] = await db.select({ version: max(schemeVersions.version) }).from(schemeVersions).where(eq(schemeVersions.schemeId, pinned.schemeId));
  const [s] = await db.select({ config: schemeVersions.config, code: schemes.code, name: schemes.name, active: schemes.active, concernActive: concerns.active })
    .from(schemeVersions).innerJoin(schemes, eq(schemes.id, schemeVersions.schemeId)).innerJoin(concerns, eq(concerns.id, schemes.concernId))
    .where(and(eq(schemeVersions.schemeId, pinned.schemeId), eq(schemeVersions.version, latest!.version!)));
  try {
    const stored = parseStoredSchemeConfig(s!.config);
    return [{
      schemeId: pinned.schemeId, schemeVersion: latest!.version!, code: s!.code, name: s!.name, active: s!.active && s!.concernActive,
      bookable: isBookableSchemeConfig(stored), config: stored.config,
    }];
  } catch (e) {
    if (e instanceof SchemeConfigError) return [];
    throw e;
  }
}

type SchemeOption = RenewalQuote['schemes'][number];

function optionFor(loan: ServicedLoan, cand: SchemeCandidate, valuation: GoldValuation, jewels: readonly JewelMeasure[], closingRules: ClosingRulesChoice, asOf: string): SchemeOption {
  const [el] = eligibilityForSchemes(valuation, jewels, [cand]);
  const req = fromEngine(() => renewalRequirement(loan.events, pinnedScheme(loan).stored, asOf, {
    oldLoanClosingRules: closingRules, newEligibility: el!, metalValuePaise: valuation.metalValuePaise, ...engineOptions(loan),
  }));
  return {
    schemeId: cand.schemeId, schemeVersion: cand.schemeVersion, code: cand.code, name: cand.name, eligiblePaise: el!.eligiblePaise,
    ok: req.ok && el!.eligible, reasons: [...req.reasons, ...el!.reasons.filter((r) => !req.reasons.includes(r as RenewalRefusal))],
    interestToPayPaise: req.interestToPayPaise, penalToPayPaise: req.penalToPayPaise, principalReductionPaise: req.principalReductionPaise,
    requiredPaymentPaise: req.requiredPaymentPaise, carriedPrincipalPaise: req.carriedPrincipalPaise, ltvAfterBps: req.ltvAfterBps,
  };
}

/** The renewal quote of a loan as of `asOf` (one derivation: the engine's renewalRequirement per allowed scheme). */
type InternalQuote = RenewalQuote & { lotId: string; goldRateIds: string[] };

async function computeRenewal(db: DbOrTx, loan: ServicedLoan, asOf: string): Promise<InternalQuote> {
  if (loan.status !== 'OPEN') throw new ValidationError('Only an open loan can be renewed.');
  await assertLendable(db, loan); // M2 I-15 concern still lends; M2 C-8 an imported loan's opening balance is posted
  pinnedScheme(loan);
  const gold = await loanGold(db, loan);
  const rates = await requireLatestRates(db, gold.jewels.map((j) => j.purityPpt), asOf);
  const valuation = valueGold(gold.jewels, rates.rates);
  const s = await renewalSettings(db);
  const options = s.scheme === null || s.closingRules === null ? [] : (await renewalCandidates(db, loan, s.scheme))
    .map((c) => optionFor(loan, c, valuation, gold.jewels, s.closingRules!, asOf));
  const dues = fromEngine(() => servicingDues(loan.events, pinnedScheme(loan).stored, asOf, engineOptions(loan)));
  return {
    loanId: loan.id, lotId: gold.lotId, asOf, rateDate: rates.rateDate, oldLoanClosingRules: s.closingRules, renewalDayInterest: s.dayInterest,
    schemes: options,
    explain: [
      `Gold: ${valuation.totalNetMg / 1000} g net, worth ${formatINR(valuation.metalValuePaise)} at the approved rate of ${rates.rateDate}`,
      `Principal ${formatINR(dues.principalPaise)}, interest due ${formatINR(dues.interestDuePaise)}, penal due ${formatINR(dues.penalDuePaise)} today`,
      'The interest and penal are paid first and never added to the new loan (provisional answer 1.5); the new loan gets a new number linked to this one (1.6).',
      ...s.notSet,
    ],
    notSet: s.notSet,
    goldRateIds: valuation.byPurity.map((p) => p.goldRateId),
  };
}

/** renewal.request: schemes and amounts available for `{ loanId }` today (read-only). */
export async function quoteRenewal(db: DbOrTx, actor: Actor, input: unknown): Promise<RenewalQuote> {
  const i = parseInput(quoteInput, input);
  const loan = await loadServicedLoan(db, actor, 'renewal.request', i.loanId);
  const { lotId: _lot, goldRateIds: _ids, ...quote } = await computeRenewal(db, loan, todayIST());
  return quote;
}

const MAX_LIST = 500;

/** The renewals-due rows of a branch (null = all) as of `today`, maturity first. */
async function dueRows(db: DbOrTx, branchId: string | null, today: string): Promise<(RenewalDueRow & { branchId: string })[]> {
  const days = await getSetting(db, 'servicing.renewalOfferDaysBeforeMaturity');
  const until = addDays(today, days);
  const out: (RenewalDueRow & { branchId: string })[] = [];
  for (const loan of await openGoldLoansWithLot(db, branchId)) {
    let maturity: string;
    let outstanding: bigint;
    try {
      const d = fromEngine(() => servicingDues(loan.events, pinnedScheme(loan).stored, today, engineOptions(loan)));
      maturity = d.detail.maturity;
      outstanding = d.totalPaise;
    } catch (e) {
      // Unreadable figures are never listed as ₹0; m-B4: one loan never fails the list or the job (name only logged).
      if (!(e instanceof ValidationError)) console.error('[renewals-due] loan skipped', { name: e instanceof Error ? e.name : typeof e });
      continue;
    }
    if (maturity > until) continue;
    out.push({ loanId: loan.id, subHead: loan.subHead, customerCid: loan.customerCid, customerName: loan.customerName, maturityDate: maturity, outstandingPaise: outstanding, branchId: loan.branchId });
  }
  return out.sort((a, b) => (a.maturityDate === b.maturityDate ? (a.subHead < b.subHead ? -1 : 1) : a.maturityDate < b.maturityDate ? -1 : 1));
}

/** renewal.request: loans at or within servicing.renewalOfferDaysBeforeMaturity of maturity. */
export async function listRenewalsDue(db: DbOrTx, actor: Actor, query: { page?: number; pageSize?: number }): Promise<RenewalDueRow[]> {
  assertCan(actor, 'renewal.request');
  const rows = await dueRows(db, branchScope(actor, 'renewal.request'), todayIST());
  const pageSize = Number.isSafeInteger(query.pageSize) && query.pageSize! >= 1 ? Math.min(query.pageSize!, MAX_LIST) : 50;
  const page = Number.isSafeInteger(query.page) && query.page! >= 1 ? query.page! : 1;
  return rows.slice((page - 1) * pageSize, page * pageSize).map(({ branchId: _b, ...r }) => r);
}

/** What booking the new loan needs, checked before the renewal goes for approval (as the gold-loan journey). */
async function assertRenewalBookable(db: DbOrTx, loan: ServicedLoan): Promise<void> {
  const series = (await getSettingStrict(db, 'loan.series')).find((x) => x.concernCode === loan.concernCode && x.loanType === 'GOLD');
  if (!series) throw new ValidationError(`There is no loan number series for ${loan.concernCode} gold loans, so the new loan could not be numbered. Ask an MD to add one in Settings.`);
  if (!(await agreementForBooking(db, loan.customerLanguage as 'en'))) throw new ValidationError(NO_FINAL_AGREEMENT_MESSAGE);
}

async function buildRenewalData(tx: DbOrTx, loan: ServicedLoan, i: z.infer<typeof requestInput> | z.infer<typeof resubmitInput>): Promise<RenewalRequestData> {
  const oldLoanClosingRules = await getRequiredSetting(tx, 'servicing.renewal.oldLoanClosingRules');
  const renewalDayInterest = await getRequiredSetting(tx, 'servicing.renewal.renewalDayInterest');
  await getRequiredSetting(tx, 'servicing.renewal.scheme');
  await assertRenewalBookable(tx, loan);
  const today = todayIST();
  const q = await computeRenewal(tx, loan, today);
  const opt = q.schemes.find((s) => s.schemeId === i.schemeId && s.schemeVersion === i.schemeVersion);
  if (!opt) throw new ValidationError('This scheme cannot be used for this renewal. Choose one from the list.', { schemeId: 'Choose a scheme from the list' });
  if (!opt.ok) {
    const words = renewalRefusalWords(opt.reasons);
    throw new ValidationError(words, { schemeId: words });
  }
  if (opt.requiredPaymentPaise !== BigInt(i.expectedRequiredPaymentPaise)) {
    throw new ConflictError(`The amount to pay first changed since the figures were shown: it is now ${formatINR(opt.requiredPaymentPaise)}. Check the figures again.`);
  }
  return renewalRequestDataSchema.parse({
    loanId: loan.id, lotId: q.lotId, concernId: loan.concernId, schemeId: opt.schemeId, schemeVersion: opt.schemeVersion,
    schemeChoiceReason: i.schemeChoiceReason?.trim() || null, oldLoanClosingRules, renewalDayInterest,
    interestToPayPaise: opt.interestToPayPaise.toString(), penalToPayPaise: opt.penalToPayPaise.toString(),
    principalReductionPaise: opt.principalReductionPaise.toString(), requiredPaymentPaise: opt.requiredPaymentPaise.toString(),
    carriedPrincipalPaise: opt.carriedPrincipalPaise.toString(), eligiblePaise: opt.eligiblePaise.toString(), ltvAfterBps: opt.ltvAfterBps,
    rateDate: q.rateDate, goldRateIds: q.goldRateIds, asOf: today,
  });
}

/**
 * renewal.request: raises LOAN_RENEWAL (renewalRequestDataSchema). Refused while any of the three renewal settings is unset
 * (each its own message), without a loan number series or a FINAL agreement for the new loan, for a scheme the setting
 * does not allow or that refuses the gold, or when the figures moved since the person saw them. F's policy runs in raiseRequest.
 */
export async function requestRenewal(db: DbOrTx, actor: Actor, input: unknown): Promise<{ requestId: string; ref: string }> {
  assertCan(actor, 'renewal.request');
  const i = parseInput(requestInput, input);
  return db.transaction(async (tx) => {
    const loan = await loadServicedLoan(tx, actor, 'renewal.request', i.loanId, { lock: true });
    const data = await buildRenewalData(tx, loan, i);
    const r = await raiseRequest(tx, actor, { type: 'LOAN_RENEWAL', customerId: loan.customerId, amountPaise: data.carriedPrincipalPaise, appraisalId: null, loanId: loan.id, data });
    return { requestId: r.requestId, ref: r.ref };
  });
}

/** renewal.request: the raiser sends a RETURNED renewal again (another scheme, re-quoted exactly as on submit). */
export async function resubmitRenewal(db: DbOrTx, actor: Actor, input: unknown): Promise<{ requestId: string; ref: string }> {
  assertCan(actor, 'renewal.request');
  const i = parseInput(resubmitInput, input);
  return db.transaction(async (tx) => {
    const [r] = await tx.select().from(requests).where(eq(requests.id, i.requestId));
    if (!r || r.type !== 'LOAN_RENEWAL' || !r.loanId) throw new NotFoundError('This request was not found.');
    if (r.version !== i.expectedVersion) throw new StaleEditError();
    const loan = await loadServicedLoan(tx, actor, 'renewal.request', r.loanId, { lock: true });
    const data = await buildRenewalData(tx, loan, i);
    await resubmitRequest(tx, actor, { requestId: r.id, expectedVersion: i.expectedVersion, amountPaise: data.carriedPrincipalPaise, data });
    return { requestId: r.id, ref: r.ref };
  });
}

const RAISE_AGAIN = 'Raise the renewal again so it is approved on today’s figures.';
export const renewalDueKey = (loanId: string) => `renewal.due:${loanId}`;

/**
 * A renewal's figures re-worked out on `today` under what was approved (the approved scheme version — bookable, DB 0027 —
 * and the old loan's closing rule as approved), at the latest approved rate: refused when the gold no longer allows the
 * approved principal. The payment grows by the day (interest), so it is shown and confirmed at the counter.
 */
async function approvedFigures(db: DbOrTx, loan: ServicedLoan, d: RenewalRequestData, today: string) {
  await assertLendable(db, loan); // M2 I-15 / C-8, re-checked at the counter
  const gold = await loanGold(db, loan);
  const rates = await requireLatestRates(db, gold.jewels.map((j) => j.purityPpt), today);
  const valuation = valueGold(gold.jewels, rates.rates);
  const [sv] = await db.select({ config: schemeVersions.config, code: schemes.code, name: schemes.name, concernId: schemes.concernId, loanType: schemes.loanType })
    .from(schemeVersions).innerJoin(schemes, eq(schemes.id, schemeVersions.schemeId))
    .where(and(eq(schemeVersions.schemeId, d.schemeId), eq(schemeVersions.version, d.schemeVersion)));
  if (!sv || sv.concernId !== loan.concernId || sv.loanType !== 'GOLD') throw new ValidationError('The approved scheme version is not a gold scheme of this loan’s concern.');
  let config;
  try {
    config = assertBookableSchemeConfig(parseStoredSchemeConfig(sv.config));
  } catch (e) {
    if (e instanceof SchemeConfigError) throw new ValidationError(`The approved scheme version cannot take new loans: ${e.message} ${RAISE_AGAIN}`);
    throw e;
  }
  const cand: SchemeCandidate = { schemeId: d.schemeId, schemeVersion: d.schemeVersion, code: sv.code, name: sv.name, active: true, bookable: true, config };
  const opt = optionFor(loan, cand, valuation, gold.jewels, d.oldLoanClosingRules, today);
  if (!opt.ok) throw new ValidationError(`${renewalRefusalWords(opt.reasons)} ${RAISE_AGAIN}`);
  const carried = BigInt(d.carriedPrincipalPaise);
  if (opt.carriedPrincipalPaise !== carried) {
    throw new ValidationError(`At today’s gold rate the new loan would carry ${formatINR(opt.carriedPrincipalPaise)}, not the approved ${formatINR(carried)}. ${RAISE_AGAIN}`);
  }
  return { valuation, config, opt, rateDate: rates.rateDate, scheme: { code: sv.code, name: sv.name } };
}

/** An approved renewal waiting at the counter (shown on the renewal page): today's figures under what was approved. */
export interface RenewalAtCounter {
  requestId: string;
  ref: string;
  loanId: string;
  subHead: string;
  schemeCode: string;
  schemeName: string;
  schemeVersion: number;
  rateDate: string;
  interestToPayPaise: bigint;
  penalToPayPaise: bigint;
  principalReductionPaise: bigint;
  requiredPaymentPaise: bigint;
  carriedPrincipalPaise: bigint;
  /** Why it cannot be completed today (null = it can): the gold rate moved, a setting, the scheme … */
  problem: string | null;
}

/** renewal.request: the approved (COMPLETED) LOAN_RENEWAL of an open loan, not yet carried out, with today's figures; else null. */
export async function renewalAtCounter(db: DbOrTx, actor: Actor, loanId: string): Promise<RenewalAtCounter | null> {
  const loan = await loadServicedLoan(db, actor, 'renewal.request', loanId);
  if (loan.status !== 'OPEN') return null;
  const [r] = await db.select().from(requests)
    .where(and(eq(requests.loanId, loan.id), eq(requests.type, 'LOAN_RENEWAL'), eq(requests.status, 'COMPLETED'), isNull(requests.withdrawnAt)))
    .orderBy(sql`${requests.updatedAt} desc`).limit(1);
  if (!r) return null;
  const d = renewalRequestDataSchema.safeParse(r.data);
  if (!d.success) return null;
  const base = {
    requestId: r.id, ref: r.ref, loanId: loan.id, subHead: loan.subHead, schemeVersion: d.data.schemeVersion, schemeCode: '', schemeName: '',
    rateDate: d.data.rateDate, interestToPayPaise: 0n, penalToPayPaise: 0n, principalReductionPaise: 0n, requiredPaymentPaise: 0n,
    carriedPrincipalPaise: BigInt(d.data.carriedPrincipalPaise), problem: null as string | null,
  };
  try {
    const f = await approvedFigures(db, loan, d.data, todayIST());
    return {
      ...base, schemeCode: f.scheme.code, schemeName: f.scheme.name, rateDate: f.rateDate, interestToPayPaise: f.opt.interestToPayPaise,
      penalToPayPaise: f.opt.penalToPayPaise, principalReductionPaise: f.opt.principalReductionPaise, requiredPaymentPaise: f.opt.requiredPaymentPaise,
    };
  } catch (e) {
    if (e instanceof ValidationError) return { ...base, problem: e.message };
    throw e;
  }
}

/**
 * The approved LOAN_RENEWAL `{ requestId, payment? }` at the counter: one transaction. Lock order (AM-6): request → old loan
 * → (A: payment row, credit, counter) → counters (new sub-head) → audit last. In order:
 *  1. re-worked out today under the approved scheme version and the old loan's closing rule as approved: the gold must
 *     still allow the approved principal; the payment (interest + penal + principal above the new eligibility — grows by
 *     the day) must be what the counter confirmed;
 *  2. A's postPaymentInTx on the old loan for exactly that split (provisional 1.5: paid first, never capitalised);
 *  3. RENEWAL OUT on the old loan (the carried principal leaves it, naming the new loan), then C's closeLoanInTx
 *     (reason RENEWAL, closingRules as approved) — the old loan is CLOSED before the new one takes the lot;
 *  4. the new loan (provisional 1.6: a new sub-head, renewed_from_loan_id, the approved scheme version — bookable, DB
 *     0027 —, today's gold-rate ids, the FINAL agreement, Q4), its RENEWAL IN (seq 1; renewalDayInterest as approved,
 *     DB 0028), the lot re-pointed (RENEWAL_REPOINT, Stage 4), the RENEWAL posting (old principal → new);
 *  5. customer event, the new agreement through the outbox (document_jobs LOAN_AGREEMENT, source the new loan), the
 *     renewal.due item closed, audit.
 */
export async function completeRenewal(db: DbOrTx, actor: Actor, input: unknown): Promise<CompletedRenewal> {
  assertCan(actor, 'renewal.request');
  const i = parseInput(completeInput, input);
  return db.transaction(async (tx) => {
    const [r] = await tx.select().from(requests).where(eq(requests.id, i.requestId)).for('update');
    if (!r || r.type !== 'LOAN_RENEWAL' || !can(actor, 'renewal.request', { branchId: r.branchId })) throw new NotFoundError('This request was not found.');
    if (r.status !== 'COMPLETED') throw new ValidationError('This renewal is not approved yet.');
    if (r.withdrawnAt) throw new ConflictError(WITHDRAWN_APPROVAL_MESSAGE);
    await closeToCompleteItem(tx, r.id, actor.staffId); // P-I2: the raiser's "carry it out" item
    const parsed = renewalRequestDataSchema.safeParse(r.data);
    if (!parsed.success || r.loanId !== parsed.data.loanId) throw new ValidationError('This renewal request’s details could not be read.');
    const d = parsed.data;
    const loan = await loadServicedLoan(tx as Tx, actor, 'renewal.request', d.loanId, { lock: true });
    if (loan.status === 'CLOSED') throw new ConflictError('This loan has already been renewed or closed.');
    // m-B3: only the latest approved renewal of the loan is carried out (the one the counter shows).
    const [latest] = await tx.select({ id: requests.id }).from(requests)
      .where(and(eq(requests.loanId, loan.id), eq(requests.type, 'LOAN_RENEWAL'), eq(requests.status, 'COMPLETED')))
      .orderBy(sql`${requests.updatedAt} desc`).limit(1);
    if (latest && latest.id !== r.id) throw new ConflictError('A newer renewal of this loan was approved. Carry out that one (it is shown on the renewal page).');
    if (loan.goldLotId !== d.lotId) throw new ValidationError(`This loan’s gold lot changed since the renewal was approved. ${RAISE_AGAIN}`);
    await assertNoTopUpPayoutInFlight(tx, loan.id); // M2 C-7
    const today = todayIST();

    // 1. Today's figures under what was approved.
    const { valuation, config, opt } = await approvedFigures(tx, loan, d, today);
    const carried = BigInt(d.carriedPrincipalPaise);
    if (opt.requiredPaymentPaise !== BigInt(i.expectedPaymentPaise)) {
      throw new ConflictError(`The amount to pay today is ${formatINR(opt.requiredPaymentPaise)}. Check the figures again.`);
    }
    const template = await agreementForBooking(tx, loan.customerLanguage as 'en');
    if (!template) throw new ValidationError(NO_FINAL_AGREEMENT_MESSAGE);
    const ledgerTransactionIds: string[] = [];

    // 2. Paid first (provisional 1.5): exactly the requirement's split, through track A.
    const paymentIds: string[] = [];
    if (opt.requiredPaymentPaise > 0n) {
      if (!i.payment) throw new ValidationError(`Take the payment of ${formatINR(opt.requiredPaymentPaise)} first.`, { payment: 'Say how the customer pays' });
      const paid = await postPaymentInTx(tx as Tx, actor, {
        loanId: loan.id, amountPaise: opt.requiredPaymentPaise.toString(), mode: i.payment.mode, reference: i.payment.mode === 'CASH' ? null : i.payment.reference,
        proofDocumentId: i.payment.proofDocumentId, businessDate: today, excessChoice: null, receivingAccountId: i.payment.receivingAccountId ?? null,
        // AM-17 (1): under the old loan's closing rules (APPLY) the interest is the settlement's (settlementQuote).
        settlement: d.oldLoanClosingRules === 'APPLY',
        expectedSplit: {
          interestPaise: opt.interestToPayPaise.toString(), penalPaise: opt.penalToPayPaise.toString(), principalPaise: opt.principalReductionPaise.toString(),
          feesPaise: '0', excessPaise: '0',
        },
      });
      paymentIds.push(paid.paymentId);
      ledgerTransactionIds.push(...paid.recognitionTransactionIds, paid.ledgerTransactionId);
    } else if (i.payment) {
      throw new ValidationError('Nothing is to be paid before this renewal.', { payment: 'Nothing to pay' });
    }

    // 3. RENEWAL OUT, then the closure (C).
    const newLoanId = randomUUID();
    const seqOf = async (loanId: string) => ((await tx.select({ m: max(loanEvents.seq) }).from(loanEvents).where(eq(loanEvents.loanId, loanId)))[0]?.m ?? 0) + 1;
    const outPayload = renewalPayloadSchema.parse({ direction: 'OUT', requestId: r.id, otherLoanId: newLoanId, principalPaise: carried.toString(), renewalDayInterest: null });
    const outCols = eventColumnsFor('RENEWAL', outPayload);
    const [outEv] = await tx.insert(loanEvents).values({
      loanId: loan.id, seq: await seqOf(loan.id), kind: 'RENEWAL', eventDate: today, principalPaise: outCols.principalPaise, interestPaise: outCols.interestPaise,
      payload: outPayload, createdBy: actor.staffId,
    }).returning({ id: loanEvents.id });
    const closed = await closeLoanInTx(tx as Tx, actor, {
      loanId: loan.id, asOf: today, reason: 'RENEWAL', closingRules: d.oldLoanClosingRules, adjustmentEventIds: [], paymentIds, requestId: r.id,
    });
    if (closed.ledgerTransactionId) ledgerTransactionIds.push(closed.ledgerTransactionId);

    // 4. The new loan on the same lot.
    const subHead = await nextLoanSubHead(tx, loan.concernCode, 'GOLD');
    await tx.insert(loans).values({
      id: newLoanId, customerId: loan.customerId, concernId: loan.concernId, type: 'GOLD', subHead, status: 'OPEN', principalPaise: carried,
      roiBpsPerMonth: config.interestBasis === 'MONTHLY_RATE' ? config.rateBps : null, loanDate: today, source: 'NATIVE', schemeId: d.schemeId,
      schemeVersion: d.schemeVersion, appraisalId: null, goldLotId: d.lotId, agreementTemplateId: template.id, renewedFromLoanId: loan.id,
      createdBy: actor.staffId,
    });
    await tx.insert(loanGoldRates).values(valuation.byPurity.map((p) => ({ loanId: newLoanId, purity: p.purityPpt, goldRateId: p.goldRateId })));
    const inPayload = renewalPayloadSchema.parse({
      direction: 'IN', requestId: r.id, otherLoanId: loan.id, principalPaise: carried.toString(), renewalDayInterest: d.renewalDayInterest,
      // M2 I-18: the OLD loan's scheme decides whether it charged the renewal day (the new scheme may count days otherwise).
      oldLoanChargedRenewalDay: schemeConfigForAccrual(pinnedScheme(loan).stored).dayCount === 'BOTH_DAYS_CHARGED',
    });
    const inCols = eventColumnsFor('RENEWAL', inPayload);
    const [inEv] = await tx.insert(loanEvents).values({
      loanId: newLoanId, seq: 1, kind: 'RENEWAL', eventDate: today, principalPaise: inCols.principalPaise, interestPaise: inCols.interestPaise,
      payload: inPayload, createdBy: actor.staffId,
    }).returning({ id: loanEvents.id });
    await tx.insert(goldLotChanges).values({
      lotId: d.lotId, kind: 'RENEWAL_REPOINT', loanFromId: loan.id, loanToId: newLoanId, requestId: r.id, reason: `Loan ${loan.subHead} renewed as ${subHead}`,
      recordedBy: actor.staffId,
    });
    await ensureServicingAccounts(tx, { concernId: loan.concernId, concernCode: loan.concernCode, loanType: 'GOLD' });
    const posted = await post(tx, actor, postRenewal({
      loanId: loan.id, subHead: loan.subHead, concernId: loan.concernId, concernCode: loan.concernCode, loanType: 'GOLD', branchId: r.branchId,
      businessDate: today, newLoanId, newSubHead: subHead, renewalInEventId: inEv!.id, principalPaise: carried,
    }));
    ledgerTransactionIds.push(posted.transactionId);
    // M2 I-14: the old loan's books must be clear once its principal has moved (as a closure requires): principal and
    // penal receivable 0; a rounding difference on the interest receivable within the MD's closing.roundingTolerancePaise
    // is cleared to ROUNDING (the closure's posting), anything more refuses the renewal for Accounts.
    const rounding = await clearOldLoanBooks(tx as Tx, actor, loan, closed.closureEventId, r.branchId, today);
    if (rounding) ledgerTransactionIds.push(rounding);

    // 5. Record, documents, items, audit (last).
    await tx.insert(customerEvents).values({
      customerId: loan.customerId, kind: 'LOAN_RENEWED', actorStaffId: actor.staffId, entityType: 'loan', entityId: newLoanId,
      summary: toAuditJson({ fromSubHead: loan.subHead, subHead, principalPaise: carried, paidPaise: opt.requiredPaymentPaise }) as Record<string, unknown>,
    });
    await tx.insert(documentJobs).values({ kind: 'LOAN_AGREEMENT', sourceType: 'loan', sourceId: newLoanId, loanId: newLoanId, customerId: loan.customerId });
    await completeActionItemsByDedupeKey(tx, renewalDueKey(loan.id), actor.staffId);
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'loan.renewed', entityType: 'loan', entityId: newLoanId,
      after: {
        fromLoanId: loan.id, fromSubHead: loan.subHead, subHead, requestId: r.id, ref: r.ref, schemeId: d.schemeId, schemeVersion: d.schemeVersion,
        principalPaise: carried, paidPaise: opt.requiredPaymentPaise, paymentIds, oldLoanClosingRules: d.oldLoanClosingRules,
        renewalDayInterest: d.renewalDayInterest, goldRateIds: valuation.byPurity.map((p) => p.goldRateId), agreementTemplateId: template.id,
        renewalOutEventId: outEv!.id, renewalInEventId: inEv!.id, closureEventId: closed.closureEventId, ledgerTransactionIds, businessDate: today,
      },
      ip: actor.ip,
    });
    return { oldLoanId: loan.id, newLoanId, newSubHead: subHead, ledgerTransactionIds };
  });
}

/** M2 I-14: after the RENEWAL posting, the old loan's subledger is zero (rounding within tolerance cleared), else refused. */
async function clearOldLoanBooks(tx: Tx, actor: Actor, loan: ServicedLoan, closureEventId: string, branchId: string, today: string): Promise<string | null> {
  const sub = await loanSubledger(tx, { id: loan.id, concernCode: loan.concernCode, type: 'GOLD' });
  const books = `The books of loan ${loan.subHead} do not match its figures after the renewal (left: principal ${formatINR(sub.principalPaise)}, interest ${formatINR(sub.interestReceivablePaise)}, penal ${formatINR(sub.penalReceivablePaise)}). Ask Accounts to check before renewing.`;
  if (sub.principalPaise !== 0n || sub.penalReceivablePaise !== 0n) throw new ConflictError(books);
  if (sub.interestReceivablePaise === 0n) return null;
  const tolerance = BigInt(await getRequiredSetting(tx, 'closing.roundingTolerancePaise'));
  if (sub.interestReceivablePaise > tolerance || sub.interestReceivablePaise < -tolerance) throw new ConflictError(books);
  const roundingCode = accountCode.rounding(loan.concernCode);
  await ensureAccount(tx, { code: roundingCode, name: `${loan.concernCode} — rounding`, type: 'EXPENSE', kind: 'ROUNDING', concernId: loan.concernId });
  const draft = postClosure({
    loanId: loan.id, subHead: loan.subHead, concernId: loan.concernId, concernCode: loan.concernCode, loanType: 'GOLD', branchId, businessDate: today,
    closureEventId, roundingPaise: sub.interestReceivablePaise, roundingAccountCode: roundingCode,
  });
  return draft ? (await post(tx, actor, draft)).transactionId : null;
}

/**
 * Worker job renewals-due (06:45 IST): a `renewal.due` My-actions item (Operations of the loan's branch) for each open
 * loan entering the window (servicing.renewalOfferDaysBeforeMaturity — operational placeholder 7 — before its maturity,
 * or past it), one per loan; items of loans closed since are closed. Idempotent: running it twice raises nothing new.
 * The same run raises the top-up offers (raiseTopUpOffers: `renewal.topUpOffer`, opted-in customers only, once per loan and
 * month; no message is sent by 3b).
 */
export async function runRenewalsDue(db: DbOrTx, now: Date = new Date()): Promise<{ raised: number; offers: number }> {
  const today = todayIST(now);
  let raised = 0;
  for (const row of await dueRows(db, null, today)) {
    const item = await createActionItem(db, {
      kind: 'renewal.due', assigneeRole: 'OPERATIONS', branchId: row.branchId, entityType: 'loan', entityId: row.loanId, href: `/loans/${row.loanId}/renew`,
      params: { subHead: row.subHead, date: row.maturityDate }, dedupeKey: renewalDueKey(row.loanId),
    });
    if (item) raised += 1;
  }
  const stale = await db.select({ key: actionItems.dedupeKey }).from(actionItems).innerJoin(loans, sql`${loans.id}::text = ${actionItems.entityId}::text`)
    .where(and(eq(actionItems.kind, 'renewal.due'), isNull(actionItems.doneAt), eq(loans.status, 'CLOSED')));
  for (const s of stale) if (s.key) await completeActionItemsByDedupeKey(db, s.key, null);
  const offers = await raiseTopUpOffers(db, today);
  return { raised, offers };
}
