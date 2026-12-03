// Owner: 3b track C. Part release (spec §2.3; PDF §7.4 "calculates the payment needed as jewels are selected"; provisional
// answer 1.4): the engine's partReleaseRequirement — the principal left stays within 3a eligibility of the kept jewels at
// the latest approved rate; the payment clears the dues ahead of principal first (1.1). One rule, no setting (AM-2).
// LOAN_PART_RELEASE → chain (placeholder OH step, open question C-1) → completePartRelease in ONE transaction: payment
// (A) → Stage 4 PART_RELEASE lot change (jewels out, reference before → after, new reference photos) → jewels
// released_at + released_by_request_id → PART_RELEASE event → part-release slip (outbox) → the jewels leave only by
// the RETURN_TO_CUSTOMER hand-over (Stage 4, startHandback).
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  and, asc, auditLog, customerEvents, documentJobs, eq, goldLotChanges, goldLotOpenings, goldLots, goldPurchases, inArray, isNull, isUniqueViolation, jewels,
  loanEvents, max, not, requests, schemes, type DbOrTx,
} from '@mmgc/db';
import {
  PART_RELEASE_RULE, PAYMENT_MODES, formatGrams, partReleasePayloadSchema, partReleaseRequestDataSchema, partReleaseRequirement, servicingDues,
  todayIST, type ApprovedGoldRate, type PartReleaseRequestData,
} from '@mmgc/domain';
import { assertLotReleasable, jewelsWaitingToLeave, lockLot } from '@mmgc/custody/kernel';
import {
  ConflictError, NotFoundError, ValidationError, assertCan, can, filesBucket, parseInput, putObject, recordAudit,
  sniffDocumentMime, toAuditJson, type Actor,
} from '@mmgc/platform';
import { WITHDRAWN_APPROVAL_MESSAGE, closeToCompleteItem, raiseRequest, resubmitRequest } from '@mmgc/workflow';
import { raisePledgeReleaseNeeded } from './closing';
import { postPaymentInTx } from './payments';
import { assertNoTopUpPayoutInFlight } from './servicing-state';
import { checkPhotoSize, stripPhotoMetadata } from './photo-image';
import {
  latestApprovedRates, loadServicingLoan, scopedServicingLoan, servicingOptionsOf, servicingScheme, shownDate, withEngine, type ServicingLoan,
  rupees,
} from './servicing-loan';
import type { PartReleaseQuote } from './types-3b';

/** The part-release slip's outbox source (document_jobs): the PART_RELEASE loan event. */
export const PART_RELEASE_SLIP_SOURCE = 'loan_event';

/** Final review C-2: a purchase of the loan's gold is in progress (started, not cancelled, not completed). */
export const PURCHASE_IN_FLIGHT_MESSAGE =
  'A purchase of this loan’s gold is in progress. Jewels cannot be released while it is: cancel the purchase first (or finish it).';

/**
 * Final review I-7: an imported loan's gold registered at go-live by purity lines (an opening lot) has no jewel-by-jewel
 * record, so nothing can be picked out of it. How such a lot is part-released is still to be decided (PO).
 */
export const OPENING_LOT_PART_RELEASE_MESSAGE =
  'This loan’s gold was registered at go-live by purity lines, not jewel by jewel, so single jewels cannot be released from it yet. Close the loan instead, or ask an MD.';

async function assertNoPurchaseInFlight(db: DbOrTx, loanId: string): Promise<void> {
  const [p] = await db.select({ id: goldPurchases.id }).from(goldPurchases)
    .where(and(eq(goldPurchases.sourceLoanId, loanId), not(inArray(goldPurchases.status, ['CANCELLED', 'COMPLETED'])))).limit(1);
  if (p) throw new ConflictError(PURCHASE_IN_FLIGHT_MESSAGE);
}

/** A jewel of the loan's lot as the picker shows it. */
export interface LotJewel {
  id: string;
  lineNo: number;
  description: string;
  category: string;
  grossMg: number;
  netMg: number;
  purityPpt: number;
  hasPhoto: boolean;
}

// ---------------------------------------------------------------- the quote

const quoteInput = z.object({
  loanId: z.uuid('Choose a loan'),
  jewelIds: z.array(z.uuid()).min(1, 'Choose at least one jewel to release').max(200),
}).strict();

interface QuoteContext {
  loan: ServicingLoan;
  lot: { id: string; lotNo: string; status: string; frozen: boolean };
  jewels: LotJewel[];
  rates: ApprovedGoldRate[];
  quote: PartReleaseQuote;
  /** Why the release is refused (plain words), when quote.ok is false. */
  refusalText: string | null;
}

/** The loan's lot jewels still in it (not released), oldest line first. */
async function lotJewels(db: DbOrTx, lotId: string): Promise<LotJewel[]> {
  const rows = await db.select({
    id: jewels.id, lineNo: jewels.lineNo, description: jewels.description, category: jewels.category, grossMg: jewels.grossMg, netMg: jewels.netMg,
    purityPpt: jewels.purityPpt, photoKeys: jewels.photoKeys,
  }).from(jewels).where(and(eq(jewels.goldLotId, lotId), isNull(jewels.releasedAt))).orderBy(asc(jewels.lineNo));
  return rows.map(({ photoKeys, ...j }) => ({ ...j, hasPhoto: photoKeys.length > 0 }));
}

async function quoteContext(db: DbOrTx, loan: ServicingLoan, jewelIds: readonly string[], asOf: string): Promise<QuoteContext> {
  if (loan.status === 'CLOSED') throw new ConflictError(`Loan ${loan.subHead} is closed.`);
  if (loan.status !== 'OPEN') throw new ValidationError(`Loan ${loan.subHead} is under review; jewels cannot be released yet.`);
  if (loan.type !== 'GOLD' || !loan.goldLotId) throw new ValidationError(`Loan ${loan.subHead} has no gold to release.`);
  const [lot] = await db.select({ id: goldLots.id, lotNo: goldLots.lotNo, status: goldLots.status, frozen: goldLots.frozen })
    .from(goldLots).where(eq(goldLots.id, loan.goldLotId));
  if (!lot) throw new NotFoundError('This loan’s gold lot was not found.');
  const [opening] = await db.select({ id: goldLotOpenings.id }).from(goldLotOpenings).where(eq(goldLotOpenings.lotId, lot.id)).limit(1);
  if (opening) throw new ValidationError(OPENING_LOT_PART_RELEASE_MESSAGE);
  const inLot = await lotJewels(db, lot.id);
  const picked = new Set(jewelIds);
  if (picked.size !== jewelIds.length) throw new ValidationError('A jewel was chosen twice.');
  if ([...picked].some((id) => !inLot.some((j) => j.id === id))) {
    throw new ValidationError('Some of those jewels are not in this loan’s gold, or were released already.');
  }
  const released = inLot.filter((j) => picked.has(j.id));
  const kept = inLot.filter((j) => !picked.has(j.id));
  const scheme = await servicingScheme(db, loan);
  const opts = servicingOptionsOf(loan);
  const [s] = await db.select({ code: schemes.code, name: schemes.name }).from(schemes).where(eq(schemes.id, loan.schemeId!));
  const rates = await latestApprovedRates(db, inLot.map((j) => j.purityPpt), asOf);
  const dues = withEngine(() => servicingDues(loan.events, scheme, asOf, opts));
  const req = partReleaseRequirement({
    kept: kept.map((j) => ({ netMg: j.netMg, purityPpt: j.purityPpt })), rates,
    scheme: { schemeId: loan.schemeId!, schemeVersion: loan.schemeVersion!, code: s?.code ?? '', name: s?.name ?? '', active: true, bookable: true, config: scheme.config },
    dues, order: scheme.config.allocationOrder,
  });
  const rateDate = rates[0]!.rateDate;
  const keptNetMg = kept.reduce((t, j) => t + j.netMg, 0);
  const duesLine = `Owed today: principal ${rupees(dues.principalPaise)}, interest ${rupees(dues.interestDuePaise)}, penal ${rupees(dues.penalDuePaise)}`;
  const releaseLine = `Jewels to release: ${released.map((j) => `${j.lineNo}. ${j.description}`).join(', ')} (${formatGrams(released.reduce((t, j) => t + j.netMg, 0))} net)`;
  const lotLines = [
    ...(lot.frozen ? [`Lot ${lot.lotNo} is frozen: nothing can be released until an MD approves its unfreeze.`] : []),
    ...(lot.status === 'PLEDGED_OUT' ? ['The gold is pledged out: the jewels are handed back only after the Banker brings it back.'] : []),
  ];
  const base = { loanId: loan.id, lotId: lot.id, jewelIds: released.map((j) => j.id), keptJewelIds: kept.map((j) => j.id), asOf, rateDate };
  if (!req.ok) {
    const why = req.reason === 'NOTHING_KEPT'
      ? 'Releasing every jewel is closing the loan: use "Close the loan" instead.'
      : `The jewels kept are not enough for any loan under this scheme (${req.schemeReasons.join(', ').toLowerCase().replaceAll('_', ' ')}). Keep more jewels, or close the loan.`;
    return {
      loan, lot, jewels: inLot, rates, refusalText: why,
      quote: {
        ...base, ok: false, refusal: req.reason, keptEligiblePaise: 0n, principalReductionPaise: 0n, requiredPaymentPaise: 0n,
        split: { interestPaise: 0n, penalPaise: 0n, principalPaise: 0n }, principalAfterPaise: dues.principalPaise, ltvAfterBps: null,
        remainingNetMg: keptNetMg, remainingValuePaise: 0n, explain: [releaseLine, duesLine, why, ...lotLines],
      },
    };
  }
  return {
    loan, lot, jewels: inLot, rates, refusalText: null,
    quote: {
      ...base, ok: true, refusal: null, keptEligiblePaise: req.keptEligiblePaise, principalReductionPaise: req.principalReductionPaise,
      requiredPaymentPaise: req.requiredPaymentPaise, split: req.split, principalAfterPaise: req.principalAfterPaise, ltvAfterBps: req.ltvAfterBps,
      remainingNetMg: req.keptValuation.totalNetMg, remainingValuePaise: req.keptValuation.metalValuePaise,
      explain: [releaseLine, duesLine, ...req.lines, ...lotLines],
    },
  };
}

/** partRelease.request: the required payment for releasing `{ loanId, jewelIds }` today (read-only). */
export async function quotePartRelease(db: DbOrTx, actor: Actor, input: unknown): Promise<PartReleaseQuote> {
  assertCan(actor, 'partRelease.request');
  const v = parseInput(quoteInput, input);
  const loan = await scopedServicingLoan(db, actor, v.loanId, 'partRelease.request');
  return (await quoteContext(db, loan, v.jewelIds, todayIST())).quote;
}

// ---------------------------------------------------------------- the page

export interface PartReleaseView {
  loan: { id: string; subHead: string; customerId: string; customerName: string; customerCid: string; status: string };
  lot: { id: string; lotNo: string; status: string; frozen: boolean; referenceGrossMg: number; referenceNetMg: number } | null;
  jewels: LotJewel[];
  /** The loan's part-release request still open or approved and not completed, if any. */
  request: {
    id: string; ref: string; status: string; version: number; raisedBy: string; currentStep: string | null; data: PartReleaseRequestData;
  } | null;
  /** Jewels released by a completed part release and still waiting to be handed back (the page says so). */
  waitingHandBack: number;
}

/** partRelease.request: what /loans/[id]/part-release shows (jewels to pick, or the approved request to complete). */
export async function partReleaseView(db: DbOrTx, actor: Actor, loanId: string): Promise<PartReleaseView> {
  assertCan(actor, 'partRelease.request');
  const loan = await scopedServicingLoan(db, actor, loanId, 'partRelease.request');
  const [lot] = loan.goldLotId
    ? await db.select({
      id: goldLots.id, lotNo: goldLots.lotNo, status: goldLots.status, frozen: goldLots.frozen, referenceGrossMg: goldLots.referenceGrossMg,
      referenceNetMg: goldLots.referenceNetMg,
    }).from(goldLots).where(eq(goldLots.id, loan.goldLotId))
    : [];
  const open = await db.select({
    id: requests.id, ref: requests.ref, status: requests.status, version: requests.version, raisedBy: requests.raisedBy, currentStep: requests.currentStep,
    data: requests.data,
  }).from(requests)
    .where(and(eq(requests.loanId, loan.id), eq(requests.type, 'LOAN_PART_RELEASE'), inArray(requests.status, ['PENDING', 'RETURNED', 'COMPLETED']), isNull(requests.withdrawnAt)))
    .orderBy(asc(requests.raisedAt));
  const done = new Set(loan.events.filter((e) => e.kind === 'PART_RELEASE').map((e) => (e.payload as { requestId: string }).requestId));
  const live = open.filter((r) => !done.has(r.id)).at(-1) ?? null;
  return {
    loan: { id: loan.id, subHead: loan.subHead, customerId: loan.customerId, customerName: loan.customerName, customerCid: loan.customerCid, status: loan.status },
    lot: lot ?? null,
    jewels: lot ? await lotJewels(db, lot.id) : [],
    request: live ? { ...live, data: partReleaseRequestDataSchema.parse(live.data) } : null,
    waitingHandBack: lot ? (await jewelsWaitingToLeave(db, lot.id)).length : 0,
  };
}

// ---------------------------------------------------------------- raise (and resubmit)

const requestInput = z.object({
  loanId: z.uuid('Choose a loan'),
  jewelIds: z.array(z.uuid()).min(1, 'Choose at least one jewel to release').max(200),
  /** The required payment the person was shown (refused when it moved since). */
  expectedRequiredPaise: z.string().regex(/^(0|[1-9][0-9]{0,17})$/).optional(),
  /** Resubmitting a returned request (the raiser only, workflow resubmitRequest). */
  requestId: z.uuid().optional(),
  expectedVersion: z.number().int().min(1).optional(),
}).strict();

/** partRelease.request: raises LOAN_PART_RELEASE (partReleaseRequestDataSchema) after re-quoting. */
export async function requestPartRelease(db: DbOrTx, actor: Actor, input: unknown): Promise<{ requestId: string; ref: string }> {
  assertCan(actor, 'partRelease.request');
  const v = parseInput(requestInput, input);
  const asOf = todayIST();
  const loan = await scopedServicingLoan(db, actor, v.loanId, 'partRelease.request');
  const c = await quoteContext(db, loan, v.jewelIds, asOf);
  await assertNoPurchaseInFlight(db, loan.id);
  if (c.lot.frozen) throw new ConflictError(`Lot ${c.lot.lotNo} is frozen. Nothing can be released until an MD approves its unfreeze.`);
  if (!c.quote.ok) throw new ValidationError(c.refusalText ?? 'These jewels cannot be released.');
  if (v.expectedRequiredPaise !== undefined && BigInt(v.expectedRequiredPaise) !== c.quote.requiredPaymentPaise) {
    throw new ConflictError(`The payment needed is now ${rupees(c.quote.requiredPaymentPaise)} (it changed since it was shown). Check it with the customer and try again.`);
  }
  const q = c.quote;
  const data: PartReleaseRequestData = partReleaseRequestDataSchema.parse({
    loanId: loan.id, lotId: c.lot.id, jewelIds: q.jewelIds, keptJewelIds: q.keptJewelIds, rule: PART_RELEASE_RULE,
    keptEligiblePaise: q.keptEligiblePaise.toString(), principalReductionPaise: q.principalReductionPaise.toString(),
    requiredPaymentPaise: q.requiredPaymentPaise.toString(),
    split: { interestPaise: q.split.interestPaise.toString(), penalPaise: q.split.penalPaise.toString(), principalPaise: q.split.principalPaise.toString() },
    principalAfterPaise: q.principalAfterPaise.toString(), ltvAfterBps: q.ltvAfterBps, remainingNetMg: q.remainingNetMg, rateDate: q.rateDate,
    goldRateIds: c.rates.map((r) => r.id), asOf,
  });
  try {
    if (v.requestId) {
      if (v.expectedVersion === undefined) throw new ValidationError('Reload the page and try again.');
      const [r] = await db.select({ id: requests.id, ref: requests.ref, loanId: requests.loanId, type: requests.type }).from(requests).where(eq(requests.id, v.requestId));
      if (!r || r.type !== 'LOAN_PART_RELEASE' || r.loanId !== loan.id) throw new NotFoundError('This request was not found.');
      await resubmitRequest(db, actor, { requestId: r.id, expectedVersion: v.expectedVersion, data });
      return { requestId: r.id, ref: r.ref };
    }
    const r = await raiseRequest(db, actor, { type: 'LOAN_PART_RELEASE', customerId: loan.customerId, amountPaise: null, loanId: loan.id, data });
    return { requestId: r.requestId, ref: r.ref };
  } catch (e) {
    if (isUniqueViolation(e)) throw new ConflictError(`Loan ${loan.subHead} already has a request waiting. Finish or cancel it first.`);
    throw e;
  }
}

// ---------------------------------------------------------------- reference photos of the kept jewels

export const PART_RELEASE_PHOTO_MAX_BYTES = 10 * 1024 * 1024;
const PHOTO_EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
export const partReleasePhotoPrefix = (lotId: string, requestId: string) => `vault/gold-lots/${lotId}/part-release/${requestId}/`;

type S3 = Parameters<typeof putObject>[0];

/**
 * partRelease.request: one new reference photo of the jewels kept (taken at the counter before completing). Stored
 * first (before any lock or audit row, I6); the key goes with completePartRelease and becomes the lot's reference photo.
 */
export async function uploadPartReleasePhoto(
  db: DbOrTx, s3: S3, actor: Actor, input: { requestId: string; file: { bytes: Uint8Array } },
): Promise<{ key: string }> {
  assertCan(actor, 'partRelease.request');
  if (!z.uuid().safeParse(input.requestId).success) throw new NotFoundError('This request was not found.');
  const notPhoto = 'Use a JPEG, PNG or WebP photo.';
  if (input.file.bytes.byteLength === 0 || input.file.bytes.byteLength > PART_RELEASE_PHOTO_MAX_BYTES) throw new ValidationError('The photo must be at most 10 MB.');
  const mime = sniffDocumentMime(input.file.bytes);
  if (!mime || !PHOTO_EXT[mime]) throw new ValidationError(notPhoto);
  if (checkPhotoSize(input.file.bytes, mime) !== 'ok') throw new ValidationError('This photo cannot be used (unreadable or too large). Take it again.');
  const [r] = await db.select({ id: requests.id, type: requests.type, status: requests.status, branchId: requests.branchId, data: requests.data, withdrawnAt: requests.withdrawnAt })
    .from(requests).where(eq(requests.id, input.requestId));
  if (!r || r.type !== 'LOAN_PART_RELEASE' || !can(actor, 'partRelease.request', { branchId: r.branchId })) throw new NotFoundError('This request was not found.');
  if (r.status !== 'COMPLETED') throw new ConflictError('This part release is not approved yet.');
  if (r.withdrawnAt) throw new ConflictError(WITHDRAWN_APPROVAL_MESSAGE);
  const d = partReleaseRequestDataSchema.parse(r.data);
  const key = `${partReleasePhotoPrefix(d.lotId, r.id)}${randomUUID()}.${PHOTO_EXT[mime]}`;
  await putObject(s3, filesBucket(), key, stripPhotoMetadata(input.file.bytes, mime), mime);
  await recordAudit(db, { actorStaffId: actor.staffId, action: 'part_release.photo_uploaded', entityType: 'request', entityId: r.id, after: { key, mime }, ip: actor.ip });
  return { key };
}

/**
 * Final review P-I1: the photos named at completion must be this part release's own, each uploaded for it
 * (uploadPartReleasePhoto writes a `part_release.photo_uploaded` audit row with the key), and none named twice. Anything
 * else (another lot's or request's key, a key never uploaded) would become the lot's custody reference.
 */
async function assertPartReleasePhotos(tx: DbOrTx, lotId: string, requestId: string, keys: readonly string[]): Promise<void> {
  const again = 'Take the photo again: a photo does not belong to this part release.';
  const prefix = partReleasePhotoPrefix(lotId, requestId);
  if (new Set(keys).size !== keys.length || keys.some((k) => !k.startsWith(prefix))) {
    throw new ValidationError(again, { referencePhotoKeys: 'Take the photo again' });
  }
  const rows = await tx.select({ after: auditLog.after }).from(auditLog).where(and(
    eq(auditLog.action, 'part_release.photo_uploaded'), eq(auditLog.entityType, 'request'), eq(auditLog.entityId, requestId),
  ));
  const uploaded = new Set(rows.map((x) => (x.after as { key?: unknown } | null)?.key).filter((k): k is string => typeof k === 'string'));
  if (keys.some((k) => !uploaded.has(k))) throw new ValidationError(again, { referencePhotoKeys: 'Take the photo again' });
}

// ---------------------------------------------------------------- complete

const completeInput = z.object({
  requestId: z.uuid('Choose the request'),
  /** The required payment the person was shown today (refused when it moved since). */
  expectedRequiredPaise: z.string().regex(/^(0|[1-9][0-9]{0,17})$/, 'Reload the page and try again'),
  /** How the customer pays the required amount (null when nothing is needed). */
  payment: z.object({
    mode: z.enum(PAYMENT_MODES, 'Choose how the customer pays'),
    reference: z.string().trim().max(60).nullable().default(null),
    proofDocumentId: z.uuid().nullable().default(null),
    /** H: UPI / bank — the MMGC bank account the money came into (needed when MMGC has more than one). */
    receivingAccountId: z.uuid('Choose MMGC’s bank account').nullable().default(null),
  }).strict().nullable(),
  /** New reference photos of the jewels kept (uploadPartReleasePhoto). */
  referencePhotoKeys: z.array(z.string().regex(/^vault\/gold-lots\/[0-9a-f-]{36}\/part-release\/[0-9a-f-]{36}\/[0-9a-f-]{36}\.(jpg|png|webp)$/, 'Take the photo again'))
    .min(1, 'Take at least one photo of the jewels kept').max(8, 'At most 8 photos'),
}).strict();

/**
 * The approved LOAN_PART_RELEASE `{ requestId, payment }` at the counter, one transaction: A's postPaymentInTx for the
 * required payment → PART_RELEASE event → Stage 4 lot change (kind PART_RELEASE: jewels out, new reference) → jewels
 * released_at → part-release slip outbox; the jewels leave only by the RETURN_TO_CUSTOMER hand-over (refused while the
 * lot is frozen or pledged out).
 *
 * The requirement is worked out again for today (interest moves daily; the approval approved the jewels): refused when
 * the kept gold no longer covers the loan, or the amount is not the one shown. Lock order: request → loan → gold lot →
 * counters → audit. Replay-safe: a request completes once (its PART_RELEASE event).
 */
export async function completePartRelease(db: DbOrTx, actor: Actor, input: unknown): Promise<{ partReleaseEventId: string; lotChangeId: string; paymentId: string | null }> {
  assertCan(actor, 'partRelease.request');
  const v = parseInput(completeInput, input);
  return db.transaction(async (tx) => {
    const [r] = await tx.select({
      id: requests.id, ref: requests.ref, type: requests.type, status: requests.status, branchId: requests.branchId, loanId: requests.loanId, data: requests.data,
      withdrawnAt: requests.withdrawnAt,
    }).from(requests).where(eq(requests.id, v.requestId)).for('update');
    if (!r || r.type !== 'LOAN_PART_RELEASE' || !can(actor, 'partRelease.request', { branchId: r.branchId })) throw new NotFoundError('This request was not found.');
    if (r.status !== 'COMPLETED') throw new ConflictError(`Request ${r.ref} is not approved yet.`);
    if (r.withdrawnAt) throw new ConflictError(WITHDRAWN_APPROVAL_MESSAGE);
    const d = partReleaseRequestDataSchema.parse(r.data);
    if (r.loanId !== d.loanId) throw new ValidationError('This request does not match its loan.');
    await assertPartReleasePhotos(tx, d.lotId, r.id, v.referencePhotoKeys);
    await closeToCompleteItem(tx, r.id, actor.staffId); // P-I2: the raiser's "carry it out" item
    const loan = await loadServicingLoan(tx, d.loanId, { lock: true });
    await assertNoTopUpPayoutInFlight(tx, loan.id); // M2 C-7
    if (loan.events.some((e) => e.kind === 'PART_RELEASE' && (e.payload as { requestId?: string }).requestId === r.id)) {
      throw new ConflictError(`Part release ${r.ref} is already done.`);
    }
    if (loan.goldLotId !== d.lotId) throw new ValidationError('The loan’s gold lot is not the one this request released from.');
    await assertNoPurchaseInFlight(tx, loan.id);
    const asOf = todayIST();
    const c = await quoteContext(tx, loan, d.jewelIds, asOf);
    if (!c.quote.ok) {
      throw new ValidationError(`The jewels kept no longer cover loan ${loan.subHead} today (the gold rate or the dues moved). Raise a new part release.`);
    }
    const required = c.quote.requiredPaymentPaise;
    if (required !== BigInt(v.expectedRequiredPaise)) {
      throw new ConflictError(`The payment needed is now ${rupees(required)} (it changed since it was shown). Check it with the customer and try again.`);
    }
    if (required > 0n && !v.payment) throw new ValidationError('Choose how the customer pays the amount needed.');
    // Hard block: a frozen lot releases nothing (Stage 4 kernel: locks the lot, checks the jewels are still in it).
    await assertLotReleasable(tx, d.lotId, d.jewelIds);
    const lot = await lockLot(tx, d.lotId);

    let paymentId: string | null = null;
    if (required > 0n) {
      const p = await postPaymentInTx(tx, actor, {
        loanId: loan.id, amountPaise: required.toString(), mode: v.payment!.mode, reference: v.payment!.reference, proofDocumentId: v.payment!.proofDocumentId,
        businessDate: asOf, excessChoice: null, receivingAccountId: v.payment!.receivingAccountId,
        expectedSplit: {
          interestPaise: c.quote.split.interestPaise.toString(), penalPaise: c.quote.split.penalPaise.toString(),
          principalPaise: c.quote.split.principalPaise.toString(), feesPaise: '0', excessPaise: '0',
        },
      });
      paymentId = p.paymentId;
    }

    // The new reference: the lot's reference less the jewels that leave (keeps any earlier scale correction); the
    // jewels kept themselves when that would not be a weight (an opening lot's reference is not jewel by jewel).
    const out = c.jewels.filter((j) => d.jewelIds.includes(j.id));
    const kept = c.jewels.filter((j) => !d.jewelIds.includes(j.id));
    let grossAfter = lot.referenceGrossMg - out.reduce((t, j) => t + j.grossMg, 0);
    let netAfter = lot.referenceNetMg - out.reduce((t, j) => t + j.netMg, 0);
    if (netAfter <= 0 || grossAfter < netAfter) {
      grossAfter = kept.reduce((t, j) => t + j.grossMg, 0);
      netAfter = kept.reduce((t, j) => t + j.netMg, 0);
    }
    const [change] = await tx.insert(goldLotChanges).values({
      lotId: lot.id, kind: 'PART_RELEASE', referenceGrossBeforeMg: lot.referenceGrossMg, referenceGrossAfterMg: grossAfter,
      referenceNetBeforeMg: lot.referenceNetMg, referenceNetAfterMg: netAfter, jewelIds: d.jewelIds, referencePhotoKeysAfter: v.referencePhotoKeys,
      loanFromId: loan.id, requestId: r.id, reason: `Part release ${r.ref}: ${out.length} jewel(s) released`, recordedBy: actor.staffId,
    }).returning({ id: goldLotChanges.id });
    await tx.update(goldLots).set({
      referenceGrossMg: grossAfter, referenceNetMg: netAfter, referencePhotoKeys: v.referencePhotoKeys, version: lot.version + 1,
    }).where(eq(goldLots.id, lot.id));
    const now = new Date();
    await tx.update(jewels).set({ releasedAt: now, releasedByRequestId: r.id }).where(and(inArray(jewels.id, d.jewelIds), isNull(jewels.releasedAt)));

    const payload = partReleasePayloadSchema.parse({
      requestId: r.id, releasedJewelIds: d.jewelIds, keptJewelIds: kept.map((j) => j.id), goldLotChangeId: change!.id, rule: PART_RELEASE_RULE,
      principalReductionPaise: c.quote.principalReductionPaise.toString(), keptEligiblePaise: c.quote.keptEligiblePaise.toString(),
      goldRateIds: c.rates.map((x) => x.id), paymentId,
    });
    // The payment (A) wrote its PAYMENT event in this transaction: the next seq is read again.
    const [{ last } = { last: 0 }] = await tx.select({ last: max(loanEvents.seq) }).from(loanEvents).where(eq(loanEvents.loanId, loan.id))
      .then((rows) => rows.map((x) => ({ last: x.last ?? 0 })));
    const seq = last + 1;
    const [ev] = await tx.insert(loanEvents).values({
      loanId: loan.id, seq, kind: 'PART_RELEASE', eventDate: asOf, principalPaise: 0n, interestPaise: 0n, payload, createdBy: actor.staffId,
    }).returning({ id: loanEvents.id });
    // AM-17 (4): no interest recognised here — the payment (A) recognised what it settled; this event settles nothing.
    await tx.insert(customerEvents).values({
      customerId: loan.customerId, kind: 'LOAN_PART_RELEASED', actorStaffId: actor.staffId, entityType: 'loan', entityId: loan.id,
      summary: toAuditJson({ subHead: loan.subHead, requestRef: r.ref, jewels: out.length, netMgReleased: out.reduce((t, j) => t + j.netMg, 0) }) as Record<string, unknown>,
    });
    await tx.insert(documentJobs).values({
      kind: 'PART_RELEASE_SLIP', sourceType: PART_RELEASE_SLIP_SOURCE, sourceId: ev!.id, loanId: loan.id, customerId: loan.customerId,
    });
    if (lot.status === 'PLEDGED_OUT') await raisePledgeReleaseNeeded(tx, loan, lot);
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'loan.part_released', entityType: 'loan', entityId: loan.id,
      after: {
        subHead: loan.subHead, requestId: r.id, ref: r.ref, jewelIds: d.jewelIds, requiredPaymentPaise: required, paymentId, lotChangeId: change!.id,
        referenceGrossMg: { before: lot.referenceGrossMg, after: grossAfter }, referenceNetMg: { before: lot.referenceNetMg, after: netAfter },
        businessDate: asOf,
      },
      ip: actor.ip,
    });
    return { partReleaseEventId: ev!.id, lotChangeId: change!.id, paymentId };
  });
}

/**
 * Final review P-M9: the loan of a LOAN_PART_RELEASE request (to resume a returned one on its loan's screen), scoped like
 * every other read — null when it is not a part release or not in the person's branch.
 */
export async function partReleaseRequestLoan(db: DbOrTx, actor: Actor, requestId: string): Promise<string | null> {
  assertCan(actor, 'partRelease.request');
  if (!z.uuid().safeParse(requestId).success) return null;
  const [r] = await db.select({ loanId: requests.loanId, type: requests.type, branchId: requests.branchId }).from(requests).where(eq(requests.id, requestId));
  if (!r || r.type !== 'LOAN_PART_RELEASE' || !r.loanId || !can(actor, 'partRelease.request', { branchId: r.branchId })) return null;
  return r.loanId;
}

/** Re-exported so the request screens name the rule's date the same way. */
export { shownDate };
