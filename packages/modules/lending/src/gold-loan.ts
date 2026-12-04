// Owner: 3a track F (Gold-loan journey). Replace the body, keep the signature.
import { z } from 'zod';
import {
  alias, and, appraisalGoldRates, appraisals, branches, concerns, count, customers, desc, documents, eq, goldRates, inArray, isNull, jewels, max,
  requests, schemeVersions, schemes, sql, staff, type DbOrTx, type Tx,
} from '@mmgc/db';
import {
  CHECKLIST_STATUSES, addDays, appraisalEligibilitySchema, todayIST, appraisalValuationSchema, goldLoanRequestDataSchema, isBookableSchemeConfig, isUuid,
  parseStoredSchemeConfig, positivePaiseString, type AppraisalEligibilitySnapshot, type AppraisalStatus, type AppraisalValuationSnapshot,
  type ChecklistStatus, type DocumentType, type GoldLoanRequestData,
} from '@mmgc/domain';
import {
  NotFoundError, SettingNotSetError, StaleEditError, ValidationError, assertCan, branchScope, completeActionItemsByDedupeKey, getRequiredSetting, getSetting, getSettingStrict,
  parseInput, recordAudit, type Actor,
} from '@mmgc/platform';
import { assertMismatchGate } from '@mmgc/kyc';
import { copilotGate, copilotReview } from './copilot';
import { NO_FINAL_AGREEMENT_MESSAGE, agreementForBooking } from '@mmgc/pdf';
import { assertFlaggedLoanPolicy } from './flagged';
import { cancelRequest, closeRequest, raiseRequest, resubmitRequest, requestCustomerId } from '@mmgc/workflow';
import { appraisalCompletedItemKey, approvedGoldRatesOn, dayLabel, freeAppraisal } from './appraisal';

/** The settings `documents.checklists` entry the journey uses. */
export const GOLD_LOAN_CHECKLIST_TYPE = 'GOLD_LOAN';

const uuid = (what: string) => z.uuid(`Choose ${what}`);
const checklistItemInput = z
  .object({
    itemCode: z.string().regex(/^[A-Z][A-Z0-9_]{0,39}$/, 'Unknown checklist item'),
    status: z.enum(CHECKLIST_STATUSES, 'Mark each document as with us or with the customer'),
    note: z.string().trim().max(200, 'Keep the note under 200 characters').nullish(),
  })
  .strict();
const choiceInput = z.object({
  schemeId: uuid('a scheme'),
  schemeVersion: z.number().int().min(1),
  schemeChoiceReason: z.string().trim().max(500, 'Keep the reason under 500 characters').nullish(),
  amountPaise: positivePaiseString,
  checklist: z.array(checklistItemInput).max(60),
  /** Stage 10 · C: the reason to go ahead with the case copilot's warnings. */
  copilotReason: z.string().trim().max(500).nullish(),
});
const submitInput = choiceInput.extend({ appraisalId: uuid('an appraisal') }).strict();
const resubmitInput = choiceInput.extend({
  requestId: uuid('a request'),
  expectedVersion: z.number().int().min(1),
  /** Another COMPLETED appraisal of the same customer (product owner, 30 Nov); omitted or the request's own = keep it. */
  appraisalId: uuid('an appraisal').optional(),
}).strict();
const cancelInput = z.object({
  requestId: uuid('a request'),
  expectedVersion: z.number().int().min(1),
  reason: z.string().trim().min(3, 'Say why the request is cancelled').max(500, 'Keep the reason under 500 characters'),
}).strict();

export interface GoldLoanChecklistTemplate {
  label: string;
  items: { code: string; label: string; documentType: DocumentType | null; required: boolean }[];
}

/** The GOLD_LOAN checklist from settings `documents.checklists`; null until an MD sets one up (the PDF does not list it). */
export async function goldLoanChecklist(db: DbOrTx): Promise<GoldLoanChecklistTemplate | null> {
  const all = await getSetting(db, 'documents.checklists');
  const c = all.find((x) => x.requestType === GOLD_LOAN_CHECKLIST_TYPE);
  return c ? { label: c.label, items: c.items.map((i) => ({ code: i.code, label: i.label, documentType: i.documentType, required: i.required })) } : null;
}

interface AppraisalForChoice {
  id: string;
  customerId: string;
  branchId: string;
  status: AppraisalStatus;
  rateDate: string | null;
  version: number;
  eligibility: unknown;
}

const choiceColumns = {
  id: appraisals.id, customerId: appraisals.customerId, branchId: appraisals.branchId, status: appraisals.status,
  rateDate: appraisals.rateDate, eligibility: appraisals.eligibility, version: appraisals.version,
};

/** Where an appraisal's gold rate stands for booking (the journey's note / warning, and the refusals at submit). */
export interface JourneyRateCheck {
  /**
   * NOT_SET = no MD has set appraisal.maxRateAgeDays; TOO_OLD = older than it; REVISED = a later approval replaced a
   * pinned rate of that date (only with an appraisal); LAST_DAY = today is the last usable day; OK. Submit is refused for
   * NOT_SET, TOO_OLD and REVISED.
   */
  state: 'OK' | 'LAST_DAY' | 'TOO_OLD' | 'NOT_SET' | 'REVISED';
  maxRateAgeDays: number | null;
  /** The last business date a loan may be booked on this rate (null while the setting is not set). */
  lastDay: string | null;
  /** Purities whose pinned rate is no longer the approved rate of the rate date (empty without an appraisal). */
  revisedPurities: number[];
}

/**
 * The purities of the appraisal's jewels whose pinned rate is not (or no longer) the approved rate of `rateDate`: same
 * order as approvedGoldRatesOn (B) — decided, then proposed, then id — restricted to that date (booking, track D, checks the same).
 */
async function revisedPurities(db: DbOrTx, appraisalId: string, rateDate: string): Promise<number[]> {
  const [pinned, purities] = await Promise.all([
    db.select({ purity: appraisalGoldRates.purity, goldRateId: appraisalGoldRates.goldRateId, status: goldRates.status, rateDate: goldRates.rateDate })
      .from(appraisalGoldRates).innerJoin(goldRates, eq(goldRates.id, appraisalGoldRates.goldRateId))
      .where(eq(appraisalGoldRates.appraisalId, appraisalId)),
    db.selectDistinct({ purity: jewels.purityPpt }).from(jewels).where(eq(jewels.appraisalId, appraisalId)),
  ]);
  const ps = purities.map((p) => p.purity).sort((x, y) => x - y);
  // Track B's shared helper (integration): approved rates of exactly that date, latest decision first — as booking.
  const current = await approvedGoldRatesOn(db, rateDate, ps);
  return ps.filter((purity) => {
    const pin = pinned.find((p) => p.purity === purity);
    const approved = current.find((c) => c.purity === purity);
    return !pin || pin.status !== 'APPROVED' || pin.rateDate !== rateDate || !approved || approved.id !== pin.goldRateId;
  });
}

/**
 * appraisal.maxRateAgeDays (required, no default) against the rate date, as booking (track D) reads it; with
 * `appraisalId`, also whether its pinned rates are still the approved rates of that date.
 */
export async function journeyRateCheck(db: DbOrTx, rateDate: string, today: string = todayIST(), appraisalId?: string): Promise<JourneyRateCheck> {
  let maxAge: number;
  try {
    maxAge = await getRequiredSetting(db, 'appraisal.maxRateAgeDays');
  } catch (e) {
    if (e instanceof SettingNotSetError) return { state: 'NOT_SET', maxRateAgeDays: null, lastDay: null, revisedPurities: [] };
    throw e;
  }
  const lastDay = addDays(rateDate, maxAge);
  if (lastDay < today) return { state: 'TOO_OLD', maxRateAgeDays: maxAge, lastDay, revisedPurities: [] };
  const revised = appraisalId ? await revisedPurities(db, appraisalId, rateDate) : [];
  const state = revised.length > 0 ? 'REVISED' : lastDay === today ? 'LAST_DAY' : 'OK';
  return { state, maxRateAgeDays: maxAge, lastDay, revisedPurities: revised };
}

/**
 * The same gold-rate refusals as booking (bookGoldLoan, track D), caught before the request goes for approval:
 * the appraisal's rate date must be within appraisal.maxRateAgeDays of today (refused while the setting is not set),
 * and every purity's pinned rate must still be the approved rate of that date (a later approval of the same day replaces it).
 */
async function assertRatesCurrent(db: DbOrTx, a: AppraisalForChoice, today: string): Promise<void> {
  if (!a.rateDate) throw new ValidationError('This appraisal has no gold rate. Ask the appraiser to complete it again.');
  const check = await journeyRateCheck(db, a.rateDate, today, a.id);
  if (check.state === 'NOT_SET') {
    throw new ValidationError('An MD must first set the oldest gold rate a loan may use (Appraisals → Settings → Age of the gold rate at booking).');
  }
  if (check.state === 'TOO_OLD') {
    throw new ValidationError(
      `The appraisal used the gold rate of ${dayLabel(a.rateDate)}, more than ${check.maxRateAgeDays} day(s) ago. Appraise the gold again at today's rate.`,
    );
  }
  if (check.state === 'REVISED') {
    throw new ValidationError(
      `The ${check.revisedPurities.join(', ')} gold rate the appraisal used is no longer the approved rate of ${dayLabel(a.rateDate)}. Appraise the gold again at the approved rate.`,
    );
  }
}

/**
 * Final review I2: what booking will need, checked before the request goes for approval (booking is the wrong place
 * to find out): a loan number series for the concern (setting loan.series) and a loan agreement template in the
 * a FINAL loan agreement in the customer's language or English — the same lookup booking uses (@mmgc/pdf
 * agreementForBooking; decision Q4: never a draft).
 */
async function assertBookingSetUp(db: DbOrTx, concernId: string, customerId: string): Promise<void> {
  const [c] = await db.select({ code: concerns.code }).from(concerns).where(eq(concerns.id, concernId));
  const series = (await getSettingStrict(db, 'loan.series')).find((x) => x.concernCode === c?.code && x.loanType === 'GOLD');
  if (!c || !series) {
    throw new ValidationError(`There is no loan number series for ${c?.code ?? 'this concern'} gold loans, so this loan could not be booked. Ask an MD to add one in Settings before you submit.`);
  }
  const [cust] = await db.select({ language: customers.preferredLanguage }).from(customers).where(eq(customers.id, customerId));
  if (!(await agreementForBooking(db, cust?.language ?? 'en'))) throw new ValidationError(NO_FINAL_AGREEMENT_MESSAGE);
}

/** A PENDING / RETURNED request that still holds the appraisal (one open request per appraisal). */
async function openRequestOn(db: DbOrTx, appraisalId: string): Promise<{ id: string; ref: string } | null> {
  const [r] = await db.select({ id: requests.id, ref: requests.ref }).from(requests)
    .where(and(eq(requests.appraisalId, appraisalId), inArray(requests.status, ['PENDING', 'RETURNED'])));
  return r ?? null;
}

/**
 * Checks a scheme / amount / checklist choice against a completed appraisal's frozen eligibility and builds the
 * GOLD_LOAN requests.data. Field errors are keyed by the input names (schemeId, schemeChoiceReason, amountPaise,
 * checklist.<code>).
 */
async function buildRequestData(db: DbOrTx, a: AppraisalForChoice, input: z.infer<typeof choiceInput>): Promise<GoldLoanRequestData> {
  const parsed = appraisalEligibilitySchema.safeParse(a.eligibility);
  if (!parsed.success) throw new ValidationError('This appraisal has no scheme list. Ask the appraiser to complete it again.');
  const eligibility = parsed.data;
  const offer = eligibility.schemes.find((s) => s.schemeId === input.schemeId && s.schemeVersion === input.schemeVersion);
  if (!offer) {
    throw new ValidationError('This scheme was not offered for this appraisal. Choose one from the list.', { schemeId: 'Choose a scheme from the list' });
  }
  if (!offer.eligible) {
    throw new ValidationError('This gold is not eligible under the chosen scheme. Choose an eligible scheme.', { schemeId: 'Choose an eligible scheme' });
  }
  const [scheme] = await db
    .select({
      concernId: schemes.concernId, active: schemes.active, loanType: schemes.loanType, config: schemeVersions.config, concernActive: concerns.active,
    })
    .from(schemeVersions)
    .innerJoin(schemes, eq(schemes.id, schemeVersions.schemeId))
    .innerJoin(concerns, eq(concerns.id, schemes.concernId))
    .where(and(eq(schemeVersions.schemeId, input.schemeId), eq(schemeVersions.version, input.schemeVersion)));
  if (!scheme || scheme.loanType !== 'GOLD') throw new ValidationError('This scheme was not found. Choose another scheme.', { schemeId: 'Choose a scheme from the list' });
  if (!scheme.active) throw new ValidationError('This scheme has been switched off since the appraisal. Choose another scheme.', { schemeId: 'Choose an active scheme' });
  // G-1 (controller rule): no lending under an inactive concern.
  if (!scheme.concernActive) {
    throw new ValidationError('This scheme’s concern has been switched off, so no loan can be given under it. Choose another scheme.', { schemeId: 'Choose an active scheme' });
  }
  // Controller decision (28 Nov): only the scheme's latest version is offered; an MD's later edit means the appraisal's
  // eligibility was worked out on old rules. (Whether booking must refuse it too is an open MMGC question.)
  const [{ latest } = { latest: null }] = await db.select({ latest: max(schemeVersions.version) }).from(schemeVersions)
    .where(eq(schemeVersions.schemeId, input.schemeId));
  if (latest !== input.schemeVersion) {
    throw new ValidationError('This scheme changed after the appraisal; check eligibility again.', { schemeId: 'This scheme has a newer version' });
  }
  const stored = parseStoredSchemeConfig(scheme.config);
  if (!isBookableSchemeConfig(stored)) {
    throw new ValidationError('This scheme version still needs an MD to choose some of its rules. Choose another scheme.', { schemeId: 'Choose another scheme' });
  }

  const best = eligibility.bestFit;
  const isBest = best !== null && best.schemeId === input.schemeId && best.schemeVersion === input.schemeVersion;
  const reason = input.schemeChoiceReason?.trim() || null;
  if (best !== null && !isBest && (reason === null || reason.length < 3)) {
    throw new ValidationError('Say why you chose a scheme other than the recommended one.', { schemeChoiceReason: 'Say why you chose this scheme' });
  }

  const amount = BigInt(input.amountPaise);
  const eligible = BigInt(offer.eligiblePaise);
  if (amount > eligible) {
    throw new ValidationError('The amount is more than this gold is eligible for under the chosen scheme.', {
      amountPaise: 'Enter an amount up to the eligible amount',
    });
  }
  const { minAmountPaise, maxAmountPaise } = stored.config;
  if (minAmountPaise !== null && amount < BigInt(minAmountPaise)) {
    throw new ValidationError('The amount is below the scheme’s minimum loan.', { amountPaise: 'Enter at least the scheme’s minimum' });
  }
  if (maxAmountPaise !== null && amount > BigInt(maxAmountPaise)) {
    throw new ValidationError('The amount is above the scheme’s maximum loan.', { amountPaise: 'Enter at most the scheme’s maximum' });
  }

  const checklist = await checkChecklist(db, a.customerId, input.checklist);
  return goldLoanRequestDataSchema.parse({
    appraisalId: a.id,
    concernId: scheme.concernId,
    schemeId: input.schemeId,
    schemeVersion: input.schemeVersion,
    schemeChoiceReason: isBest ? null : reason,
    amountPaise: amount.toString(),
    eligiblePaise: eligible.toString(),
    checklist,
  });
}

/**
 * The checklist as stored: every template item once, in template order (items not sent count as NOT_MARKED). A
 * required item is satisfied when it is WITH_US or the customer already has a current document of its type (as on the
 * Stage 2 checklist). Without a GOLD_LOAN template the checklist is empty.
 */
async function checkChecklist(db: DbOrTx, customerId: string, items: z.infer<typeof checklistItemInput>[]): Promise<GoldLoanRequestData['checklist']> {
  const template = await goldLoanChecklist(db);
  const byCode = new Map<string, z.infer<typeof checklistItemInput>>();
  for (const i of items) {
    if (byCode.has(i.itemCode)) throw new ValidationError('A checklist item was sent twice. Reload the page and try again.');
    byCode.set(i.itemCode, i);
  }
  if (!template) {
    if (items.length > 0) throw new ValidationError('There is no gold-loan checklist set up any more. Reload the page and try again.');
    return [];
  }
  const known = new Set(template.items.map((i) => i.code));
  if ([...byCode.keys()].some((c) => !known.has(c))) {
    throw new ValidationError('The checklist has changed. Reload the page and try again.');
  }
  const neededTypes = template.items.filter((i) => i.required && i.documentType).map((i) => i.documentType!);
  const onFile = new Set<string>(
    neededTypes.length === 0
      ? []
      : (await db.select({ type: documents.type }).from(documents)
        .where(and(eq(documents.customerId, customerId), isNull(documents.supersededAt), inArray(documents.type, neededTypes))))
        .map((d) => d.type),
  );
  const fieldErrors: Record<string, string> = {};
  const out = template.items.map((t) => {
    const sent = byCode.get(t.code);
    const status: ChecklistStatus = sent?.status ?? 'NOT_MARKED';
    if (t.required && status !== 'WITH_US' && !(t.documentType && onFile.has(t.documentType))) {
      fieldErrors[`checklist.${t.code}`] = `${t.label} is needed: keep it with us before you submit`;
    }
    return { itemCode: t.code, status, note: sent?.note?.trim() || null };
  });
  if (Object.keys(fieldErrors).length > 0) throw new ValidationError('Some required documents are not with us yet.', fieldErrors);
  return out;
}

const STATUS_MESSAGE: Record<Exclude<AppraisalStatus, 'COMPLETED'>, string> = {
  DRAFT: 'This appraisal is not finished yet. Wait for the appraiser to complete it.',
  USED: 'This appraisal is already used by another request.',
  CANCELLED: 'This appraisal was cancelled. Ask for a new appraisal.',
};

/**
 * requests.raise: SubmitGoldLoanInput → checks the appraisal is COMPLETED and not used, the scheme version is in its
 * eligibility snapshot and eligible, a reason when not the best fit, amount ≤ eligible (and within the scheme's
 * min/max), the GOLD_LOAN checklist's required items; then, in one transaction, marks the appraisal USED and calls
 * raiseRequest({ type: 'GOLD_LOAN', amountPaise, appraisalId, data: goldLoanRequestDataSchema }).
 */
export async function submitGoldLoanRequest(db: DbOrTx, actor: Actor, input: unknown): Promise<{ requestId: string; ref: string }> {
  assertCan(actor, 'requests.raise');
  const v = parseInput(submitInput, input);
  const scope = branchScope(actor, 'requests.raise');
  return db.transaction(async (tx) => {
    const [a] = await tx
      .select(choiceColumns)
      .from(appraisals)
      .where(and(eq(appraisals.id, v.appraisalId), scope ? eq(appraisals.branchId, scope) : undefined))
      .for('update');
    if (!a) throw new NotFoundError('This appraisal was not found.');
    assertCan(actor, 'requests.raise', { branchId: a.branchId });
    if (a.status !== 'COMPLETED') throw new ValidationError(STATUS_MESSAGE[a.status]);
    // Freed back to COMPLETED while its own request is sent back: that request still holds it.
    const held = await openRequestOn(tx, a.id);
    if (held) throw new ValidationError(`This appraisal is still on request ${held.ref}. Open that request to send it again, or cancel it first.`);
    await assertRatesCurrent(tx, a, todayIST());
    const warned = await assertFlaggedLoanPolicy(tx, a.customerId);
    const gate = await assertMismatchGate(tx, a.customerId); // Stage 10 · B: per kyc.mismatchAction
    const base = await buildRequestData(tx, a, v);
    const copilot = copilotGate(await copilotReview(tx, { customerId: a.customerId, eligibility: a.eligibility, schemeId: v.schemeId, schemeVersion: v.schemeVersion, amountPaise: v.amountPaise, mismatches: gate.warning }), v.copilotReason);
    const data = { ...base, ...(warned.length ? { riskFlagsWarned: warned } : {}), ...(gate.warning ? { documentMismatches: gate.warning } : {}), ...(copilot ? { copilot } : {}) };
    await assertBookingSetUp(tx, data.concernId, a.customerId);
    await tx.update(appraisals).set({ status: 'USED', version: sql`${appraisals.version} + 1` }).where(eq(appraisals.id, a.id));
    // Final review M1: the appraiser's hand-back ("continue the gold loan") is done once the appraisal is used. Re-check m1:
    // closed before raiseRequest, whose audit row takes the audit-chain lock (no row is written after that lock).
    await completeActionItemsByDedupeKey(tx, appraisalCompletedItemKey(a.id), actor.staffId);
    const r = await raiseRequest(tx, actor, {
      type: 'GOLD_LOAN', customerId: a.customerId, amountPaise: data.amountPaise, appraisalId: a.id, loanId: null, data,
    });
    // Last in the transaction (audit chain lock).
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'appraisal.used_by_request', entityType: 'appraisal', entityId: a.id,
      before: { status: 'COMPLETED' }, after: { status: 'USED', requestId: r.requestId, ref: r.ref }, ip: actor.ip,
    });
    return { requestId: r.requestId, ref: r.ref };
  });
}

/**
 * requests.raise: a RETURNED gold-loan request goes back for approval with a new scheme / amount / checklist choice,
 * checked exactly as on submit (gold rate age and approval, latest scheme version, eligibility, checklist), through the
 * workflow's resubmitRequest. Staff keep the request's appraisal or choose another COMPLETED appraisal of the same
 * customer (product owner, 30 Nov): the choice is then checked against that appraisal, and the workflow frees the old
 * appraisal and marks the new one USED in its own transaction (it locks the request and checks expectedVersion, so of two
 * sends at the same moment only one goes through). A send on an out-of-date version is refused here before the workflow.
 */
export async function resubmitGoldLoanRequest(db: DbOrTx, actor: Actor, input: unknown): Promise<{ requestId: string; ref: string }> {
  assertCan(actor, 'requests.raise');
  const v = parseInput(resubmitInput, input);
  const scope = branchScope(actor, 'requests.raise');
  const [r] = await db
    .select({
      id: requests.id, ref: requests.ref, type: requests.type, status: requests.status, appraisalId: requests.appraisalId, branchId: requests.branchId,
      customerId: requests.customerId, version: requests.version,
    })
    .from(requests)
    .where(and(eq(requests.id, v.requestId), scope ? eq(requests.branchId, scope) : undefined));
  if (!r || r.type !== 'GOLD_LOAN' || !r.appraisalId) throw new NotFoundError('This request was not found.');
  assertCan(actor, 'requests.raise', { branchId: r.branchId });
  if (r.version !== v.expectedVersion) throw new StaleEditError();
  if (r.status !== 'RETURNED') throw new ValidationError('Only a request that was sent back can be sent again.');

  const switching = v.appraisalId !== undefined && v.appraisalId !== r.appraisalId;
  let a: AppraisalForChoice | undefined;
  if (switching) {
    [a] = await db.select(choiceColumns).from(appraisals)
      .where(and(eq(appraisals.id, v.appraisalId!), scope ? eq(appraisals.branchId, scope) : undefined));
    if (!a || a.customerId !== r.customerId) {
      throw new ValidationError('Choose a completed appraisal of this customer.', { appraisalId: 'Choose a completed appraisal of this customer' });
    }
    if (a.status !== 'COMPLETED') {
      throw new ValidationError('This appraisal is not completed, or another request already uses it. Choose another.', { appraisalId: 'Choose a completed appraisal' });
    }
    // Freed back to COMPLETED while its own request is sent back: that request still holds it (one open request per appraisal).
    const busy = await openRequestOn(db, a.id);
    if (busy) {
      throw new ValidationError(`This appraisal is still on request ${busy.ref}. Cancel that request first, or choose another appraisal.`, {
        appraisalId: 'Choose an appraisal no other request uses',
      });
    }
  } else {
    [a] = await db.select(choiceColumns).from(appraisals).where(eq(appraisals.id, r.appraisalId));
    // USED by this request, or freed back to COMPLETED while it was returned (the workflow marks it USED again).
    if (!a || (a.status !== 'USED' && a.status !== 'COMPLETED')) {
      throw new ValidationError('This request’s appraisal can no longer be used. Choose another completed appraisal, or cancel the request.');
    }
  }
  await assertRatesCurrent(db, a, todayIST());
  const warned = await assertFlaggedLoanPolicy(db, requestCustomerId(r));
  const gate = await assertMismatchGate(db, requestCustomerId(r)); // Stage 10 · B
  const base = await buildRequestData(db, a, v);
  const copilot = copilotGate(await copilotReview(db, {
    customerId: requestCustomerId(r), eligibility: a.eligibility, schemeId: v.schemeId, schemeVersion: v.schemeVersion, amountPaise: v.amountPaise, mismatches: gate.warning, excludeRequestId: r.id,
  }), v.copilotReason); // Stage 10 · C
  const data = { ...base, ...(warned.length ? { riskFlagsWarned: warned } : {}), ...(gate.warning ? { documentMismatches: gate.warning } : {}), ...(copilot ? { copilot } : {}) };
  await assertBookingSetUp(db, data.concernId, requestCustomerId(r));
  await resubmitRequest(db, actor, {
    requestId: r.id, expectedVersion: v.expectedVersion, data, amountPaise: data.amountPaise,
    // M9: the workflow re-checks, under its lock, that the appraisal is still the version this choice was checked against.
    ...(switching ? { appraisalId: a.id, appraisalVersion: a.version } : {}),
  });
  return { requestId: r.id, ref: r.ref };
}

/**
 * Re-check m1: the rows a cancel / close changes are locked BEFORE the workflow writes its audit row (which takes the
 * company-wide audit-chain lock), in booking's order (request → appraisal), so no transaction ever waits for a row while
 * holding that lock. Returns the appraisal's status and version as locked.
 */
// Re-check m5 (accepted): REJECT frees the appraisal inside workflow (decideStep), while cancel and close free it here,
// because they are lending's gold-loan entry points (the web routes a GOLD_LOAN cancel / close only through these).
async function lockRequestThenAppraisal(tx: Tx, requestId: string, appraisalId: string | null) {
  await tx.select({ id: requests.id }).from(requests).where(eq(requests.id, requestId)).for('update');
  if (!appraisalId) return null;
  const [a] = await tx.select({ status: appraisals.status, version: appraisals.version }).from(appraisals).where(eq(appraisals.id, appraisalId)).for('update');
  return a ?? null;
}

/**
 * requests.raise: the raiser cancels a gold-loan request (workflow cancelRequest, reason required); its appraisal then
 * goes back to COMPLETED so the customer's gold need not be appraised again.
 */
export async function cancelGoldLoanRequest(db: DbOrTx, actor: Actor, input: unknown): Promise<void> {
  assertCan(actor, 'requests.raise');
  const v = parseInput(cancelInput, input);
  const scope = branchScope(actor, 'requests.raise');
  const [r] = await db
    .select({ id: requests.id, type: requests.type, appraisalId: requests.appraisalId })
    .from(requests)
    .where(and(eq(requests.id, v.requestId), scope ? eq(requests.branchId, scope) : undefined));
  if (!r || r.type !== 'GOLD_LOAN') throw new NotFoundError('This request was not found.');
  // Integration: C's cancel and B's freeAppraisal in ONE transaction — never a cancelled request on a USED appraisal.
  await db.transaction(async (tx) => {
    const a = await lockRequestThenAppraisal(tx, r.id, r.appraisalId);
    await cancelRequest(tx, actor, { requestId: r.id, expectedVersion: v.expectedVersion, reason: v.reason });
    if (r.appraisalId && a?.status === 'USED') await freeAppraisal(tx, actor, { appraisalId: r.appraisalId, expectedVersion: a.version, to: 'COMPLETED' });
  });
}

/**
 * requests.close (product owner, 30 Nov, Q1): an OH or MD who did not raise it closes a gold-loan request that has an
 * approved step but is not paid out (workflow closeRequest: reason, history, customer event, items, audit; refused while
 * a payout is prepared), and its appraisal goes back to COMPLETED in the SAME transaction (B's freeAppraisal, audited) —
 * one way per case, as the raiser's cancel.
 */
export async function closeGoldLoanRequest(db: DbOrTx, actor: Actor, input: unknown): Promise<void> {
  assertCan(actor, 'requests.close');
  const v = parseInput(cancelInput, input);
  const scope = branchScope(actor, 'requests.close');
  const [r] = await db
    .select({ id: requests.id, type: requests.type, appraisalId: requests.appraisalId })
    .from(requests)
    .where(and(eq(requests.id, v.requestId), scope ? eq(requests.branchId, scope) : undefined));
  if (!r || r.type !== 'GOLD_LOAN') throw new NotFoundError('This request was not found.');
  await db.transaction(async (tx) => {
    const a = await lockRequestThenAppraisal(tx, r.id, r.appraisalId);
    await closeRequest(tx, actor, { requestId: r.id, expectedVersion: v.expectedVersion, reason: v.reason });
    if (r.appraisalId && a?.status === 'USED') await freeAppraisal(tx, actor, { appraisalId: r.appraisalId, expectedVersion: a.version, to: 'COMPLETED' });
  });
}

// ---------- Reads for the journey screens (requests.raise, branch-scoped) ----------

export interface JourneyCustomer {
  id: string;
  cid: string;
  fullName: string;
  branchId: string;
  branchName: string;
}

/** "CID0187", "cid 187" or "187" → "CID0187"; null when it is not a CID. */
export function normaliseCidInput(text: string): string | null {
  const s = text.replace(/\s+/g, '').toUpperCase();
  const digits = s.startsWith('CID') ? s.slice(3) : s;
  if (!/^\d{1,12}$/.test(digits)) return null;
  const n = Number(digits);
  return Number.isSafeInteger(n) && n >= 1 ? `CID${String(n).padStart(4, '0')}` : null;
}

/** The customer for the journey, by uuid or CID, within the actor's branch scope (NotFound outside it). */
export async function findJourneyCustomer(db: DbOrTx, actor: Actor, idOrCid: string): Promise<JourneyCustomer> {
  assertCan(actor, 'requests.raise');
  const scope = branchScope(actor, 'requests.raise');
  const key = idOrCid.trim();
  const cid = isUuid(key) ? null : normaliseCidInput(key);
  if (!isUuid(key) && !cid) throw new ValidationError('Enter the customer’s CID, like CID0187.', { cid: 'Enter a CID like CID0187' });
  const [c] = await db
    .select({ id: customers.id, cid: customers.cid, fullName: customers.fullName, branchId: customers.branchId, branchName: branches.name })
    .from(customers)
    .innerJoin(branches, eq(branches.id, customers.branchId))
    .where(and(cid ? eq(customers.cid, cid) : eq(customers.id, key), scope ? eq(customers.branchId, scope) : undefined));
  if (!c) throw new NotFoundError('No customer with this CID in your branch. Check the number, or register the customer first.');
  return c;
}

export interface JourneyAppraisalRow {
  id: string;
  status: AppraisalStatus;
  /** Requested from the appraisers and not taken yet. */
  waiting: boolean;
  appraiserName: string | null;
  requestedByName: string | null;
  createdAt: Date;
  completedAt: Date | null;
  rateDate: string | null;
  totalNetMg: number | null;
  metalValuePaise: bigint | null;
  jewelCount: number;
  version: number;
  /** A PENDING / RETURNED request already on this appraisal (e.g. returned and its appraisal freed): use that request instead. */
  openRequest: { id: string; ref: string } | null;
}

/** The customer's appraisals the journey can use or wait for (DRAFT and COMPLETED), newest first. */
export async function listJourneyAppraisals(db: DbOrTx, actor: Actor, customerId: string): Promise<JourneyAppraisalRow[]> {
  const c = await findJourneyCustomer(db, actor, customerId);
  const appraiser = alias(staff, 'appraiser');
  const requester = alias(staff, 'requester');
  const jewelCounts = db.select({ appraisalId: jewels.appraisalId, n: count().as('n') }).from(jewels).groupBy(jewels.appraisalId).as('jc');
  const rows = await db
    .select({
      id: appraisals.id, status: appraisals.status, appraiserId: appraisals.appraiserStaffId, appraiserName: appraiser.name,
      requestedByName: requester.name, createdAt: appraisals.createdAt, completedAt: appraisals.completedAt, rateDate: appraisals.rateDate,
      totalNetMg: appraisals.totalNetMg, metalValuePaise: appraisals.metalValuePaise, jewelCount: jewelCounts.n, version: appraisals.version,
    })
    .from(appraisals)
    .leftJoin(appraiser, eq(appraiser.id, appraisals.appraiserStaffId))
    .leftJoin(requester, eq(requester.id, appraisals.requestedBy))
    .leftJoin(jewelCounts, eq(jewelCounts.appraisalId, appraisals.id))
    .where(and(eq(appraisals.customerId, c.id), inArray(appraisals.status, ['DRAFT', 'COMPLETED'])))
    .orderBy(desc(appraisals.createdAt), desc(appraisals.id))
    .limit(20);
  const open = rows.length === 0 ? [] : await db.select({ appraisalId: requests.appraisalId, id: requests.id, ref: requests.ref }).from(requests)
    .where(and(inArray(requests.appraisalId, rows.map((r) => r.id)), inArray(requests.status, ['PENDING', 'RETURNED'])));
  return rows.map(({ appraiserId, jewelCount, ...r }) => {
    const req = open.find((o) => o.appraisalId === r.id);
    return {
      ...r, waiting: r.status === 'DRAFT' && appraiserId === null, jewelCount: Number(jewelCount ?? 0),
      openRequest: req ? { id: req.id, ref: req.ref } : null,
    };
  });
}

export interface JourneyAppraisal {
  id: string;
  customerId: string;
  status: AppraisalStatus;
  appraiserName: string | null;
  completedAt: Date | null;
  valuation: AppraisalValuationSnapshot | null;
  eligibility: AppraisalEligibilitySnapshot | null;
  jewelCount: number;
  version: number;
  /** A PENDING / RETURNED request still holding it (then the journey links to that request instead of the steps). */
  openRequest: { id: string; ref: string } | null;
}

/** One appraisal with its frozen valuation and per-scheme eligibility, for the scheme and amount steps. */
export async function getJourneyAppraisal(db: DbOrTx, actor: Actor, appraisalId: string): Promise<JourneyAppraisal> {
  assertCan(actor, 'requests.raise');
  if (!isUuid(appraisalId)) throw new NotFoundError('This appraisal was not found.');
  const scope = branchScope(actor, 'requests.raise');
  const [a] = await db
    .select({
      id: appraisals.id, customerId: appraisals.customerId, status: appraisals.status, appraiserName: staff.name, completedAt: appraisals.completedAt,
      valuation: appraisals.valuation, eligibility: appraisals.eligibility, version: appraisals.version,
    })
    .from(appraisals)
    .leftJoin(staff, eq(staff.id, appraisals.appraiserStaffId))
    .where(and(eq(appraisals.id, appraisalId), scope ? eq(appraisals.branchId, scope) : undefined));
  if (!a) throw new NotFoundError('This appraisal was not found.');
  const [[{ n } = { n: 0 }], openRequest] = await Promise.all([
    db.select({ n: count() }).from(jewels).where(eq(jewels.appraisalId, a.id)),
    openRequestOn(db, a.id),
  ]);
  const valuation = appraisalValuationSchema.safeParse(a.valuation);
  const eligibility = appraisalEligibilitySchema.safeParse(a.eligibility);
  return {
    id: a.id, customerId: a.customerId, status: a.status, appraiserName: a.appraiserName, completedAt: a.completedAt,
    valuation: valuation.success ? valuation.data : null,
    eligibility: eligibility.success ? eligibility.data : null,
    jewelCount: Number(n),
    version: a.version,
    openRequest,
  };
}

export interface JourneySchemeTerms {
  schemeId: string;
  schemeVersion: number;
  active: boolean;
  /** The scheme's newest version: when it is not schemeVersion, an MD changed the scheme after the appraisal (refused at submit). */
  latestVersion: number;
  minAmountPaise: bigint | null;
  maxAmountPaise: bigint | null;
  tenure: { unit: 'DAYS' | 'MONTHS'; count: number } | null;
}

/** The current state (switched off? replaced by a newer version?) and amount limits of the scheme versions an appraisal offered. */
export async function journeySchemeTerms(db: DbOrTx, offers: readonly { schemeId: string; schemeVersion: number }[]): Promise<JourneySchemeTerms[]> {
  if (offers.length === 0) return [];
  const rows = await db
    .select({
      schemeId: schemeVersions.schemeId, version: schemeVersions.version, config: schemeVersions.config,
      // G-1: a scheme under an inactive concern counts as switched off (no lending under it).
      active: sql<boolean>`${schemes.active} AND ${concerns.active}`,
    })
    .from(schemeVersions)
    .innerJoin(schemes, eq(schemes.id, schemeVersions.schemeId))
    .innerJoin(concerns, eq(concerns.id, schemes.concernId))
    .where(inArray(schemeVersions.schemeId, [...new Set(offers.map((o) => o.schemeId))]));
  return offers.flatMap((o) => {
    const r = rows.find((x) => x.schemeId === o.schemeId && x.version === o.schemeVersion);
    if (!r) return [];
    const latestVersion = Math.max(...rows.filter((x) => x.schemeId === o.schemeId).map((x) => x.version));
    let config: ReturnType<typeof parseStoredSchemeConfig>['config'] | null = null;
    try { config = parseStoredSchemeConfig(r.config).config; } catch { /* unreadable: no hints */ }
    return [{
      schemeId: o.schemeId, schemeVersion: o.schemeVersion, active: r.active, latestVersion,
      minAmountPaise: config?.minAmountPaise ? BigInt(config.minAmountPaise) : null,
      maxAmountPaise: config?.maxAmountPaise ? BigInt(config.maxAmountPaise) : null,
      tenure: config?.tenure ?? null,
    }];
  });
}

/** Types of the customer's current documents (a required checklist item with such a document counts as on file). */
export async function journeyDocumentsOnFile(db: DbOrTx, actor: Actor, customerId: string): Promise<DocumentType[]> {
  const c = await findJourneyCustomer(db, actor, customerId);
  const rows = await db.selectDistinct({ type: documents.type }).from(documents)
    .where(and(eq(documents.customerId, c.id), isNull(documents.supersededAt)));
  return rows.map((r) => r.type);
}
