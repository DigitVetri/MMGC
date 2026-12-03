// Owner: 3b track E. Non-gold EMI loans (PDF §7.8; spec §2.7): EMI_LOAN → chain → payout → bookEmiLoan (sub-head via
// nextLoanSubHead, schedule version 1, DISBURSAL event, posting); dues for A's counter; overdue list; foreclosure quote.
// Keep the stub signatures (s3b-contracts-report.md appendix). Services (db, actor, input: unknown) validate with
// parseInput; functions that compose into one business transaction take Tx. I6: callers run them inside gatedAction's
// transaction; PDFs only through the document_jobs outbox.
//
// One derivation: an EMI loan's figures come only from its stored schedule (emi_schedules / emi_instalments — rebuilt
// identically from the stored terms) and its PAYMENT / FEE_CHARGE events (less reversed ones) through @mmgc/domain
// emiDues / allocateEmiPayment / foreclosureQuote. Nothing else computes them.
import { createHash } from 'node:crypto';
import { z } from 'zod';
import {
  and, asc, branches, concerns, customerChecklistItems, customerEvents, customers, desc, documentJobs, documents, emiInstalments, emiSchedules, eq,
  inArray, isNull, ledgerAccounts, loanEvents, loans, lte, max, ne, payouts, requests, schemeVersions, schemes, vehicles, type DbOrTx, type Tx,
} from '@mmgc/db';
import {
  CHECKLIST_STATUSES, EMI_CONFIG_NEEDED_MESSAGE, LATE_CHARGE_PERCENT_NOT_YET_MESSAGE, emiLateChargeUsable, EmiRuleRequiredError, EmiScheduleError, SchemeConfigError, buildEmiSchedule, disbursalPayloadSchema,
  emiDues, emiDuesDate, emiLoanDuesOf, emiLoanInputs, emiLoanRequestDataSchema, feeChargePayloadSchema, foreclosureQuote, formatINR, isIsoDate, parseStoredLoanSchemeConfig,
  positivePaiseString, todayIST, type DocumentType, type EmiDues, type EmiFeeChargeLike, type EmiForeclosureQuote, type EmiInstalment, type EmiLoanRequestData,
  type EmiPaymentLike, type EmiSchedule, type EmiSchemeConfig, type LoanType,
} from '@mmgc/domain';
import { NO_FINAL_AGREEMENT_MESSAGE, agreementForBooking } from '@mmgc/pdf';
import { ensureServicingAccounts, post, postEmiDisbursal, postFeeCharge } from '@mmgc/ledger';
import {
  ConflictError, NotFoundError, ValidationError, assertCan, branchScope, completeActionItemsByDedupeKey, createActionItem, getSetting, parseInput, recordAudit,
  toAuditJson, type Actor,
} from '@mmgc/platform';
import { raiseRequest, requestCustomerId } from '@mmgc/workflow';
import { closeLoanInTx } from './closing';
import { assertFlaggedLoanPolicy } from './flagged';
import { nextLoanSubHead } from './loan-series';
import { postPaymentInTx } from './payments';
import type { EmiOverdueRow, EmiScheduleView, LoanDues, PayoutCompletion, PayoutCompletionInput, PayoutTerms, PostedPayment, RequestRecord } from './types-3b';
import { insuranceExpiryOf, newVehicleId, recordVehicleInTx, reserveRegNo, vehicleInputSchema } from './vehicles';

export type EmiLoanType = Exclude<LoanType, 'GOLD'>;
export const EMI_LOAN_TYPES = ['UNSECURED', 'BIKE', 'CAR'] as const satisfies readonly EmiLoanType[];
/** The settings `documents.checklists` entry per loan type (an MD sets them up; the PDF lists none). */
export const EMI_CHECKLIST_TYPE: Record<EmiLoanType, string> = { UNSECURED: 'UNSECURED_LOAN', BIKE: 'BIKE_LOAN', CAR: 'CAR_LOAN' };
const LOAN_TYPE_WORDS: Record<EmiLoanType, string> = { UNSECURED: 'Personal loan', BIKE: 'Bike loan', CAR: 'Car loan' };

/** A refusal that does not depend on staff input (rule still to be confirmed): plain words, never a 500, never ₹0. */
function plainRuleRefusal(e: unknown): never {
  if (e instanceof EmiRuleRequiredError) throw new ValidationError(e.message);
  throw e;
}

/** EmiScheduleError.code (AM-15) → a plain message on the field that can fix it. */
export function scheduleRefusal(e: EmiScheduleError): ValidationError {
  switch (e.code) {
    case 'AMOUNT': return new ValidationError(e.message, { amountPaise: e.message });
    case 'TENURE': return new ValidationError(e.message, { tenureMonths: e.message });
    case 'FIRST_EMI_TOO_SOON':
      return new ValidationError('Under this scheme’s EMI day rules the first EMI would fall less than a month after the loan date. Ask an MD to check the scheme’s EMI day.');
    case 'TOO_SMALL_FOR_ROUNDING': {
      const m = 'This amount is too small for the scheme’s rounding: an EMI would not repay any principal. Choose a larger amount or a shorter tenure.';
      return new ValidationError(m, { amountPaise: m });
    }
  }
}

/** The schedule for these terms, or a plain refusal. */
export function scheduleFor(terms: { principalPaise: bigint; disbursedOn: string; tenureMonths: number; config: EmiSchemeConfig }): EmiSchedule {
  try {
    return buildEmiSchedule(terms);
  } catch (e) {
    if (e instanceof EmiScheduleError) throw scheduleRefusal(e);
    throw e;
  }
}

/** A scheme version's EMI config for `loanType`, or a plain refusal (not an EMI scheme / saved before EMI settings). */
export async function emiSchemeVersion(
  db: DbOrTx, schemeId: string, version: number, loanType: EmiLoanType,
): Promise<{ config: EmiSchemeConfig; concernId: string; name: string; code: string; active: boolean; latest: number }> {
  const [sv] = await db
    .select({ config: schemeVersions.config, concernId: schemes.concernId, loanType: schemes.loanType, name: schemes.name, code: schemes.code, active: schemes.active })
    .from(schemeVersions).innerJoin(schemes, eq(schemes.id, schemeVersions.schemeId))
    .where(and(eq(schemeVersions.schemeId, schemeId), eq(schemeVersions.version, version)));
  if (!sv || sv.loanType !== loanType) throw new ValidationError('Choose a scheme for this kind of loan.', { schemeId: 'Choose a scheme for this kind of loan' });
  let parsed;
  try {
    parsed = parseStoredLoanSchemeConfig(sv.config, loanType);
  } catch (e) {
    if (e instanceof SchemeConfigError) throw new ValidationError(e.message, { schemeId: e.message });
    throw e;
  }
  if (parsed.kind !== 'EMI') throw new ValidationError(EMI_CONFIG_NEEDED_MESSAGE, { schemeId: EMI_CONFIG_NEEDED_MESSAGE });
  // M2 I-12: a version saved with a percentage late charge takes no new loans (its late customers could not pay).
  if (!emiLateChargeUsable(parsed.config)) throw new ValidationError(LATE_CHARGE_PERCENT_NOT_YET_MESSAGE, { schemeId: LATE_CHARGE_PERCENT_NOT_YET_MESSAGE });
  const [{ latest } = { latest: version }] = await db.select({ latest: max(schemeVersions.version) }).from(schemeVersions).where(eq(schemeVersions.schemeId, schemeId))
    .then((r) => r.map((x) => ({ latest: x.latest ?? version })));
  return { config: parsed.config, concernId: sv.concernId, name: sv.name, code: sv.code, active: sv.active, latest };
}

// ---------------------------------------------------------------- submit

const checklistItemInput = z.object({
  itemCode: z.string().regex(/^[A-Z][A-Z0-9_]{0,39}$/, 'Unknown checklist item'),
  status: z.enum(CHECKLIST_STATUSES, 'Mark each document as with us or with the customer'),
  note: z.string().trim().max(200, 'Keep the note under 200 characters').nullish(),
}).strict();

const submitInput = z.object({
  customerId: z.uuid('Choose the customer'),
  loanType: z.enum(EMI_LOAN_TYPES, 'Choose the kind of loan'),
  schemeId: z.uuid('Choose a scheme'),
  schemeVersion: z.number().int().min(1),
  amountPaise: positivePaiseString,
  tenureMonths: z.number({ error: 'Enter the tenure in months' }).int('Enter whole months').min(1, 'Enter the tenure in months').max(360),
  /** BIKE / CAR: the vehicle (details + its insurance document); null for UNSECURED. */
  vehicle: vehicleInputSchema.nullable(),
  checklist: z.array(checklistItemInput).max(60),
}).strict().superRefine((v, ctx) => {
  if ((v.loanType === 'UNSECURED') !== (v.vehicle === null)) {
    ctx.addIssue({ code: 'custom', path: ['vehicle'], message: v.loanType === 'UNSECURED' ? 'A personal loan has no vehicle' : 'Enter the vehicle details' });
  }
});
export type SubmitEmiLoanInput = z.input<typeof submitInput>;

export interface EmiChecklistTemplate {
  requestType: string;
  label: string;
  items: { code: string; label: string; documentType: DocumentType | null; required: boolean }[];
}

/** The documents checklist of a loan type (settings `documents.checklists`); null until an MD sets one up. */
export async function emiLoanChecklist(db: DbOrTx, loanType: EmiLoanType): Promise<EmiChecklistTemplate | null> {
  const all = await getSetting(db, 'documents.checklists');
  const c = all.find((x) => x.requestType === EMI_CHECKLIST_TYPE[loanType]);
  return c ? { requestType: c.requestType, label: c.label, items: c.items.map((i) => ({ code: i.code, label: i.label, documentType: i.documentType, required: i.required })) } : null;
}

/**
 * The checklist as stored (as the gold-loan journey): every template item once, in order; a required item is
 * satisfied when it is WITH_US or the customer has a current document of its type (RC / insurance uploads count).
 */
async function checkChecklist(db: DbOrTx, customerId: string, loanType: EmiLoanType, items: z.infer<typeof checklistItemInput>[]): Promise<EmiLoanRequestData['checklist']> {
  const template = await emiLoanChecklist(db, loanType);
  const byCode = new Map<string, z.infer<typeof checklistItemInput>>();
  for (const i of items) {
    if (byCode.has(i.itemCode)) throw new ValidationError('A checklist item was sent twice. Reload the page and try again.');
    byCode.set(i.itemCode, i);
  }
  if (!template) {
    if (items.length > 0) throw new ValidationError('There is no checklist for this kind of loan any more. Reload the page and try again.');
    return [];
  }
  const known = new Set(template.items.map((i) => i.code));
  if ([...byCode.keys()].some((c) => !known.has(c))) throw new ValidationError('The checklist has changed. Reload the page and try again.');
  const neededTypes = template.items.filter((i) => i.required && i.documentType).map((i) => i.documentType!);
  const onFile = new Set<string>(neededTypes.length === 0 ? [] : (await db.select({ type: documents.type }).from(documents)
    .where(and(eq(documents.customerId, customerId), isNull(documents.supersededAt), inArray(documents.type, neededTypes)))).map((d) => d.type));
  const fieldErrors: Record<string, string> = {};
  const out = template.items.map((t) => {
    const sent = byCode.get(t.code);
    const status = sent?.status ?? 'NOT_MARKED';
    if (t.required && status !== 'WITH_US' && !(t.documentType && onFile.has(t.documentType))) {
      fieldErrors[`checklist.${t.code}`] = `${t.label} is needed: keep it with us before you submit`;
    }
    return { itemCode: t.code, status, note: sent?.note?.trim() || null };
  });
  if (Object.keys(fieldErrors).length > 0) throw new ValidationError('Some required documents are not with us yet.', fieldErrors);
  return out;
}

/**
 * emiLoan.request: raises EMI_LOAN (emiLoanRequestDataSchema; the scheme version must be the scheme's latest, active, an
 * EMI config of this loan type and concern). Checks the customer is in the actor's branches, the MD's flagged-customer
 * policy, the concern is lending, the amount / tenure give a schedule today (plain refusals), the checklist, and for a
 * bike / car the vehicle (registration free on open loans and live requests; the insurance expiry from its document).
 * One transaction: the per-number lock → raiseRequest (chain + F's policy hook) → the vehicle row naming the request →
 * audit.
 */
export async function submitEmiLoan(db: DbOrTx, actor: Actor, input: unknown): Promise<{ requestId: string; ref: string }> {
  assertCan(actor, 'emiLoan.request');
  const v = parseInput(submitInput, input);
  const scope = branchScope(actor, 'emiLoan.request');
  return db.transaction(async (tx) => {
    const [c] = await tx.select({ id: customers.id, branchId: customers.branchId }).from(customers)
      .where(and(eq(customers.id, v.customerId), scope ? eq(customers.branchId, scope) : undefined));
    if (!c) throw new NotFoundError('This customer was not found.');
    assertCan(actor, 'emiLoan.request', { branchId: c.branchId });
    await assertFlaggedLoanPolicy(tx, c.id);
    const s = await emiSchemeVersion(tx, v.schemeId, v.schemeVersion, v.loanType);
    if (!s.active) throw new ValidationError('This scheme is switched off. Choose another scheme.', { schemeId: 'This scheme is switched off' });
    if (s.latest !== v.schemeVersion) throw new ValidationError('The scheme was changed since this page opened. Reload the page and choose it again.', { schemeId: 'Reload: the scheme changed' });
    const [concern] = await tx.select({ active: concerns.active }).from(concerns).where(eq(concerns.id, s.concernId));
    if (!concern?.active) throw new ValidationError('This scheme’s concern has been switched off. Choose another scheme.', { schemeId: 'The concern is switched off' });
    // The schedule as if paid out today: refuses an amount / tenure the scheme does not lend (plain, on the field).
    scheduleFor({ principalPaise: BigInt(v.amountPaise), disbursedOn: todayIST(), tenureMonths: v.tenureMonths, config: s.config });
    const checklist = await checkChecklist(tx, c.id, v.loanType, v.checklist);
    let vehicle: { id: string; insuranceExpiry: string | null } | null = null;
    if (v.vehicle) {
      const insuranceExpiry = await insuranceExpiryOf(tx, c.id, v.vehicle);
      await reserveRegNo(tx, v.vehicle.details.regNo, null);
      vehicle = { id: newVehicleId(), insuranceExpiry };
    }
    const data: EmiLoanRequestData = emiLoanRequestDataSchema.parse({
      concernId: s.concernId, loanType: v.loanType, schemeId: v.schemeId, schemeVersion: v.schemeVersion, amountPaise: v.amountPaise,
      tenureMonths: v.tenureMonths, method: s.config.method, vehicleId: vehicle?.id ?? null, checklist,
    });
    const r = await raiseRequest(tx, actor, { type: 'EMI_LOAN', customerId: c.id, amountPaise: v.amountPaise, appraisalId: null, loanId: null, data });
    if (vehicle && v.vehicle) {
      await recordVehicleInTx(tx, actor, { vehicleId: vehicle.id, requestId: r.requestId, customerId: c.id, branchId: c.branchId, details: v.vehicle.details, insuranceExpiry: vehicle.insuranceExpiry });
      await recordAudit(tx, {
        actorStaffId: actor.staffId, action: 'vehicle.recorded', entityType: 'vehicle', entityId: vehicle.id,
        after: { requestId: r.requestId, ref: r.ref, regNo: v.vehicle.details.regNo, make: v.vehicle.details.make, model: v.vehicle.details.model }, ip: actor.ip,
      });
    }
    return { requestId: r.requestId, ref: r.ref };
  });
}

// ---------------------------------------------------------------- payout + booking

function requestData(r: RequestRecord): EmiLoanRequestData {
  const d = emiLoanRequestDataSchema.safeParse(r.data);
  if (!d.success || r.amountPaise === null || BigInt(d.data.amountPaise) !== r.amountPaise) throw new ValidationError('This request’s details could not be read.');
  return d.data;
}

/** No money leaves for a loan that could not be booked (decision Q4: a FINAL agreement in the customer's language, else English). */
async function finalAgreementFor(tx: Tx, customerId: string) {
  const [cust] = await tx.select({ language: customers.preferredLanguage }).from(customers).where(eq(customers.id, customerId));
  const template = await agreementForBooking(tx, cust?.language ?? 'en');
  if (!template) throw new ValidationError(NO_FINAL_AGREEMENT_MESSAGE);
  return template;
}

/**
 * preparePayout for an EMI_LOAN: the principal, less the broken-period interest when the scheme deducts it from the
 * payout (schedule as if paid out today; bookEmiLoan refuses a payout that no longer matches on the day it is checked).
 */
export async function emiLoanPayoutTerms(tx: Tx, _actor: Actor, request: RequestRecord): Promise<PayoutTerms> {
  const d = requestData(request);
  await finalAgreementFor(tx, requestCustomerId(request));
  const s = await emiSchemeVersion(tx, d.schemeId, d.schemeVersion, d.loanType);
  if (s.concernId !== d.concernId) throw new ValidationError('The request’s scheme is not of its concern.');
  const sched = scheduleFor({ principalPaise: BigInt(d.amountPaise), disbursedOn: todayIST(), tenureMonths: d.tenureMonths, config: s.config });
  return { amountPaise: sched.netDisbursalPaise, loanId: null, concernId: d.concernId };
}

const CANNOT_BOOK_WAY_OUT = 'Cancel this payout and prepare it again; or an OH or MD who did not raise the request can close it on the Approvals screen.';

/** The stored terms of a schedule version (emi_schedules.terms): everything buildEmiSchedule needs, paise as strings. */
export const emiStoredTermsSchema = z.object({
  principalPaise: positivePaiseString,
  disbursedOn: z.string().refine(isIsoDate),
  tenureMonths: z.number().int().min(1).max(360),
  config: z.unknown(),
}).strict();

/**
 * checkPayout of an EMI_LOAN disbursal (inside its transaction, after every payout check): the loan (sub-head,
 * pinned EMI scheme version, FINAL agreement, loan date = business date), schedule version 1 + its instalments, the
 * posting (DR principal / CR source, broken-period interest deducted → CR interest income), the DISBURSAL event, the
 * request and the vehicle linked, the checklist copied, customer event, audit last. Lock order (AM-6): request → payout
 * → vehicle → counters (sub-head) → audit. The agreement PDF is not generated here: 3a's loan-documents generator needs
 * an appraisal (gap reported for H).
 */
export async function bookEmiLoan(tx: Tx, actor: Actor, input: PayoutCompletionInput): Promise<PayoutCompletion> {
  if (!isIsoDate(input.businessDate)) throw new ValidationError('Booking needs a business date (YYYY-MM-DD).');
  const [r] = await tx.select().from(requests).where(eq(requests.id, input.request.id)).for('update');
  if (!r) throw new NotFoundError('This request was not found.');
  assertCan(actor, 'loans.book', { branchId: r.branchId });
  if (r.type !== 'EMI_LOAN') throw new ValidationError('Only an EMI loan request books an EMI loan.');
  if (r.status !== 'PENDING') throw new ConflictError('This request is no longer open.');
  if (r.loanId) throw new ConflictError('A loan has already been booked for this request.');
  const d = requestData(r);
  await assertFlaggedLoanPolicy(tx, requestCustomerId(r));
  const [p] = await tx.select().from(payouts).where(eq(payouts.id, input.payout.id)).for('update');
  if (!p || p.requestId !== r.id) throw new NotFoundError('This payout was not found for the request.');
  if (p.status !== 'PREPARED') throw new ConflictError('This payout was already checked or cancelled.');
  if (p.purpose !== 'LOAN_DISBURSAL' || p.customerId !== requestCustomerId(r)) throw new ValidationError('This payout is not the disbursal of this loan.');

  const s = await emiSchemeVersion(tx, d.schemeId, d.schemeVersion, d.loanType);
  if (s.concernId !== d.concernId) throw new ValidationError('The request’s scheme is not of its concern.');
  const [concern] = await tx.select({ id: concerns.id, code: concerns.code, active: concerns.active }).from(concerns).where(eq(concerns.id, d.concernId));
  if (!concern) throw new ValidationError('The concern of this request was not found.');
  if (!concern.active) throw new ValidationError(`This loan’s concern has been switched off, so it cannot be booked. ${CANNOT_BOOK_WAY_OUT}`);
  const template = await finalAgreementFor(tx, requestCustomerId(r));
  const principal = BigInt(d.amountPaise);
  const terms = { principalPaise: principal, disbursedOn: input.businessDate, tenureMonths: d.tenureMonths, config: s.config };
  const sched = scheduleFor(terms);
  if (p.amountPaise !== sched.netDisbursalPaise) {
    throw new ValidationError(
      `The payout is ${formatINR(p.amountPaise)}, but a loan booked today pays out ${formatINR(sched.netDisbursalPaise)} (interest before the first EMI changes with the day). ${CANNOT_BOOK_WAY_OUT}`,
    );
  }
  let vehicleId: string | null = null;
  if (d.vehicleId) {
    const [veh] = await tx.select({ id: vehicles.id, requestId: vehicles.requestId, loanId: vehicles.loanId }).from(vehicles).where(eq(vehicles.id, d.vehicleId)).for('update');
    if (!veh || veh.requestId !== r.id || veh.loanId) throw new ValidationError('This loan’s vehicle record was not found.');
    vehicleId = veh.id;
  }

  const subHead = await nextLoanSubHead(tx, concern.code, d.loanType);
  const [loan] = await tx.insert(loans).values({
    customerId: requestCustomerId(r), concernId: concern.id, type: d.loanType, subHead, status: 'OPEN', principalPaise: principal,
    roiBpsPerMonth: s.config.rateBasis === 'REDUCING_PER_MONTH' ? s.config.rateBps : null, loanDate: input.businessDate, source: 'NATIVE',
    schemeId: d.schemeId, schemeVersion: d.schemeVersion, agreementTemplateId: template.id, createdBy: actor.staffId,
  }).returning({ id: loans.id });
  const loanId = loan!.id;
  await tx.insert(emiSchedules).values({
    loanId, version: 1, principalPaise: principal, tenureMonths: d.tenureMonths, reason: 'Booked',
    terms: emiStoredTermsSchema.parse({ principalPaise: d.amountPaise, disbursedOn: input.businessDate, tenureMonths: d.tenureMonths, config: s.config }),
    createdBy: actor.staffId,
  });
  await tx.insert(emiInstalments).values(sched.instalments.map((i) => ({
    loanId, scheduleVersion: 1, no: i.no, dueDate: i.dueDate, principalPaise: i.principalPaise, interestPaise: i.interestPaise, emiPaise: i.emiPaise,
  })));

  const [src] = await tx.select({ code: ledgerAccounts.code }).from(ledgerAccounts).where(eq(ledgerAccounts.id, p.sourceAccountId));
  if (!src) throw new ValidationError('The payout’s source account was not found.');
  await ensureServicingAccounts(tx, { concernId: concern.id, concernCode: concern.code, loanType: d.loanType });
  const posted = await post(tx, actor, postEmiDisbursal({
    loanId, subHead, concernId: concern.id, concernCode: concern.code, loanType: d.loanType, branchId: r.branchId, businessDate: input.businessDate,
    payoutId: p.id, principalPaise: principal, deductedInterestPaise: principal - sched.netDisbursalPaise, sourceAccountCode: src.code,
  }));
  const [ev] = await tx.insert(loanEvents).values({
    loanId, seq: 1, kind: 'DISBURSAL', eventDate: input.businessDate, principalPaise: principal, createdBy: actor.staffId,
    payload: disbursalPayloadSchema.parse({ requestId: r.id, payoutId: p.id, mode: p.mode, ledgerTransactionId: posted.transactionId }),
  }).returning({ id: loanEvents.id });

  await tx.update(requests).set({ loanId }).where(eq(requests.id, r.id));
  if (vehicleId) await tx.update(vehicles).set({ loanId }).where(eq(vehicles.id, vehicleId));
  const now = new Date();
  if (d.checklist.length) {
    await tx.insert(customerChecklistItems).values(d.checklist.map((c) => ({
      customerId: requestCustomerId(r), requestType: EMI_CHECKLIST_TYPE[d.loanType], itemCode: c.itemCode, loanId, status: c.status, note: c.note ?? null,
      markedBy: c.status === 'NOT_MARKED' ? null : r.raisedBy, markedAt: c.status === 'NOT_MARKED' ? null : now,
    })));
  }
  await tx.insert(customerEvents).values({
    customerId: requestCustomerId(r), kind: 'LOAN_BOOKED', actorStaffId: actor.staffId, entityType: 'loan', entityId: loanId,
    summary: toAuditJson({ subHead, loanType: d.loanType, principalPaise: principal, emiPaise: sched.emiPaise, tenureMonths: d.tenureMonths, mode: p.mode }) as Record<string, unknown>,
  });
  await recordAudit(tx, {
    actorStaffId: actor.staffId, action: 'loan.booked', entityType: 'loan', entityId: loanId,
    after: {
      subHead, loanType: d.loanType, requestId: r.id, ref: r.ref, payoutId: p.id, principalPaise: principal, netDisbursalPaise: sched.netDisbursalPaise,
      schemeId: d.schemeId, schemeVersion: d.schemeVersion, agreementTemplateId: template.id, tenureMonths: d.tenureMonths, emiPaise: sched.emiPaise,
      scheduleVersion: 1, vehicleId, ledgerTransactionId: posted.transactionId, businessDate: input.businessDate,
    },
    ip: actor.ip,
  });
  return { kind: 'EMI_LOAN_BOOKED', loanId, subHead, ledgerTransactionId: posted.transactionId, disbursalEventId: ev!.id, scheduleVersion: 1 };
}

// ---------------------------------------------------------------- reading an EMI loan (the one derivation)

export interface EmiLoanState {
  loanId: string;
  subHead: string;
  loanType: EmiLoanType;
  status: 'OPEN' | 'CLOSED' | string;
  customerId: string;
  branchId: string;
  concernId: string;
  loanDate: string;
  principalPaise: bigint;
  schemeId: string;
  schemeVersion: number;
  config: EmiSchemeConfig;
  scheduleVersion: number;
  schedule: EmiInstalment[];
  payments: EmiPaymentLike[];
  fees: EmiFeeChargeLike[];
  /** M2 I-9: the CLOSURE date (null while open) — nothing falls due on a closed loan after it. */
  closedOn: string | null;
}

/** Loads an EMI loan's schedule (latest version) and its live PAYMENT / FEE_CHARGE events. Not scope-checked: callers are. */
export async function loadEmiLoan(db: DbOrTx, loanId: string, opts: { upToSeq?: number } = {}): Promise<EmiLoanState> {
  const [l] = await db.select({
    id: loans.id, subHead: loans.subHead, type: loans.type, status: loans.status, customerId: loans.customerId, branchId: customers.branchId,
    concernId: loans.concernId, loanDate: loans.loanDate, principalPaise: loans.principalPaise, schemeId: loans.schemeId, schemeVersion: loans.schemeVersion,
  }).from(loans).innerJoin(customers, eq(customers.id, loans.customerId)).where(eq(loans.id, loanId));
  if (!l) throw new NotFoundError('This loan was not found.');
  if (l.type === 'GOLD') throw new ValidationError('This is a gold loan; it has no EMI schedule.');
  if (!l.schemeId || l.schemeVersion === null || !l.loanDate) throw new ValidationError('This loan has no EMI schedule (it was imported from the sheet).');
  const [sv] = await db.select({ config: schemeVersions.config }).from(schemeVersions)
    .where(and(eq(schemeVersions.schemeId, l.schemeId), eq(schemeVersions.version, l.schemeVersion)));
  const parsed = parseStoredLoanSchemeConfig(sv?.config, l.type);
  if (parsed.kind !== 'EMI') throw new ValidationError(EMI_CONFIG_NEEDED_MESSAGE);
  const [ver] = await db.select({ version: emiSchedules.version }).from(emiSchedules).where(eq(emiSchedules.loanId, loanId)).orderBy(desc(emiSchedules.version)).limit(1);
  if (!ver) throw new ValidationError('This loan has no EMI schedule.');
  // One query at a time (a transaction is one connection: m-A4).
  const rows = await db.select().from(emiInstalments).where(and(eq(emiInstalments.loanId, loanId), eq(emiInstalments.scheduleVersion, ver.version))).orderBy(asc(emiInstalments.no));
  const events = await db.select({ id: loanEvents.id, kind: loanEvents.kind, eventDate: loanEvents.eventDate, payload: loanEvents.payload }).from(loanEvents)
    .where(and(
      eq(loanEvents.loanId, loanId), inArray(loanEvents.kind, ['PAYMENT', 'ADJUSTMENT_IN', 'FEE_CHARGE', 'REVERSAL', 'CLOSURE']),
      opts.upToSeq === undefined ? undefined : lte(loanEvents.seq, opts.upToSeq), // H: the loan as of one event (a receipt's "balance after")
    )).orderBy(asc(loanEvents.seq));
  // One derivation with @mmgc/customers' balances (M2 I-2): the domain rebuilds the schedule and the live payments / charges.
  const { schedule, payments, fees, closedOn } = emiLoanInputs(rows, events);
  return {
    loanId: l.id, subHead: l.subHead, loanType: l.type, status: l.status, customerId: l.customerId, branchId: l.branchId, concernId: l.concernId,
    loanDate: l.loanDate, principalPaise: l.principalPaise, schemeId: l.schemeId, schemeVersion: l.schemeVersion, config: parsed.config,
    scheduleVersion: ver.version, schedule, payments, fees, closedOn,
  };
}

/** The loan's EMI dues as of `asOf` (EmiRuleRequiredError → a plain refusal). */
export function duesOf(s: EmiLoanState, asOf: string): EmiDues {
  try {
    return emiLoanDuesOf(s, s.config, asOf); // M2 I-9: never after the loan's closure
  } catch (e) {
    return plainRuleRefusal(e);
  }
}

/** The dues provider of a non-gold loan (A's counter screen through loanDues). `due` and the allocation order are the scheme's. */
export async function emiLoanDues(db: DbOrTx, loanId: string, asOf: string): Promise<LoanDues> {
  if (!isIsoDate(asOf)) throw new ValidationError('Choose a date.');
  const s = await loadEmiLoan(db, loanId);
  const d = duesOf(s, asOf);
  const due = { FEES: d.feesPaise, INTEREST: d.interestDuePaise, PRINCIPAL: d.principalDuePaise };
  const outstanding = { FEES: d.feesPaise, INTEREST: d.interestDuePaise, PRINCIPAL: d.principalOutstandingPaise };
  const order = s.config.allocationOrder;
  return {
    loanId, loanType: s.loanType, asOf,
    due: order.map((bucket) => ({ bucket, paise: due[bucket] })), totalDuePaise: d.totalDuePaise,
    outstanding: order.map((bucket) => ({ bucket, paise: outstanding[bucket] })),
    totalOutstandingPaise: d.feesPaise + d.interestDuePaise + d.principalOutstandingPaise,
    allocationOrder: [...order], explain: d.explain,
  };
}

/**
 * H (3b integration): an EMI loan's dues for SETTLING it today (foreclosure, AM-17 (1)) — the foreclosure quote's
 * figures as LoanDues (charges incl. the foreclosure charge, interest to the quote's rule, all the principal), so A's
 * postPaymentInTx with `settlement` plans and recognises exactly the quote. Refuses when the quote refuses.
 */
export async function emiSettlementDues(db: DbOrTx, loanId: string, asOf: string): Promise<LoanDues> {
  const s = await loadEmiLoan(db, loanId);
  let q: EmiForeclosureQuote;
  try {
    q = foreclosureQuote(s.schedule, s.payments, s.fees, asOf, s.config);
  } catch (e) {
    return plainRuleRefusal(e);
  }
  if (!q.allowed) throw new ValidationError(q.refusal ?? 'This loan cannot be closed early yet.');
  const amounts = { FEES: q.feesPaise + q.chargePaise, INTEREST: q.interestPaise, PRINCIPAL: q.principalPaise };
  const order = s.config.allocationOrder;
  const lines = order.map((bucket) => ({ bucket, paise: amounts[bucket] }));
  return {
    loanId, loanType: s.loanType, asOf, due: lines, totalDuePaise: q.totalPaise, outstanding: lines.map((x) => ({ ...x })),
    totalOutstandingPaise: q.totalPaise, allocationOrder: [...order], explain: q.explain,
  };
}

/** The loan in the actor's branch scope (loans.view), else NotFound. */
async function scopedEmiLoan(db: DbOrTx, actor: Actor, loanId: string, permission: 'loans.view' | 'payments.post' = 'loans.view'): Promise<EmiLoanState> {
  assertCan(actor, permission);
  if (!z.uuid().safeParse(loanId).success) throw new NotFoundError('This loan was not found.');
  const s = await loadEmiLoan(db, loanId);
  const scope = branchScope(actor, permission);
  if (scope && s.branchId !== scope) throw new NotFoundError('This loan was not found.');
  return s;
}

/** loans.view: the loan's current schedule with what is paid (as of today); null for a gold loan. */
export async function emiSchedule(db: DbOrTx, actor: Actor, loanId: string): Promise<EmiScheduleView | null> {
  assertCan(actor, 'loans.view');
  const [l] = await db.select({ type: loans.type }).from(loans).where(eq(loans.id, loanId));
  if (!l || l.type === 'GOLD') return null;
  const s = await scopedEmiLoan(db, actor, loanId);
  const paidNos = paidInstalmentNos(s, emiDuesDate(s.closedOn, todayIST()));
  return {
    loanId, scheduleVersion: s.scheduleVersion, method: s.config.method, closedOn: s.closedOn,
    instalments: s.schedule.map((i) => ({ no: i.no, dueDate: i.dueDate, principalPaise: i.principalPaise, interestPaise: i.interestPaise, emiPaise: i.emiPaise, paid: paidNos.has(i.no) })),
  };
}

/** The instalments paid in full as of `asOf` (oldest first: interest and principal paid cover them in order). */
function paidInstalmentNos(s: EmiLoanState, asOf: string): Set<number> {
  const upTo = s.payments.filter((p) => p.date <= asOf);
  let i = upTo.reduce((t, p) => t + p.interestPaise, 0n);
  let pr = upTo.reduce((t, p) => t + p.principalPaise, 0n);
  const out = new Set<number>();
  for (const r of s.schedule) {
    if (i < r.interestPaise || pr < r.principalPaise) break;
    i -= r.interestPaise;
    pr -= r.principalPaise;
    out.add(r.no);
  }
  return out;
}

const quoteInput = z.object({
  loanId: z.uuid('Choose a loan'),
  asOf: z.string().refine(isIsoDate, 'Choose a date').optional(),
}).strict();

/** loans.view: the foreclosure amount for `{ loanId, asOf? }` (read-only; default today; not before the loan date). */
export async function quoteForeclosure(db: DbOrTx, actor: Actor, input: unknown): Promise<EmiForeclosureQuote> {
  assertCan(actor, 'loans.view');
  const v = parseInput(quoteInput, input);
  const s = await scopedEmiLoan(db, actor, v.loanId);
  if (s.status === 'CLOSED') throw new ValidationError('This loan is closed.');
  const asOf = v.asOf ?? todayIST();
  if (asOf < s.loanDate) throw new ValidationError('Choose a date on or after the loan date.', { asOf: 'On or after the loan date' });
  try {
    return foreclosureQuote(s.schedule, s.payments, s.fees, asOf, s.config);
  } catch (e) {
    return plainRuleRefusal(e);
  }
}

// ---------------------------------------------------------------- overdue list + worker

/** Which instalments are overdue does not depend on the late-charge rule (so a rule still TBC never hides an overdue EMI). */
const withoutLateCharge = (s: EmiLoanState): EmiSchemeConfig => ({ ...s.config, lateCharge: { kind: 'NONE' } });

/** m-E6: a loan the overdue list / job cannot read is skipped and logged (the error's name only — no personal data). */
function skippedLoan(where: string, e: unknown): void {
  console.error(`[${where}] loan skipped`, { name: e instanceof Error ? e.name : typeof e });
}

async function openEmiLoanIds(db: DbOrTx, scope: string | null): Promise<string[]> {
  const rows = await db.selectDistinct({ id: loans.id }).from(loans)
    .innerJoin(emiSchedules, eq(emiSchedules.loanId, loans.id))
    .innerJoin(customers, eq(customers.id, loans.customerId))
    .where(and(ne(loans.type, 'GOLD'), ne(loans.status, 'CLOSED'), scope ? eq(customers.branchId, scope) : undefined));
  return rows.map((r) => r.id);
}

/** Every open EMI loan with an instalment past its due date (oldest first), as of `asOf`. Not scope-checked. */
async function overdueRows(db: DbOrTx, scope: string | null, asOf: string): Promise<(EmiOverdueRow & { overdue: EmiDues['overdue']; branchId: string })[]> {
  const out: (EmiOverdueRow & { overdue: EmiDues['overdue']; branchId: string })[] = [];
  for (const id of await openEmiLoanIds(db, scope)) {
    let s: EmiLoanState;
    let d: EmiDues;
    try {
      s = await loadEmiLoan(db, id);
      d = emiDues(s.schedule, s.payments, s.fees, asOf, withoutLateCharge(s));
    } catch (e) {
      skippedLoan('emi-overdue list', e); // m-E6: one unreadable loan never fails the list
      continue;
    }
    const late = d.overdue.filter((o) => o.daysPastDue > 0);
    if (late.length === 0) continue;
    const [c] = await db.select({ cid: customers.cid, name: customers.fullName }).from(customers).where(eq(customers.id, s.customerId));
    out.push({
      loanId: s.loanId, subHead: s.subHead, loanType: s.loanType, customerCid: c!.cid, customerName: c!.name, overdueInstalments: late.length,
      overduePaise: late.reduce((t, o) => t + o.interestPaise + o.principalPaise, 0n), oldestDueDate: late[0]!.dueDate, overdue: late, branchId: s.branchId,
    });
  }
  return out.sort((a, b) => (a.oldestDueDate < b.oldestDueDate ? -1 : a.oldestDueDate > b.oldestDueDate ? 1 : a.subHead.localeCompare(b.subHead)));
}

/** loans.view: EMI loans with overdue instalments, oldest first (Stage 6 queues read the same function later). */
export async function listEmiOverdue(db: DbOrTx, actor: Actor, query: { page?: number; pageSize?: number }): Promise<EmiOverdueRow[]> {
  assertCan(actor, 'loans.view');
  const q = parseInput(z.object({ page: z.number().int().min(1).optional(), pageSize: z.number().int().min(1).max(200).optional() }).strict(), query);
  const size = q.pageSize ?? 50;
  const rows = await overdueRows(db, branchScope(actor, 'loans.view'), todayIST());
  return rows.slice(((q.page ?? 1) - 1) * size, (q.page ?? 1) * size).map(({ overdue: _o, branchId: _b, ...r }) => r);
}

export const emiOverdueItemKey = (loanId: string, no: number) => `emi.overdue:${loanId}:${no}`;

/**
 * Worker job emi-overdue (daily): an emi.overdue item per overdue instalment (dedupe key per loan + instalment, so a
 * rerun raises nothing new), to the Operations staff of the loan's branch; items of instalments since paid are closed.
 */
export async function runEmiOverdue(db: DbOrTx, now: Date = new Date()): Promise<{ raised: number }> {
  const asOf = todayIST(now);
  let raised = 0;
  for (const id of await openEmiLoanIds(db, null)) {
    let s: EmiLoanState;
    let d: EmiDues;
    try {
      s = await loadEmiLoan(db, id);
      d = emiDues(s.schedule, s.payments, s.fees, asOf, withoutLateCharge(s));
    } catch (e) {
      skippedLoan('emi-overdue job', e); // m-E6: one unreadable loan never fails the job
      continue;
    }
    const late = new Map(d.overdue.filter((o) => o.daysPastDue > 0).map((o) => [o.no, o]));
    for (const r of s.schedule) {
      if (r.dueDate >= asOf) break;
      const o = late.get(r.no);
      if (!o) {
        await completeActionItemsByDedupeKey(db, emiOverdueItemKey(id, r.no));
        continue;
      }
      const item = await createActionItem(db, {
        kind: 'emi.overdue', assigneeRole: 'OPERATIONS', branchId: s.branchId, entityType: 'loan', entityId: id, href: `/loans/${id}`,
        params: { no: r.no, subHead: s.subHead, amount: formatINR(o.interestPaise + o.principalPaise), date: r.dueDate },
        dedupeKey: emiOverdueItemKey(id, r.no), dueAt: new Date(`${r.dueDate}T00:00:00+05:30`),
      });
      if (item) raised++;
    }
  }
  return { raised };
}

// ---------------------------------------------------------------- foreclosure

const forecloseInput = z.object({
  loanId: z.uuid('Choose a loan'),
  /** The total the person confirmed (refused when the quote moved since). */
  expectedTotalPaise: positivePaiseString,
  mode: z.enum(['CASH', 'UPI', 'BANK'], 'Choose how the customer pays'),
  reference: z.string().trim().max(60).nullable(),
  proofDocumentId: z.uuid().nullable(),
  /** H: UPI / bank — the MMGC bank account the money came into (needed when MMGC has more than one). */
  receivingAccountId: z.uuid('Choose MMGC’s bank account').nullable().optional(),
}).strict();

/**
 * payments.post: closes an EMI loan early on today's quote, in ONE transaction — the foreclosure charge as a FEE_CHARGE
 * event (+ its posting), the payment of the quote through A's postPaymentInTx (split = the quote: charges incl. the
 * foreclosure charge, interest, all the principal — planned on the quote, as the gold closing payment is on
 * settlementQuote, AM-17), then C's closeLoanInTx (reason CLOSURE). Lock order: the loan first.
 */
export async function forecloseEmiLoan(db: DbOrTx, actor: Actor, input: unknown): Promise<{ payment: PostedPayment; closureEventId: string; feeChargeEventId: string | null }> {
  assertCan(actor, 'payments.post');
  const v = parseInput(forecloseInput, input);
  return db.transaction(async (tx) => {
    const [locked] = await tx.select({ id: loans.id, status: loans.status }).from(loans).where(eq(loans.id, v.loanId)).for('update');
    if (!locked) throw new NotFoundError('This loan was not found.');
    const s = await scopedEmiLoan(tx, actor, v.loanId, 'payments.post');
    if (locked.status === 'CLOSED') throw new ValidationError('This loan is already closed.');
    const asOf = todayIST();
    let q: EmiForeclosureQuote;
    try {
      q = foreclosureQuote(s.schedule, s.payments, s.fees, asOf, s.config);
    } catch (e) {
      return plainRuleRefusal(e);
    }
    if (!q.allowed) throw new ValidationError(q.refusal ?? 'This loan cannot be closed early yet.');
    if (q.totalPaise !== BigInt(v.expectedTotalPaise)) throw new ConflictError('The amount to close this loan changed since the quote was shown. Look at the new quote and try again.');
    let feeChargeEventId: string | null = null;
    if (q.chargePaise > 0n) {
      const [{ seq } = { seq: 0 }] = await tx.select({ seq: max(loanEvents.seq) }).from(loanEvents).where(eq(loanEvents.loanId, s.loanId)).then((r) => r.map((x) => ({ seq: x.seq ?? 0 })));
      const [ev] = await tx.insert(loanEvents).values({
        loanId: s.loanId, seq: seq + 1, kind: 'FEE_CHARGE', eventDate: asOf, createdBy: actor.staffId,
        payload: feeChargePayloadSchema.parse({ feeKind: 'FORECLOSURE', amountPaise: q.chargePaise.toString(), instalmentNo: null }),
      }).returning({ id: loanEvents.id });
      feeChargeEventId = ev!.id;
      const [concern] = await tx.select({ code: concerns.code }).from(concerns).where(eq(concerns.id, s.concernId));
      await ensureServicingAccounts(tx, { concernId: s.concernId, concernCode: concern!.code, loanType: s.loanType });
      await post(tx, actor, postFeeCharge({
        loanId: s.loanId, subHead: s.subHead, concernId: s.concernId, concernCode: concern!.code, loanType: s.loanType, branchId: s.branchId, businessDate: asOf,
        loanEventId: feeChargeEventId, fee: 'FORECLOSURE', amountPaise: q.chargePaise,
      }));
    }
    const payment = await postPaymentInTx(tx, actor, {
      loanId: s.loanId, amountPaise: q.totalPaise.toString(), mode: v.mode, reference: v.reference, proofDocumentId: v.proofDocumentId, excessChoice: null,
      settlement: true, receivingAccountId: v.receivingAccountId ?? null,
      expectedSplit: {
        interestPaise: q.interestPaise.toString(), penalPaise: '0', principalPaise: q.principalPaise.toString(),
        feesPaise: (q.feesPaise + q.chargePaise).toString(), excessPaise: '0',
      },
    });
    const closed = await closeLoanInTx(tx, actor, {
      loanId: s.loanId, asOf, reason: 'CLOSURE', closingRules: 'APPLY', adjustmentEventIds: [], paymentIds: [payment.paymentId], requestId: null,
    });
    await completeOverdueItems(tx, actor, s);
    return { payment, closureEventId: closed.closureEventId, feeChargeEventId };
  });
}

/** M2 I-10: a closed EMI loan's overdue items are done (the overdue job skips closed loans; the kind is not manual). */
async function completeOverdueItems(tx: DbOrTx, actor: Actor, s: Pick<EmiLoanState, 'loanId' | 'schedule'>): Promise<void> {
  for (const r of s.schedule) await completeActionItemsByDedupeKey(tx, emiOverdueItemKey(s.loanId, r.no), actor.staffId);
}

/**
 * M2 C-5: called by A's postPaymentInTx after an ordinary (not settlement) payment of an EMI loan, in its transaction:
 * once every instalment has fallen due (no next EMI) and nothing is owed (principal, interest, charges), the loan is
 * closed here (C's closeLoanInTx, CLOSURE, as of the payment's date) — paying the scheduled last EMI is not a
 * foreclosure, so no foreclosure charge. Returns the CLOSURE event id, or null when the loan stays open.
 */
export async function closeEmiLoanIfRepaid(
  tx: Tx, actor: Actor, loanId: string, settledBy: { paymentIds?: string[]; adjustmentEventIds?: string[] }, businessDate: string,
): Promise<string | null> {
  const s = await loadEmiLoan(tx, loanId);
  if (s.status !== 'OPEN') return null;
  const d = duesOf(s, businessDate);
  if (d.next !== null || d.principalOutstandingPaise !== 0n || d.totalDuePaise !== 0n) return null;
  const closed = await closeLoanInTx(tx, actor, {
    loanId, asOf: businessDate, reason: 'CLOSURE', closingRules: 'APPLY', adjustmentEventIds: settledBy.adjustmentEventIds ?? [],
    paymentIds: settledBy.paymentIds ?? [], requestId: null,
  });
  await completeOverdueItems(tx, actor, s);
  return closed.closureEventId;
}

// ---------------------------------------------------------------- foreclosure quote PDF (document_jobs outbox)

export const FORECLOSURE_QUOTE_SOURCE = 'loan_foreclosure_quote';

/** One quote document per loan, day and figures: a stable id from them (a reprint the same day is the same job). */
export function foreclosureQuoteSourceId(loanId: string, asOf: string, totalPaise: bigint): string {
  const h = createHash('sha256').update(`${loanId}:${asOf}:${totalPaise}`).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-${((parseInt(h.slice(16, 17), 16) & 0x3) | 0x8).toString(16)}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/**
 * loans.view: asks for today's foreclosure quote as a PDF — an outbox row (document_jobs, kind FORECLOSURE_QUOTE),
 * generated by the documents-generate worker (track A's runDocumentJobs reads it with foreclosureQuoteDocumentData).
 * Idempotent for the same loan, day and figures.
 */
export async function requestForeclosureQuotePdf(db: DbOrTx, actor: Actor, input: unknown): Promise<{ documentJobId: string }> {
  const v = parseInput(z.object({ loanId: z.uuid('Choose a loan') }).strict(), input);
  const q = await quoteForeclosure(db, actor, { loanId: v.loanId });
  const s = await loadEmiLoan(db, v.loanId);
  return db.transaction(async (tx) => {
    const sourceId = foreclosureQuoteSourceId(v.loanId, q.asOf, q.totalPaise);
    await tx.insert(documentJobs).values({ kind: 'FORECLOSURE_QUOTE', sourceType: FORECLOSURE_QUOTE_SOURCE, sourceId, loanId: v.loanId, customerId: s.customerId })
      .onConflictDoNothing();
    const [job] = await tx.select({ id: documentJobs.id }).from(documentJobs)
      .where(and(eq(documentJobs.kind, 'FORECLOSURE_QUOTE'), eq(documentJobs.sourceType, FORECLOSURE_QUOTE_SOURCE), eq(documentJobs.sourceId, sourceId)));
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'loan.foreclosure_quote_requested', entityType: 'loan', entityId: v.loanId,
      after: { asOf: q.asOf, totalPaise: q.totalPaise, documentJobId: job!.id }, ip: actor.ip,
    });
    return { documentJobId: job!.id };
  });
}

/**
 * The renderer's data for a FORECLOSURE_QUOTE job (A's runDocumentJobs → @mmgc/pdf renderForeclosureQuote): the quote as
 * of the day the job was written (IST).
 */
export async function foreclosureQuoteDocumentData(db: DbOrTx, job: { sourceType: string; sourceId: string; loanId: string | null; createdAt: Date }) {
  if (job.sourceType !== FORECLOSURE_QUOTE_SOURCE || !job.loanId) throw new ValidationError('This is not a foreclosure quote job.');
  // m-E1: the quote as it was when it was asked for — the loan's events up to the job (a payment or the closure after it
  // never changes the printed figures), and refused when those figures are not the ones the job was written for.
  const [upTo] = await db.select({ seq: max(loanEvents.seq) }).from(loanEvents)
    .where(and(eq(loanEvents.loanId, job.loanId), lte(loanEvents.createdAt, job.createdAt)));
  const s = await loadEmiLoan(db, job.loanId, { upToSeq: upTo?.seq ?? 0 });
  if (s.closedOn !== null) throw new ValidationError('This loan was already closed when the quote was asked for.');
  const asOf = todayIST(job.createdAt);
  let q: EmiForeclosureQuote;
  try {
    q = foreclosureQuote(s.schedule, s.payments, s.fees, asOf, s.config);
  } catch (e) {
    return plainRuleRefusal(e);
  }
  if (foreclosureQuoteSourceId(job.loanId, asOf, q.totalPaise) !== job.sourceId) {
    throw new ValidationError('The foreclosure quote no longer matches the figures it was asked for. Ask for a new quote.');
  }
  const [c] = await db.select({ name: customers.fullName, cid: customers.cid, branchName: branches.name }).from(customers)
    .innerJoin(branches, eq(branches.id, customers.branchId)).where(eq(customers.id, s.customerId));
  const [sch] = await db.select({ name: schemes.name }).from(schemes).where(eq(schemes.id, s.schemeId));
  return {
    kind: 'FORECLOSURE_QUOTE' as const, source: { type: job.sourceType, id: job.sourceId }, branchName: c!.branchName,
    customer: { name: c!.name, cid: c!.cid },
    loan: { subHead: s.subHead, loanTypeLabel: LOAN_TYPE_WORDS[s.loanType], loanDate: s.loanDate, principalPaise: s.principalPaise, schemeName: sch?.name ?? '' },
    asOf, generatedAt: job.createdAt, allowed: q.allowed, refusal: q.refusal, principalPaise: q.principalPaise, interestPaise: q.interestPaise,
    feesPaise: q.feesPaise, chargePaise: q.chargePaise, totalPaise: q.totalPaise, explain: q.explain,
  };
}
