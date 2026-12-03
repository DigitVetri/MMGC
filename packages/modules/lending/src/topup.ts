// Owner: 3b track B. Top-up (spec §2.2; PDF §7.4, §9.1): the engine's topUpEligibility (3a eligibility at the latest approved rate − principal outstanding; MMGC 1.3 payout net of interest + penal due; servicing.topUp rules copied into the event); LOAN_TOPUP → chain (+ F policy) → TOPUP payout → completeTopUp.
// Replace the bodies, keep the signatures (s3b-contracts-report.md appendix). Services (db, actor, input: unknown) validate
// with parseInput; functions that compose into one business transaction take Tx. I6: callers run them inside
// gatedAction's transaction; S3 / PDFs only through the document_jobs outbox.
import { z } from 'zod';
import {
  actionItems, and, customerEvents, customers, documentJobs, eq, isNull, ledgerAccounts, loanEvents, requests, type DbOrTx, type Tx,
} from '@mmgc/db';
import {
  eligibilityForSchemes, eventColumnsFor, formatINR, interestToRecognise, paiseString, positivePaiseString, servicingDues,
  todayIST, topUpEligibility, topUpPayloadSchema, topUpRequestDataSchema, valueGold, type TopUpRefusal, type TopUpRequestData,
} from '@mmgc/domain';
import { ensureServicingAccounts, post, postInterestRecognition, postTopUp } from '@mmgc/ledger';
import { NO_FINAL_TOPUP_ADDENDUM_MESSAGE, topUpAddendumTemplate } from '@mmgc/pdf';
import {
  ConflictError, NotFoundError, StaleEditError, ValidationError, assertCan, branchScope, createActionItem, getRequiredSetting,
  SettingUnreadableError, getSetting, getSettingStrict, parseInput, recordAudit, toAuditJson, type Actor,
} from '@mmgc/platform';
import { raiseRequest, resubmitRequest, requestCustomerId } from '@mmgc/workflow';
import {
  assertLendable, closeTopUpOffers, engineOptions, fromEngine, loadServicedLoan, loanGold, loanReceivables, nextSeq, openGoldLoansWithLot, pinnedCandidate,
  pinnedScheme, requireLatestRates, topUpOfferKeyPrefix, type ServicedLoan,
} from './topup-renewal-shared';
import type { PayoutCompletion, PayoutCompletionInput, PayoutTerms, RequestRecord, TopUpEligibleRow, TopUpQuote } from './types-3b';

const uuid = (what: string) => z.uuid(`Choose ${what}`);
const quoteInput = z.object({ loanId: uuid('a loan'), amountPaise: positivePaiseString.optional() }).strict();
const requestInput = z.object({
  loanId: uuid('a loan'),
  amountPaise: positivePaiseString,
  /** The payout the person confirmed on screen (top-up − interest − penal due): refused when the dues moved since. */
  expectedNetPayoutPaise: paiseString,
}).strict();
const resubmitInput = z.object({
  requestId: uuid('a request'),
  expectedVersion: z.number().int().min(1),
  amountPaise: positivePaiseString,
  expectedNetPayoutPaise: paiseString,
}).strict();

/** Plain words for the engine's refusals (TOP_UP_REFUSALS), for the service's errors (the screen has its own messages). */
export const TOP_UP_REFUSAL_TEXT: Record<TopUpRefusal, string> = {
  LOAN_CLOSED: 'This loan is closed.',
  SCHEME_NOT_ELIGIBLE: 'At today’s gold rate the gold no longer qualifies under this loan’s scheme.',
  NO_HEADROOM: 'At today’s gold rate the gold supports no more than the principal already lent.',
  ABOVE_MAXIMUM: 'The amount is more than this loan can be topped up by today.',
  DUES_NOT_COVERED: 'The top-up must be more than the interest and penal due, which are taken from it.',
};
const refusalText = (reasons: readonly string[]) => reasons.map((r) => TOP_UP_REFUSAL_TEXT[r as TopUpRefusal] ?? r).join(' ');

/**
 * The engine's topUpEligibility for a loan as of `asOf`: the lot's jewels at the latest approved rate (within
 * appraisal.maxRateAgeDays), 3a eligibility under the loan's PINNED scheme version, the engine's dues (servicingDues —
 * one derivation). `rules` is servicing.topUp (null while unset). Throws ValidationError for what makes a quote
 * impossible (no scheme / lot / jewels / current rate; a scheme rule the engine needs).
 */
async function computeTopUp(
  db: DbOrTx, loan: ServicedLoan, asOf: string, requestedPaise: bigint | null, settings?: { rules: TopUpQuote['rules'] },
): Promise<TopUpQuote> {
  await assertLendable(db, loan); // M2 I-15 concern still lends; M2 C-8 an imported loan's opening balance is posted
  const scheme = pinnedScheme(loan);
  const gold = await loanGold(db, loan);
  const rates = await requireLatestRates(db, gold.jewels.map((j) => j.purityPpt), asOf);
  const valuation = valueGold(gold.jewels, rates.rates);
  const [el] = eligibilityForSchemes(valuation, gold.jewels, [pinnedCandidate(loan)]);
  const dues = fromEngine(() => servicingDues(loan.events, scheme.stored, asOf, engineOptions(loan)));
  const e = topUpEligibility({
    eligibility: el!, metalValuePaise: valuation.metalValuePaise,
    dues: { principalPaise: dues.principalPaise, interestDuePaise: dues.interestDuePaise, penalDuePaise: dues.penalDuePaise, closed: dues.detail.closedOn !== null },
    requestedPaise,
  });
  const rules = settings ? settings.rules : await getSettingStrict(db, 'servicing.topUp');
  return {
    loanId: loan.id, subHead: loan.subHead, asOf, rateDate: rates.rateDate, goldRateIds: valuation.byPurity.map((p) => p.goldRateId),
    eligible: e.eligible, reasons: e.reasons, eligibleTotalPaise: e.eligibleTotalPaise, maxTopUpPaise: e.maxTopUpPaise, topUpPaise: e.topUpPaise,
    settleInterestPaise: e.settleInterestPaise, settlePenalPaise: e.settlePenalPaise, netPayoutPaise: e.netPayoutPaise, newPrincipalPaise: e.newPrincipalPaise,
    ltvAfterBps: e.ltvAfterBps, rules,
    explain: [
      `Gold: ${valuation.totalNetMg / 1000} g net, worth ${formatINR(valuation.metalValuePaise)} at the approved rate of ${rates.rateDate}`,
      ...e.lines,
      ...(el!.eligible ? [] : [`The scheme refuses this gold: ${el!.reasons.join(', ')}`]),
    ],
  };
}

/** topup.request: what this loan can be topped up by today `{ loanId }` (read-only). */
export async function quoteTopUp(db: DbOrTx, actor: Actor, input: unknown): Promise<TopUpQuote> {
  const i = parseInput(quoteInput, input);
  const loan = await loadServicedLoan(db, actor, 'topup.request', i.loanId);
  return computeTopUp(db, loan, todayIST(), i.amountPaise === undefined ? null : BigInt(i.amountPaise));
}

const MAX_LIST = 500;

/**
 * topup.request: loans whose top-up available ≥ servicing.topUpListMinPaise (computed on read from the latest approved
 * rate, so the list grows when the gold rate rises), branch-scoped, largest top-up first, server-paged. Loans that cannot
 * be quoted (no current rate for their purity, a scheme rule missing) are left out, never shown as ₹0.
 */
export async function listTopUpEligible(db: DbOrTx, actor: Actor, query: { page?: number; pageSize?: number }): Promise<TopUpEligibleRow[]> {
  assertCan(actor, 'topup.request');
  const scope = branchScope(actor, 'topup.request');
  const rows = await eligibleRows(db, scope, todayIST());
  const pageSize = Number.isSafeInteger(query.pageSize) && query.pageSize! >= 1 ? Math.min(query.pageSize!, MAX_LIST) : 50;
  const page = Number.isSafeInteger(query.page) && query.page! >= 1 ? query.page! : 1;
  return rows.slice((page - 1) * pageSize, page * pageSize).map((r) => r.row);
}

/** Every listed loan of a branch (null = all) with its quote — shared by the list and the worker's offers. */
async function eligibleRows(db: DbOrTx, branchId: string | null, today: string): Promise<{ row: TopUpEligibleRow; loan: ServicedLoan }[]> {
  // m-B4: the settings are read once for the whole list (not per loan); one loan that cannot be quoted never fails it.
  const min = BigInt(await getSetting(db, 'servicing.topUpListMinPaise'));
  let rules: TopUpQuote['rules'] = null;
  try {
    rules = await getSettingStrict(db, 'servicing.topUp');
  } catch (e) {
    if (!(e instanceof SettingUnreadableError)) throw e; // unreadable: the list still shows what can be lent (rules null)
  }
  const out: { row: TopUpEligibleRow; loan: ServicedLoan }[] = [];
  for (const loan of await openGoldLoansWithLot(db, branchId)) {
    let q: TopUpQuote;
    try {
      q = await computeTopUp(db, loan, today, null, { rules });
    } catch (e) {
      if (!(e instanceof ValidationError)) console.error('[top-up list] loan skipped', { name: e instanceof Error ? e.name : typeof e });
      continue;
    }
    if (!q.eligible || q.maxTopUpPaise < min) continue;
    out.push({ loan, row: { loanId: loan.id, subHead: loan.subHead, customerCid: loan.customerCid, customerName: loan.customerName, maxTopUpPaise: q.maxTopUpPaise, rateDate: q.rateDate } });
  }
  return out.sort((a, b) => (a.row.maxTopUpPaise === b.row.maxTopUpPaise ? (a.row.subHead < b.row.subHead ? -1 : 1) : a.row.maxTopUpPaise > b.row.maxTopUpPaise ? -1 : 1));
}

/** The LOAN_TOPUP request data for an amount, after every check a top-up needs before it goes for approval. */
async function buildTopUpData(tx: DbOrTx, loan: ServicedLoan, amount: bigint, expectedNet: bigint): Promise<TopUpRequestData> {
  if (loan.status !== 'OPEN') throw new ValidationError('Only an open loan can be topped up.');
  const rules = await getRequiredSetting(tx, 'servicing.topUp');
  // Decision Q4 pattern: the addendum must be printable before money is promised.
  if (!(await topUpAddendumTemplate(tx, loan.customerLanguage))) throw new ValidationError(NO_FINAL_TOPUP_ADDENDUM_MESSAGE);
  const today = todayIST();
  const q = await computeTopUp(tx, loan, today, amount);
  if (!q.eligible) {
    const max = q.reasons.includes('ABOVE_MAXIMUM') ? ` The most is ${formatINR(q.maxTopUpPaise)}.` : '';
    throw new ValidationError(`${refusalText(q.reasons)}${max}`, q.reasons.includes('ABOVE_MAXIMUM') || q.reasons.includes('DUES_NOT_COVERED')
      ? { amountPaise: refusalText(q.reasons.filter((r) => r === 'ABOVE_MAXIMUM' || r === 'DUES_NOT_COVERED')) } : undefined);
  }
  if (q.netPayoutPaise !== expectedNet) {
    throw new ConflictError(`The interest due changed since the figures were shown: the customer would now receive ${formatINR(q.netPayoutPaise)}. Check the figures again.`);
  }
  if (q.ltvAfterBps === null) throw new ValidationError('The gold has no value at today’s rate, so it cannot be topped up.');
  return topUpRequestDataSchema.parse({
    loanId: loan.id, amountPaise: amount.toString(), eligibleTotalPaise: q.eligibleTotalPaise.toString(), maxTopUpPaise: q.maxTopUpPaise.toString(),
    settleInterestPaise: q.settleInterestPaise.toString(), settlePenalPaise: q.settlePenalPaise.toString(), netPayoutPaise: q.netPayoutPaise.toString(),
    newPrincipalPaise: q.newPrincipalPaise.toString(), ltvAfterBps: q.ltvAfterBps, rules, rateDate: q.rateDate, goldRateIds: q.goldRateIds, asOf: today,
  });
}

/**
 * topup.request: raises LOAN_TOPUP (topUpRequestDataSchema) after re-quoting. Refused while servicing.topUp is unset, without
 * a FINAL top-up addendum, above the largest top-up, when the payout would not cover the dues taken from it, or when the
 * figures moved since the person saw them. One open servicing request per loan (DB). F's policy hook runs in raiseRequest.
 */
export async function requestTopUp(db: DbOrTx, actor: Actor, input: unknown): Promise<{ requestId: string; ref: string }> {
  assertCan(actor, 'topup.request');
  const i = parseInput(requestInput, input);
  return db.transaction(async (tx) => {
    const loan = await loadServicedLoan(tx, actor, 'topup.request', i.loanId, { lock: true });
    const data = await buildTopUpData(tx, loan, BigInt(i.amountPaise), BigInt(i.expectedNetPayoutPaise));
    const r = await raiseRequest(tx, actor, { type: 'LOAN_TOPUP', customerId: loan.customerId, amountPaise: data.amountPaise, appraisalId: null, loanId: loan.id, data });
    return { requestId: r.requestId, ref: r.ref };
  });
}

/** topup.request: the raiser sends a RETURNED top-up again with a new amount, re-quoted exactly as on submit. */
export async function resubmitTopUp(db: DbOrTx, actor: Actor, input: unknown): Promise<{ requestId: string; ref: string }> {
  assertCan(actor, 'topup.request');
  const i = parseInput(resubmitInput, input);
  return db.transaction(async (tx) => {
    const [r] = await tx.select().from(requests).where(eq(requests.id, i.requestId));
    if (!r || r.type !== 'LOAN_TOPUP' || !r.loanId) throw new NotFoundError('This request was not found.');
    if (r.version !== i.expectedVersion) throw new StaleEditError();
    const loan = await loadServicedLoan(tx, actor, 'topup.request', r.loanId, { lock: true });
    const data = await buildTopUpData(tx, loan, BigInt(i.amountPaise), BigInt(i.expectedNetPayoutPaise));
    await resubmitRequest(tx, actor, { requestId: r.id, expectedVersion: i.expectedVersion, amountPaise: data.amountPaise, data });
    return { requestId: r.id, ref: r.ref };
  });
}

const CANNOT_PAY_WAY_OUT =
  'Cancel this payout; then an OH or MD who did not raise the request can close it on the Approvals screen, and the top-up can be raised again.';

function requestData(r: RequestRecord): TopUpRequestData {
  const d = topUpRequestDataSchema.safeParse(r.data);
  if (!d.success || r.type !== 'LOAN_TOPUP' || r.loanId !== d.data.loanId) throw new ValidationError('This top-up request’s details could not be read.');
  return d.data;
}

/**
 * The approved top-up re-checked on `asOf` (M2 C-7: at PREPARE, before the money leaves, and again at CHECK): the loan
 * open; the gold still allows the top-up at the latest approved rate; the dues still cover what the approval takes from
 * it — a payment since the approval would make the top-up settle interest that was already paid: refused. Interest
 * charged since the approval stays due on the loan.
 */
async function assertApprovedTopUpStands(tx: DbOrTx, loan: ServicedLoan, d: TopUpRequestData, asOf: string): Promise<TopUpQuote> {
  if (loan.status !== 'OPEN') throw new ValidationError(`This loan is no longer open. ${CANNOT_PAY_WAY_OUT}`);
  let now: TopUpQuote;
  try {
    now = await computeTopUp(tx, loan, asOf, BigInt(d.amountPaise));
  } catch (e) {
    if (e instanceof ValidationError) throw new ValidationError(`${e.message} ${CANNOT_PAY_WAY_OUT}`);
    throw e;
  }
  if (now.reasons.some((x) => x === 'LOAN_CLOSED' || x === 'SCHEME_NOT_ELIGIBLE' || x === 'NO_HEADROOM' || x === 'ABOVE_MAXIMUM')) {
    throw new ValidationError(`${refusalText(now.reasons.filter((x) => x !== 'DUES_NOT_COVERED'))} ${CANNOT_PAY_WAY_OUT}`);
  }
  if (now.settleInterestPaise < BigInt(d.settleInterestPaise) || now.settlePenalPaise < BigInt(d.settlePenalPaise)) {
    throw new ValidationError(`A payment was taken on this loan after the top-up was approved, so the interest to take from it has changed. ${CANNOT_PAY_WAY_OUT}`);
  }
  return now;
}

/**
 * preparePayout for a LOAN_TOPUP: the net payout (top-up − interest deducted) on the loan. M2 C-7: the money leaves at
 * prepare, so the approved top-up is re-checked here, under the loan's row lock (request → loan, AM-6), exactly as at
 * the check; while the payout is PREPARED, payments, closing, part release and renewal of the loan are refused
 * (assertNoTopUpPayoutInFlight), so the check books on the figures the money was sent on.
 */
export async function topUpPayoutTerms(tx: Tx, actor: Actor, request: RequestRecord): Promise<PayoutTerms> {
  const d = requestData(request);
  assertCan(actor, 'payout.prepare', { branchId: request.branchId });
  const loan = await loadServicedLoan(tx, actor, 'payout.prepare', d.loanId, { lock: true });
  if (loan.status !== 'OPEN') throw new ValidationError('This loan is no longer open, so the top-up cannot be paid out.');
  // Decision Q4 pattern: no money leaves for a top-up whose addendum cannot be printed.
  const [c] = await tx.select({ language: customers.preferredLanguage }).from(customers).where(eq(customers.id, requestCustomerId(request)));
  if (!(await topUpAddendumTemplate(tx, c?.language ?? 'en'))) throw new ValidationError(NO_FINAL_TOPUP_ADDENDUM_MESSAGE);
  await assertApprovedTopUpStands(tx, loan, d, todayIST());
  return { amountPaise: BigInt(d.netPayoutPaise), loanId: d.loanId, concernId: loan.concernId };
}

/**
 * checkPayout of a TOPUP payout: TOP_UP event (rate ids in the payload) + posting + addendum outbox (FINAL TOPUP_ADDENDUM, Q4).
 * Inside checkPayout's transaction (payout and request already locked). In order: the loan row (FOR UPDATE) → the
 * approved figures re-checked on the payout date (loan open; the gold still allows the top-up at the latest approved
 * rate; the dues still cover what the approval takes from it — a payment since then makes it refuse) → interest
 * recognised first (A's postInterestRecognition, the difference — 3a M-7) → TOP_UP event (approved amount, settled dues,
 * net payout = the payout, servicing.topUp as approved) → TOPUP posting → customer event → addendum outbox row → the
 * loan's open top-up offer closed → audit last.
 */
export async function completeTopUp(tx: Tx, actor: Actor, input: PayoutCompletionInput): Promise<PayoutCompletion> {
  const { payout: p, request: r, businessDate } = input;
  const d = requestData(r);
  if (p.purpose !== 'TOPUP' || p.requestId !== r.id || p.customerId !== r.customerId) throw new ValidationError('This payout is not the payout of this top-up.');
  if (p.status !== 'PREPARED') throw new ConflictError('This payout was already checked or cancelled.');
  if (p.amountPaise !== BigInt(d.netPayoutPaise) || r.amountPaise !== BigInt(d.amountPaise)) {
    throw new ValidationError(`The payout amount does not match the approved top-up. ${CANNOT_PAY_WAY_OUT}`);
  }
  const loan = await loadServicedLoan(tx, actor, 'payout.check', d.loanId, { lock: true });
  const amount = BigInt(d.amountPaise);
  const settled = { interestPaise: BigInt(d.settleInterestPaise), penalPaise: BigInt(d.settlePenalPaise) };
  // Re-checked on the payout date (as at prepare): loan open, the gold still allows it, no payment since the approval.
  // m-B2: the gold rates the check re-validated at (the payout day's) are the ones recorded on the TOP_UP and its addendum.
  const checkedAt = await assertApprovedTopUpStands(tx, loan, d, businessDate);
  const scheme = pinnedScheme(loan);
  const ctx = { loanId: loan.id, subHead: loan.subHead, concernId: loan.concernId, concernCode: loan.concernCode, loanType: 'GOLD' as const, branchId: r.branchId, businessDate };
  await ensureServicingAccounts(tx, { concernId: loan.concernId, concernCode: loan.concernCode, loanType: 'GOLD' });

  // 1. Interest (and penal) recognised up to the top-up, first: the difference between the engine's dues and the ledger.
  const dues = fromEngine(() => servicingDues(loan.events, scheme.stored, businessDate, engineOptions(loan)));
  const held = await loanReceivables(tx, loan);
  const recognise = { interestPaise: interestToRecognise(dues.interestDuePaise, held.interestPaise), penalPaise: interestToRecognise(dues.penalDuePaise, held.penalPaise) };
  // Nothing to recognise (e.g. a top-up on the loan's first day): no posting at all.
  const recognition = recognise.interestPaise === 0n && recognise.penalPaise === 0n ? [] : postInterestRecognition({ ...ctx, ...recognise, source: { type: 'payout', id: p.id } });
  const recognitionIds: string[] = [];
  for (const draft of recognition) recognitionIds.push((await post(tx, actor, draft)).transactionId);

  // 2. The TOP_UP event (the engine's payload; columns = eventColumnsFor).
  const payload = topUpPayloadSchema.parse({
    requestId: r.id, amountPaise: amount.toString(), settled: { interestPaise: d.settleInterestPaise, penalPaise: d.settlePenalPaise },
    netPayoutPaise: d.netPayoutPaise, goldRateIds: checkedAt.goldRateIds, rules: d.rules,
  });
  const cols = eventColumnsFor('TOP_UP', payload);
  const [ev] = await tx.insert(loanEvents).values({
    loanId: loan.id, seq: nextSeq(loan), kind: 'TOP_UP', eventDate: businessDate, principalPaise: cols.principalPaise, interestPaise: cols.interestPaise,
    payload, createdBy: actor.staffId,
  }).returning({ id: loanEvents.id });

  // 3. The posting: DR principal / CR the payout's source, interest and penal receivable.
  const [src] = await tx.select({ code: ledgerAccounts.code }).from(ledgerAccounts).where(eq(ledgerAccounts.id, p.sourceAccountId));
  if (!src) throw new ValidationError('The payout’s source account was not found.');
  const posted = await post(tx, actor, postTopUp({
    ...ctx, payoutId: p.id, topUpPaise: amount, interestDeductedPaise: settled.interestPaise, penalDeductedPaise: settled.penalPaise, sourceAccountCode: src.code,
  }));

  await tx.insert(customerEvents).values({
    customerId: loan.customerId, kind: 'LOAN_TOPPED_UP', actorStaffId: actor.staffId, entityType: 'loan', entityId: loan.id,
    summary: toAuditJson({ subHead: loan.subHead, topUpPaise: amount, netPayoutPaise: BigInt(d.netPayoutPaise), mode: p.mode }) as Record<string, unknown>,
  });
  // The addendum is generated after the commit from this outbox row (never in the money transaction).
  const [job] = await tx.insert(documentJobs).values({
    kind: 'TOPUP_ADDENDUM', sourceType: 'loan_event', sourceId: ev!.id, loanId: loan.id, customerId: loan.customerId,
  }).returning({ id: documentJobs.id });
  await closeTopUpOffers(tx, loan.id, actor.staffId); // m-B1: every open offer of the loan (any month)
  await recordAudit(tx, {
    actorStaffId: actor.staffId, action: 'loan.topped_up', entityType: 'loan', entityId: loan.id,
    after: {
      subHead: loan.subHead, requestId: r.id, ref: r.ref, payoutId: p.id, topUpPaise: amount, settledInterestPaise: settled.interestPaise,
      settledPenalPaise: settled.penalPaise, netPayoutPaise: BigInt(d.netPayoutPaise), rules: d.rules, goldRateIds: checkedAt.goldRateIds,
      approvedGoldRateIds: d.goldRateIds, rateDate: checkedAt.rateDate,
      topUpEventId: ev!.id, ledgerTransactionId: posted.transactionId, recognitionTransactionIds: recognitionIds, documentJobId: job!.id, businessDate,
    },
    ip: actor.ip,
  });
  return { kind: 'TOPUP_COMPLETED', loanId: loan.id, subHead: loan.subHead, ledgerTransactionId: posted.transactionId, topUpEventId: ev!.id };
}

// ---------------------------------------------------------------- top-up offers (opt-in customers only)

export { closeTopUpOffers, topUpOfferKeyPrefix } from './topup-renewal-shared';
const monthOf = (iso: string) => iso.slice(0, 7);

/**
 * Raises a `renewal.topUpOffer` My-actions item (Operations of the loan's branch) for each listed loan whose customer opted in
 * to offers (Stage 2 marketing opt-in) — no message is sent by 3b. Once per loan and month: I-16 an offer done (or
 * dismissed) this month is not raised again the next morning. m-B1: offers of loans no longer listed are closed.
 */
export async function raiseTopUpOffers(db: DbOrTx, today: string): Promise<number> {
  let raised = 0;
  const listed = new Set<string>();
  for (const { row, loan } of await eligibleRows(db, null, today)) {
    if (!loan.marketingOptIn) continue;
    listed.add(loan.id);
    const dedupeKey = topUpOfferKeyPrefix(loan.id) + monthOf(today);
    const [seen] = await db.select({ id: actionItems.id }).from(actionItems).where(eq(actionItems.dedupeKey, dedupeKey)).limit(1);
    if (seen) continue; // open, done or dismissed this month: never raised twice (I-16)
    const item = await createActionItem(db, {
      kind: 'renewal.topUpOffer', assigneeRole: 'OPERATIONS', branchId: loan.branchId, entityType: 'loan', entityId: loan.id, href: `/loans/${loan.id}/top-up`,
      params: { customer: loan.customerName, subHead: loan.subHead, amount: formatINR(row.maxTopUpPaise) }, dedupeKey,
    });
    if (item) raised += 1;
  }
  const open = await db.select({ key: actionItems.dedupeKey }).from(actionItems).where(and(eq(actionItems.kind, 'renewal.topUpOffer'), isNull(actionItems.doneAt)));
  for (const o of open) {
    const loanId = o.key?.split(':')[1];
    if (loanId && !listed.has(loanId)) await closeTopUpOffers(db, loanId, null);
  }
  return raised;
}


export { servicingRequestForEdit, servicingSummaryFacts, type ServicingSummaryFacts } from './topup-renewal-shared';
// Track B's document generators (the outbox kinds B writes) — re-exported here because the package index is shared.
export { TRACK_B_DOCUMENT_GENERATORS, renewalAgreementDocument, topUpAddendumDocument, type DocumentJobSource } from './topup-renewal-documents';
