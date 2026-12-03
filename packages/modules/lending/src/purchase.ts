// Owner: 3b track D. Gold purchase (PDF §7.5; spec §2.6): fresh appraisal or the customer's own loan lot (D-1), value at the latest approved rate − purchase.deductions (each line), loan netted with C's quoteClosing, consent form (FINAL PURCHASE_CONSENT) photographed by one person and confirmed by another, MD approval, GOLD_PURCHASE payout → completePurchase.
// Replace the bodies, keep the signatures (s3b-contracts-report.md appendix). Services (db, actor, input: unknown) validate
// with parseInput; functions that compose into one business transaction take Tx. I6: callers run them inside
// gatedAction's transaction; S3 / PDFs only through the document_jobs outbox.
//
// One derivation per figure: the gold's value is 3a's valueGold at approvedGoldRatesOn (the latest approved date, within
// appraisal.maxRateAgeDays); the loan netted is the servicing engine's settlementQuote (AM-5 / AM-17 — what C's
// quoteClosing shows); the deductions are the MD's purchase.deductions lines (purchaseFigures, below). Every money rule
// is a required MD setting with no default (purchase.rateBasis, purchase.deductions, purchase.shortfall,
// purchase.deductionAccounting): refused with the setting's own message while unset.
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  actionItems, and, appraisals, asc, branches, counters, customerEvents, customers, desc, documentJobs, documents, eq, generatedDocuments, goldLotChanges, goldLots,
  goldPurchases, inArray, isNull, jewels, ledgerAccounts, ledgerEntries, ledgerTransactions, loanEvents, loans, or, payouts, requests, schemeVersions, sql, staff,
  staffRoles, concerns, takeovers, type Db, type DbOrTx, type Tx,
} from '@mmgc/db';
import {
  EngineRuleRequiredError, LoanEventError, PURCHASE_DEDUCTION_CODES, SchemeConfigError, addDays, adjustmentInPayloadSchema, appraisalValuationSchema,
  divHalfUp, eventColumnsFor, formatGrams, formatINR, formatPurchaseRef, goldPurchaseRequestDataSchema, interestToRecognise, isIsoDate,
  parseStoredSchemeConfig, purchaseDeductionLinesSchema, settlementQuote, takeoverSettingsSnapshotSchema, todayIST, valueGold, type AppraisalValuationSnapshot, type GoldValuation,
  type LoanEventLike, type PurchaseDeductionAccounting, type PurchaseDeductionCode, type PurchaseDeductionLine, type PurchaseDeductionsSetting,
  type PurchaseShortfallRule, type PurchaseSource, type PurchaseStatus, type GoldLotOwnerKind, type Role,
} from '@mmgc/domain';
import { ensureCounterLocation, lockLot, recordIntakeInTx } from '@mmgc/custody/kernel';
import {
  ensureAccount, ensureServicingAccounts, ensureStockGoldAccount, post, postGoldPurchase, postInterestRecognition,
} from '@mmgc/ledger';
import {
  NO_FINAL_PURCHASE_TEMPLATE_MESSAGE, finalPurchaseTemplate, loadBranding, putGeneratedPdf, recordGeneratedPdf, renderDataSha256, renderPurchaseConsent,
  type PurchaseConsentData,
} from '@mmgc/pdf';
import {
  ConflictError, ForbiddenError, NotFoundError, StaleEditError, ValidationError, assertCan, assertDifferentPeople, branchScope, can,
  completeActionItemsByDedupeKey, createActionItem, deleteObjects, filesBucket, getRequiredSetting, getSetting, parseInput, putObject, recordAudit,
  rolesWith, sniffDocumentMime, toAuditJson, type Actor,
} from '@mmgc/platform';
import { cancelRequest, closeRequest, raiseRequest } from '@mmgc/workflow';
import { approvedGoldRatesOn, dayLabel } from './appraisal';
import { assertBooksClear, closeLoanInTx } from './closing';
import { normaliseCidInput } from './gold-loan';
import { currentGoldRates } from './gold-rates';
import { nextGoldLotNo } from './loan-series';
import { safeFileName } from './payout';
import { checkPhotoSize, stripPhotoMetadata } from './photo-image';
import type { PayoutCompletion, PayoutCompletionInput, PayoutTerms, PurchaseQuote, PurchaseView, RequestRecord } from './types-3b';

type S3 = Parameters<typeof putObject>[0];

// ---------------------------------------------------------------------------------------------------------------- figures (pure)

/** Plain-English names of the four deduction types (answer 1.7, provisional); the UI has its own messages. */
export const PURCHASE_DEDUCTION_LABELS: Record<PurchaseDeductionCode, string> = {
  STONE_WEIGHT: 'Stone / non-gold weight', PURITY_ADJUSTMENT: 'Purity adjustment', MELTING_LOSS: 'Melting loss', TESTING_CHARGE: 'Testing charge',
};

export interface PurchaseFigures {
  lines: PurchaseDeductionLine[];
  deductionsPaise: bigint;
  netPayablePaise: bigint;
  shortfallPaise: bigint;
}

/**
 * value − each deduction line − the loan settled = net payable (or, when the loan is more, the shortfall under
 * CUSTOMER_PAYS_DIFFERENCE). A PERCENT_OF_VALUE line is value × bps ÷ 10,000 rounded half up to the paisa (the rounding
 * 3a's valueGold uses for every money figure of the gold); a FIXED line is its amount. Refuses (ValidationError, plain
 * words): deductions that take the whole value; a loan larger than the net value under REFUSE.
 */
export function purchaseFigures(input: {
  goldValuePaise: bigint; deductions: PurchaseDeductionsSetting; settlementPaise: bigint; shortfall: PurchaseShortfallRule;
}): PurchaseFigures {
  if (input.goldValuePaise <= 0n) throw new ValidationError('The gold must be worth more than zero.');
  if (input.settlementPaise < 0n) throw new RangeError('A settlement cannot be negative');
  const lines: PurchaseDeductionLine[] = PURCHASE_DEDUCTION_CODES.map((code) => {
    const d = input.deductions[code];
    return d.kind === 'PERCENT_OF_VALUE'
      ? { code, kind: d.kind, bps: d.bps, amountPaise: divHalfUp(input.goldValuePaise * BigInt(d.bps), 10_000n).toString() }
      : { code, kind: d.kind, bps: null, amountPaise: d.paise };
  });
  const deductionsPaise = lines.reduce((s, l) => s + BigInt(l.amountPaise), 0n);
  const afterDeductions = input.goldValuePaise - deductionsPaise;
  if (afterDeductions <= 0n) {
    throw new ValidationError(`The deductions (${formatINR(deductionsPaise)}) take the whole value of the gold (${formatINR(input.goldValuePaise)}). Check the deductions in Settings.`);
  }
  const rest = afterDeductions - input.settlementPaise;
  if (rest >= 0n) return { lines, deductionsPaise, netPayablePaise: rest, shortfallPaise: 0n };
  if (input.shortfall === 'REFUSE') {
    throw new ValidationError(
      `The loan (${formatINR(input.settlementPaise)} to close today) is more than the gold is worth after deductions (${formatINR(afterDeductions)}), so MMGC does not buy this gold (Settings: refuse). The customer can close the loan in the usual way instead.`,
    );
  }
  return { lines, deductionsPaise, netPayablePaise: 0n, shortfallPaise: -rest };
}

/**
 * A purchase with nothing to pay out (the loan takes all of the value, or more — CUSTOMER_PAYS_DIFFERENCE) cannot be
 * completed in 3b: completion runs at the payout check (registry `completion: PAYOUT`) and the chain's payout steps need
 * an amount. NEEDS_CONTEXT in the D report (who takes the customer's money, and which step completes it).
 */
export const NOTHING_TO_PAY_OUT_MESSAGE =
  'This purchase has nothing to pay out to the customer (the loan takes all of the gold’s value or more), and such a purchase cannot be completed yet: MMGC still has to say how the customer pays the difference. Close the loan in the usual way instead.';

// ---------------------------------------------------------------------------------------------------------------- inputs

const uuid = (m: string) => z.uuid(m);
const version = z.coerce.number().int().min(1);
const startSchema = z.discriminatedUnion('source', [
  z.object({ source: z.literal('FRESH_APPRAISAL'), customerId: uuid('Choose the customer'), appraisalId: uuid('Choose the appraisal of the gold') }),
  z.object({ source: z.literal('LOAN_LOT'), customerId: uuid('Choose the customer'), loanId: uuid('Choose the loan whose gold is bought') }),
  // Stage 5: a takeover's collected, re-appraised gold sold to MMGC (the sale clears the takeover receivable).
  z.object({ source: z.literal('TAKEOVER_LOT'), customerId: uuid('Choose the customer'), takeoverId: uuid('Choose the takeover whose gold is bought') }),
], 'Choose where the gold comes from');
const quoteSchema = z.union([z.object({ purchaseId: uuid('Pick a purchase') }), startSchema]);
const consentSchema = z.object({ purchaseId: uuid('Pick a purchase'), documentId: uuid('Upload the signed consent form'), expectedVersion: version });
const confirmSchema = z.object({ purchaseId: uuid('Pick a purchase'), expectedVersion: version });
const submitSchema = confirmSchema;
const cancelSchema = z.object({
  purchaseId: uuid('Pick a purchase'), expectedVersion: version,
  reason: z.string('Say why the purchase is cancelled').trim().min(3, 'Say why the purchase is cancelled (at least 3 characters)').max(500),
});

type PurchaseRow = typeof goldPurchases.$inferSelect;
type StartInput = z.output<typeof startSchema>;

// ---------------------------------------------------------------------------------------------------------------- shared reads

const viewPermission = (actor: Actor) =>
  can(actor, 'purchase.request') ? 'purchase.request' : can(actor, 'stock.view') ? 'stock.view' : can(actor, 'purchase.approve') ? 'purchase.approve' : null;

function assertCanSee(actor: Actor, branchId: string): void {
  const p = viewPermission(actor);
  if (!p || !can(actor, p, { branchId })) throw new NotFoundError('This purchase was not found.');
}

interface GoldJewel { id: string; lineNo: number; description: string; category: string; grossMg: number; stoneMg: number; netMg: number; purityPpt: number; photoKeys: string[] }

/** The jewels a purchase buys: a fresh appraisal's, or the loan lot's jewels still in it (not released by a part release). */
async function jewelsOf(db: DbOrTx, src: { appraisalId: string | null; lotId: string | null; notInLot?: boolean }): Promise<GoldJewel[]> {
  return db.select({
    id: jewels.id, lineNo: jewels.lineNo, description: jewels.description, category: jewels.category, grossMg: jewels.grossMg, stoneMg: jewels.stoneMg,
    netMg: jewels.netMg, purityPpt: jewels.purityPpt, photoKeys: jewels.photoKeys,
  }).from(jewels)
    .where(src.appraisalId ? and(eq(jewels.appraisalId, src.appraisalId), src.notInLot ? isNull(jewels.goldLotId) : undefined) : and(eq(jewels.goldLotId, src.lotId!), isNull(jewels.releasedAt)))
    .orderBy(asc(jewels.lineNo));
}

/**
 * The gold valued at the latest approved rate on `today` (PDF §7.5) — purchase.rateBasis decides which rate (D-5, no
 * default): APPROVED_GOLD_RATE = 3a's approved daily rate: the latest date with an approved rate for these purities,
 * all purities on that one date (approvedGoldRatesOn, latest decision of the date), no older than
 * appraisal.maxRateAgeDays (as 3a). SEPARATE_BUYING_RATE is refused until such a rate exists (NEEDS_CONTEXT).
 */
async function valueAtLatestRate(db: DbOrTx, items: readonly GoldJewel[], today: string): Promise<GoldValuation> {
  if (items.length === 0) throw new ValidationError('There are no jewels to buy.');
  const basis = await getRequiredSetting(db, 'purchase.rateBasis');
  if (basis === 'SEPARATE_BUYING_RATE') {
    throw new ValidationError('Settings say gold is bought at a separate buying rate, but there is no buying rate in the system yet. Until MMGC says how that rate is set, an MD can choose the approved gold rate in Settings instead.');
  }
  const purities = [...new Set(items.map((j) => j.purityPpt))];
  const label = async (ps: readonly number[]) => {
    const known = await getSetting(db, 'gold.purities');
    return ps.map((p) => known.find((k) => k.ppt === p)?.label ?? String(p)).join(', ');
  };
  const latest = (await currentGoldRates(db, today)).filter((r) => purities.includes(r.purity));
  if (latest.length === 0) throw new ValidationError(`No gold rate is approved yet for ${await label(purities)}. Ask an MD to approve today’s rate.`);
  const rateDate = latest.map((r) => r.rateDate).sort().at(-1)!;
  const maxAge = await getRequiredSetting(db, 'appraisal.maxRateAgeDays');
  if (addDays(rateDate, maxAge) < today) {
    throw new ValidationError(`The latest approved gold rate is of ${dayLabel(rateDate)}, more than ${maxAge} day(s) ago. Ask an MD to approve today’s rate.`);
  }
  const rates = await approvedGoldRatesOn(db, rateDate, purities);
  const missing = purities.filter((p) => !rates.some((r) => r.purity === p));
  if (missing.length) {
    throw new ValidationError(`The gold rate of ${dayLabel(rateDate)} is not approved for ${await label(missing)}. Ask an MD to approve it for every purity of these jewels.`);
  }
  return valueGold(items.map((j) => ({ netMg: j.netMg, purityPpt: j.purityPpt })), rates);
}

const snapshotOf = (v: GoldValuation): AppraisalValuationSnapshot => appraisalValuationSchema.parse({
  rateDate: v.rateDate, totalNetMg: v.totalNetMg, metalValuePaise: v.metalValuePaise.toString(),
  byPurity: v.byPurity.map((p) => ({ ...p, ratePaisePerGram: p.ratePaisePerGram.toString(), valuePaise: p.valuePaise.toString() })),
});

/** AM-15: the engine's refusal of a scheme missing a rule MMGC still has to confirm, in plain words. */
const ENGINE_RULE_MESSAGE =
  'This loan’s scheme is missing a rule MMGC still has to confirm (how a part month is charged), so the amount to close it cannot be worked out. An MD must open the scheme, choose the rule and save a new version.';

export interface LoanSettlement {
  loanId: string;
  subHead: string;
  concernId: string;
  concernCode: string;
  principalPaise: bigint;
  interestPaise: bigint;
  penalPaise: bigint;
  totalPaise: bigint;
  explain: string[];
}

/**
 * What closes `loanId` on `asOf`: the servicing engine's settlementQuote (closing rules applied — the same figure C's
 * quoteClosing shows; AM-5 / AM-17). Credit is never netted (plan §5.6). Every engine refusal becomes a plain
 * ValidationError (AM-15), never ₹0.
 */
export async function loanSettlementOn(db: DbOrTx, loanId: string, asOf: string): Promise<LoanSettlement> {
  const [l] = await db.select({
    id: loans.id, subHead: loans.subHead, concernId: loans.concernId, source: loans.source, loanDate: loans.loanDate, openingAnchor: loans.openingAnchor,
    schemeId: loans.schemeId, schemeVersion: loans.schemeVersion, type: loans.type, status: loans.status, code: sql<string>`(SELECT code FROM concerns WHERE id = ${loans.concernId})`,
  }).from(loans).where(eq(loans.id, loanId));
  if (!l) throw new NotFoundError('This loan was not found.');
  if (l.type !== 'GOLD') throw new ValidationError('Only a gold loan’s gold can be bought.');
  if (l.status !== 'OPEN') throw new ConflictError('This loan is already closed.');
  if (!l.schemeId || l.schemeVersion === null) {
    throw new ValidationError('This loan has no scheme yet, so the amount to close it cannot be worked out. An MD must assign its scheme first.');
  }
  if (l.source === 'IMPORT' && !l.openingAnchor) {
    throw new ValidationError('This imported loan’s scheme assignment is not finished, so the amount to close it cannot be worked out.');
  }
  const [sv] = await db.select({ config: schemeVersions.config }).from(schemeVersions)
    .where(and(eq(schemeVersions.schemeId, l.schemeId), eq(schemeVersions.version, l.schemeVersion)));
  const events: LoanEventLike[] = await db.select({
    id: loanEvents.id, seq: loanEvents.seq, kind: loanEvents.kind, eventDate: loanEvents.eventDate, principalPaise: loanEvents.principalPaise,
    interestPaise: loanEvents.interestPaise, payload: loanEvents.payload,
  }).from(loanEvents).where(eq(loanEvents.loanId, loanId)).orderBy(asc(loanEvents.seq));
  const openingAnchor = l.source !== 'IMPORT' ? undefined
    : l.openingAnchor === 'AS_OF_DATE' ? { kind: 'AS_OF_DATE' as const } : { kind: 'ORIGINAL_LOAN_DATE' as const, loanDate: l.loanDate ?? '' };
  try {
    const q = settlementQuote(events, parseStoredSchemeConfig(sv?.config), asOf, { customerCreditPaise: 0n }, openingAnchor ? { openingAnchor } : {});
    return {
      loanId, subHead: l.subHead, concernId: l.concernId, concernCode: l.code, principalPaise: q.principalPaise, interestPaise: q.interestDuePaise,
      penalPaise: q.penalDuePaise, totalPaise: q.amountToPayPaise,
      explain: q.accrual.breakdown.map((b) => b.formula),
    };
  } catch (e) {
    if (e instanceof EngineRuleRequiredError) throw new ValidationError(ENGINE_RULE_MESSAGE);
    if (e instanceof SchemeConfigError) throw new ValidationError('This loan’s scheme cannot be read, so the amount to close it cannot be worked out. Ask IT.');
    if (e instanceof LoanEventError) throw new ValidationError('This loan’s history could not be read, so the amount to close it cannot be worked out. Ask IT.');
    throw e;
  }
}

interface SourceGold {
  source: PurchaseSource;
  customerId: string;
  branchId: string;
  appraisalId: string | null;
  appraisalVersion: number | null;
  loanId: string | null;
  lotId: string | null;
  takeoverId: string | null;
  jewels: GoldJewel[];
}

/** The gold a start names: a COMPLETED appraisal of the customer (fresh) or the customer's OPEN gold loan's lot. */
async function sourceGold(db: DbOrTx, actor: Actor, v: StartInput, lock: boolean): Promise<SourceGold> {
  const scope = branchScope(actor, 'purchase.request');
  const [c] = await db.select({ id: customers.id, branchId: customers.branchId }).from(customers)
    .where(and(eq(customers.id, v.customerId), scope ? eq(customers.branchId, scope) : undefined));
  if (!c) throw new NotFoundError('This customer was not found.');
  assertCan(actor, 'purchase.request', { branchId: c.branchId });
  if (v.source === 'FRESH_APPRAISAL') {
    const q = db.select().from(appraisals).where(eq(appraisals.id, v.appraisalId));
    const [a] = lock ? await q.for('update') : await q;
    if (!a || a.customerId !== c.id) throw new NotFoundError('This appraisal was not found for the customer.');
    if (a.status !== 'COMPLETED') {
      throw new ValidationError(a.status === 'USED'
        ? 'This appraisal is already used by a loan request or another purchase. Appraise the gold again.'
        : 'Choose a completed appraisal of the gold.');
    }
    return { source: v.source, customerId: c.id, branchId: c.branchId, appraisalId: a.id, appraisalVersion: a.version, loanId: null, lotId: null, takeoverId: null, jewels: await jewelsOf(db, { appraisalId: a.id, lotId: null }) };
  }
  if (v.source === 'TAKEOVER_LOT') {
    const tq = db.select().from(takeovers).where(eq(takeovers.id, v.takeoverId));
    const [t] = lock ? await tq.for('update') : await tq;
    if (!t || t.customerId !== c.id) throw new NotFoundError('This takeover was not found for the customer.');
    if (!['COLLECTED', 'REAPPRAISED', 'CONVERTING'].includes(t.status) || !t.goldLotId || !t.reappraisalId) {
      throw new ValidationError('Only a takeover whose gold is collected and re-appraised can be sold to MMGC.');
    }
    const aq = db.select().from(appraisals).where(eq(appraisals.id, t.reappraisalId));
    const [a] = lock ? await aq.for('update') : await aq;
    // After a part conversion to a loan the re-appraisal is USED; the jewels not yet in a lot are still the takeover's.
    const left = a ? await jewelsOf(db, { appraisalId: a.id, lotId: null, notInLot: true }) : [];
    const partDone = a ? (await db.select({ id: jewels.id }).from(jewels).where(and(eq(jewels.appraisalId, a.id), sql`${jewels.goldLotId} IS NOT NULL`)).limit(1)).length > 0 : false;
    if (!a || !(a.status === 'COMPLETED' || (a.status === 'USED' && partDone)) || left.length === 0) {
      throw new ValidationError(a?.status === 'USED'
        ? 'This takeover’s re-appraisal is already used by a conversion or another purchase.'
        : 'The re-appraisal of this takeover’s gold is not completed yet.');
    }
    const lot = lock ? await lockLot(db as Tx, t.goldLotId) : (await db.select().from(goldLots).where(eq(goldLots.id, t.goldLotId)))[0];
    if (!lot) throw new NotFoundError('This takeover’s gold lot was not found.');
    assertTakeoverLotBuyable(lot);
    return {
      source: v.source, customerId: c.id, branchId: c.branchId, appraisalId: a.id, appraisalVersion: a.status === 'COMPLETED' ? a.version : null, loanId: null,
      lotId: lot.id, takeoverId: t.id, jewels: left,
    };
  }
  const q = db.select({ id: loans.id, customerId: loans.customerId, status: loans.status, type: loans.type, lotId: loans.goldLotId }).from(loans).where(eq(loans.id, v.loanId));
  const [l] = lock ? await q.for('update') : await q;
  if (!l || l.customerId !== c.id) throw new NotFoundError('This loan was not found for the customer.');
  if (l.type !== 'GOLD' || !l.lotId) throw new ValidationError('Only a gold loan with its gold in MMGC’s custody can be bought out.');
  if (l.status !== 'OPEN') throw new ConflictError('This loan is already closed.');
  if (lock) await assertNoPartReleaseInFlight(db, l.id);
  const lot = lock ? await lockLot(db as Tx, l.lotId) : (await db.select().from(goldLots).where(eq(goldLots.id, l.lotId)))[0];
  if (!lot) throw new NotFoundError('This loan’s gold lot was not found.');
  assertLotBuyable(lot);
  return { source: v.source, customerId: c.id, branchId: c.branchId, appraisalId: null, appraisalVersion: null, loanId: l.id, lotId: lot.id, takeoverId: null, jewels: await jewelsOf(db, { appraisalId: null, lotId: lot.id }) };
}

/** Hard blocks (Stage 4): a frozen lot is never sold; gold pledged out to an institution is not in MMGC's hands. */
function assertLotBuyable(lot: { frozen: boolean; status: string; ownerKind: string; branchId: string }): void {
  if (lot.frozen) throw new ValidationError('This gold lot is frozen, so it cannot be bought. It must be verified and unfrozen first.');
  if (lot.ownerKind !== 'LOAN' || lot.status !== 'UNDER_LOAN') {
    throw new ValidationError(lot.status === 'PLEDGED_OUT'
      ? 'This gold is pledged out to an institution. It must come back before it can be bought.'
      : 'This gold is not held for a loan any more, so it cannot be bought.');
  }
}

/** Stage 5: a takeover's lot is sold only while it is the takeover's (not frozen by a weight difference). */
function assertTakeoverLotBuyable(lot: { frozen: boolean; ownerKind: string }): void {
  if (lot.frozen) throw new ValidationError('The collected gold is frozen (weight difference): the OH and an MD clear it first.');
  if (lot.ownerKind !== 'TAKEOVER') throw new ValidationError('This gold is no longer held for the takeover, so it cannot be bought.');
}

export interface TakeoverSaleSettlement {
  takeoverId: string;
  ref: string;
  concernId: string;
  concernCode: string;
  /** The takeover receivable (what MMGC paid the lenders, less what came back). */
  receivablePaise: bigint;
  /** Gap-days interest charged on a sale (SL 5#12 sameOnSale) — 0 in every case built (the others are refused). */
  gapInterestPaise: bigint;
  totalPaise: bigint;
}

/**
 * Stage 5 (spec §4.7): what a sale of the takeover's gold must clear — the takeover receivable, from the settings snapshot
 * taken when the takeover was submitted. Refused (plain words, nothing assumed) while a piece is not built: a takeover fee
 * (GST waits for the CA), lender charges not added to the amount, and gap-days interest charged on a sale (the rule has no
 * rate for a sale, or a separate rate whose income account the CA has not named).
 */
export async function takeoverSaleSettlementOn(db: DbOrTx, takeoverId: string): Promise<TakeoverSaleSettlement> {
  const [t] = await db.select({ id: takeovers.id, ref: takeovers.ref, concernId: takeovers.concernId, snapshot: takeovers.settingsSnapshot, code: concerns.code })
    .from(takeovers).innerJoin(concerns, eq(concerns.id, takeovers.concernId)).where(eq(takeovers.id, takeoverId));
  if (!t) throw new NotFoundError('This takeover was not found.');
  const snap = takeoverSettingsSnapshotSchema.safeParse(t.snapshot);
  if (!snap.success) throw new ValidationError('This takeover’s settings could not be read, so its sale cannot be worked out. Ask IT.');
  if (snap.data.lenderCharges.bearer !== 'CUSTOMER_ADDED') throw new ValidationError('A sale with lender charges not added to the amount is not built yet.');
  if (snap.data.gapDaysInterest.sameOnSale && snap.data.gapDaysInterest.rule.kind !== 'NONE') {
    throw new ValidationError('Settings say the gap days are charged on a sale as on a loan, and charging them on a sale is not built yet (a sale has no scheme rate, and the CA has not named the income account). An MD can turn “the same on a sale” off in Settings.');
  }
  const receivable = BigInt(((await db.execute(sql`SELECT takeover_receivable_paise(${t.id}) AS b`)).rows[0] as { b: string }).b);
  if (receivable <= 0n) throw new ValidationError('This takeover has nothing left to clear, so its gold cannot be sold through it.');
  const fee = snap.data.fee.fee;
  if (fee.kind !== 'NONE') throw new ValidationError('A takeover fee on a sale is not built yet (its GST treatment waits for the CA). An MD can set the takeover fee to none in Settings.');
  return { takeoverId: t.id, ref: t.ref, concernId: t.concernId, concernCode: t.code, receivablePaise: receivable, gapInterestPaise: 0n, totalPaise: receivable };
}

/** Stage 5: the takeovers module closes the takeover (conversion row, money at risk) when its sale completes. */
export type TakeoverSaleCompleter = (tx: Tx, actor: Actor, input: {
  takeoverId: string; purchaseId: string; preparedBy: string; appraisalId: string; jewelIds: string[]; receivablePaise: bigint; lotChangeId: string; ledgerTransactionId: string;
}) => Promise<void>;
let takeoverSaleCompleter: TakeoverSaleCompleter | null = null;
export function registerTakeoverSaleCompleter(fn: TakeoverSaleCompleter): void { takeoverSaleCompleter = fn; }

/** Final review C-2: plain refusals when a part release and a purchase of the same loan's gold would overlap. */
export const PURCHASE_GOLD_MESSAGES = {
  partReleaseInFlight:
    'A part release of this loan’s jewels is waiting (for its approval or to be completed at the counter). Finish or cancel it first, then start the purchase again.',
  jewelsChanged:
    'The jewels in this loan’s gold are no longer the ones this purchase valued (a part release took some out). It cannot be paid out: an OH or MD must close this request on the Approvals screen; then start a new purchase.',
} as const;

/**
 * C-2: a LOAN_PART_RELEASE of the loan that is waiting for a decision, or approved and not yet completed at the counter
 * (no PART_RELEASE event names it). Call with the loan row locked (part release completion locks it too).
 */
async function assertNoPartReleaseInFlight(db: DbOrTx, loanId: string): Promise<void> {
  const rows = await db.select({ id: requests.id, status: requests.status }).from(requests)
    .where(and(eq(requests.loanId, loanId), eq(requests.type, 'LOAN_PART_RELEASE'), inArray(requests.status, ['PENDING', 'RETURNED', 'COMPLETED'])));
  if (rows.length === 0) return;
  const done = new Set((await db.select({ requestId: sql<string>`${loanEvents.payload}->>'requestId'` }).from(loanEvents)
    .where(and(eq(loanEvents.loanId, loanId), eq(loanEvents.kind, 'PART_RELEASE')))).map((e) => e.requestId));
  if (rows.some((r) => r.status !== 'COMPLETED' || !done.has(r.id))) throw new ConflictError(PURCHASE_GOLD_MESSAGES.partReleaseInFlight);
}

/**
 * C-2: a loan-lot purchase pays only for the jewels it valued — the lot's jewels still in it (not released) must give the
 * stored valuation's net weight per purity and in total; any difference refuses the payout (nothing is posted).
 */
async function assertSameJewels(db: DbOrTx, p: PurchaseRow): Promise<void> {
  if (!p.sourceLoanId || !p.lotId) return;
  const v = appraisalValuationSchema.safeParse(p.valuation);
  const now = await jewelsOf(db, { appraisalId: null, lotId: p.lotId });
  const perPurity = (rows: readonly { purityPpt: number; netMg: number }[]) => {
    const m = new Map<number, number>();
    for (const r of rows) m.set(r.purityPpt, (m.get(r.purityPpt) ?? 0) + r.netMg);
    return [...m].sort((a, b) => a[0] - b[0]).map(([k, n]) => `${k}:${n}`).join(';');
  };
  if (!v.success || v.data.totalNetMg !== now.reduce((t, j) => t + j.netMg, 0) || perPurity(v.data.byPurity) !== perPurity(now)) {
    throw new ConflictError(PURCHASE_GOLD_MESSAGES.jewelsChanged);
  }
}

/**
 * Final review I-4: the money leaves only at the latest approved rate, as booking does — refused when the purchase's
 * rate date is older than appraisal.maxRateAgeDays on the payout day, or a rate it used is no longer the approved rate
 * of its date (an MD corrected it). Whether a signed price is honoured anyway is a PO question: refuse until answered.
 */
async function assertRateStillGood(db: DbOrTx, p: PurchaseRow, businessDate: string): Promise<void> {
  const maxAge = await getRequiredSetting(db, 'appraisal.maxRateAgeDays');
  const way = 'An OH or MD must close this request on the Approvals screen; then start a new purchase at today’s rate.';
  if (addDays(p.rateDate, maxAge) < businessDate) {
    throw new ValidationError(`This purchase was valued at the gold rate of ${dayLabel(p.rateDate)}, more than ${maxAge} day(s) before ${dayLabel(businessDate)}, so it cannot be paid out. ${way}`);
  }
  const v = appraisalValuationSchema.safeParse(p.valuation);
  if (!v.success) throw new ValidationError(`This purchase’s valuation could not be read, so it cannot be paid out. ${way}`);
  const current = await approvedGoldRatesOn(db, p.rateDate, v.data.byPurity.map((x) => x.purityPpt));
  for (const line of v.data.byPurity) {
    if (current.find((c) => c.purity === line.purityPpt)?.id !== line.goldRateId) {
      throw new ValidationError(`The ${line.purityPpt} gold rate this purchase used is no longer the approved rate of ${dayLabel(p.rateDate)}, so it cannot be paid out. ${way}`);
    }
  }
}

interface WorkedQuote {
  quote: PurchaseQuote;
  valuation: GoldValuation;
  figures: PurchaseFigures;
  settlement: LoanSettlement | null;
  takeover: TakeoverSaleSettlement | null;
  accounting: PurchaseDeductionAccounting;
}

/** Everything a purchase's figures need, today, from the settings (each required, no default) and the engine. */
async function workQuote(db: DbOrTx, g: SourceGold, today: string): Promise<WorkedQuote> {
  const deductions = await getRequiredSetting(db, 'purchase.deductions');
  const shortfall = await getRequiredSetting(db, 'purchase.shortfall');
  const accounting = await getRequiredSetting(db, 'purchase.deductionAccounting');
  const valuation = await valueAtLatestRate(db, g.jewels, today);
  const settlement = g.loanId ? await loanSettlementOn(db, g.loanId, today) : null;
  const takeover = g.takeoverId ? await takeoverSaleSettlementOn(db, g.takeoverId) : null;
  const figures = purchaseFigures({ goldValuePaise: valuation.metalValuePaise, deductions, settlementPaise: settlement?.totalPaise ?? takeover?.totalPaise ?? 0n, shortfall });
  if (accounting === 'FEE_INCOME' && !settlement && !takeover && figures.deductionsPaise > 0n) {
    throw new ValidationError('Settings say purchase deductions are fee income, but fresh gold belongs to no concern, so there is no fee-income account to book them in. Ask the CA (open question D-6) — or choose “a lower purchase price” in Settings.');
  }
  return { quote: quoteFrom(g.source, valuation, figures, settlement, takeover), valuation, figures, settlement, takeover, accounting };
}

function quoteFrom(source: PurchaseSource, v: GoldValuation, f: PurchaseFigures, s: LoanSettlement | null, tk: TakeoverSaleSettlement | null = null): PurchaseQuote {
  const explain = [
    ...v.byPurity.map((p) => `${p.purityPpt}: ${formatGrams(p.netMg)} × ${formatINR(p.ratePaisePerGram, { paise: 'always' })} a gram = ${formatINR(p.valuePaise, { paise: 'always' })}`),
    `Gold value at the approved rates of ${dayLabel(v.rateDate)}: ${formatINR(v.metalValuePaise, { paise: 'always' })}`,
    ...f.lines.map((l) => `${PURCHASE_DEDUCTION_LABELS[l.code]}: ${l.kind === 'FIXED' ? 'a fixed amount' : `${(l.bps! / 100).toFixed(2)} % of the value`} = ${formatINR(BigInt(l.amountPaise), { paise: 'always' })}`),
    ...(s ? [`Loan ${s.subHead} to close today: ${formatINR(s.totalPaise, { paise: 'always' })} (principal ${formatINR(s.principalPaise, { paise: 'always' })}, interest ${formatINR(s.interestPaise, { paise: 'always' })}, penal ${formatINR(s.penalPaise, { paise: 'always' })})`] : []),
    ...(tk ? [`Takeover ${tk.ref} to clear (paid to the lenders): ${formatINR(tk.totalPaise, { paise: 'always' })}`] : []),
    f.shortfallPaise > 0n
      ? `The loan is more than the gold after deductions: the customer would pay the difference, ${formatINR(f.shortfallPaise, { paise: 'always' })}`
      : `Paid to the customer: ${formatINR(f.netPayablePaise, { paise: 'always' })}`,
  ];
  return {
    source, rateDate: v.rateDate, netMg: v.totalNetMg, goldValuePaise: v.metalValuePaise, deductions: f.lines, deductionsPaise: f.deductionsPaise,
    loanSettlementPaise: s?.totalPaise ?? tk?.totalPaise ?? 0n, netPayablePaise: f.netPayablePaise, shortfallPaise: f.shortfallPaise, explain,
  };
}

/** The stored (frozen) figures of a purchase. */
function storedQuote(p: PurchaseRow): PurchaseQuote {
  const v = appraisalValuationSchema.safeParse(p.valuation);
  const lines = purchaseDeductionLinesSchema.safeParse(p.deductionLines);
  const deductions = lines.success ? lines.data : [];
  const explain = [
    ...(v.success ? v.data.byPurity.map((x) => `${x.purityPpt}: ${formatGrams(x.netMg)} × ${formatINR(BigInt(x.ratePaisePerGram), { paise: 'always' })} a gram = ${formatINR(BigInt(x.valuePaise), { paise: 'always' })}`) : []),
    `Gold value at the approved rates of ${dayLabel(p.rateDate)}: ${formatINR(p.goldValuePaise, { paise: 'always' })}`,
    ...deductions.map((l) => `${PURCHASE_DEDUCTION_LABELS[l.code]}: ${l.kind === 'FIXED' ? 'a fixed amount' : `${(l.bps! / 100).toFixed(2)} % of the value`} = ${formatINR(BigInt(l.amountPaise), { paise: 'always' })}`),
    ...(p.sourceLoanId ? [`Loan to close: ${formatINR(p.loanSettlementPaise, { paise: 'always' })}`] : []),
    ...(p.takeoverId ? [`Takeover to clear (paid to the lenders): ${formatINR(p.loanSettlementPaise, { paise: 'always' })}`] : []),
    p.shortfallPaise > 0n ? `The customer pays the difference: ${formatINR(p.shortfallPaise, { paise: 'always' })}` : `Paid to the customer: ${formatINR(p.netPayablePaise, { paise: 'always' })}`,
  ];
  return {
    source: p.source, rateDate: p.rateDate, netMg: v.success ? v.data.totalNetMg : 0, goldValuePaise: p.goldValuePaise, deductions,
    deductionsPaise: p.deductionsPaise, loanSettlementPaise: p.loanSettlementPaise, netPayablePaise: p.netPayablePaise, shortfallPaise: p.shortfallPaise, explain,
  };
}

/** The figures that must not move between the consent form and the money (consent, approval, payout). */
const sameFigures = (p: PurchaseRow, q: PurchaseQuote): boolean =>
  p.goldValuePaise === q.goldValuePaise && p.deductionsPaise === q.deductionsPaise && p.loanSettlementPaise === q.loanSettlementPaise
  && p.netPayablePaise === q.netPayablePaise && p.shortfallPaise === q.shortfallPaise && p.rateDate === q.rateDate
  && lineKey(p.deductionLines) === lineKey(q.deductions);

/** Deduction lines in a fixed shape (jsonb stores keys in its own order). */
const lineKey = (lines: unknown): string => {
  const l = purchaseDeductionLinesSchema.safeParse(lines);
  return l.success ? l.data.map((x) => `${x.code}|${x.kind}|${x.bps ?? ''}|${x.amountPaise}`).join(';') : 'unreadable';
};

async function lockPurchase(tx: DbOrTx, purchaseId: string): Promise<PurchaseRow> {
  const [p] = await tx.select().from(goldPurchases).where(eq(goldPurchases.id, purchaseId)).for('update');
  if (!p) throw new NotFoundError('This purchase was not found.');
  return p;
}

async function nextPurchaseRef(tx: DbOrTx): Promise<string> {
  const [r] = await tx.update(counters).set({ nextValue: sql`${counters.nextValue} + 1` }).where(eq(counters.name, 'purchase.ref'))
    .returning({ issued: sql<number>`${counters.nextValue} - 1` });
  if (!r) throw new Error('The purchase counter is missing');
  return formatPurchaseRef(Number(r.issued));
}

const consentItemKey = (purchaseId: string) => `purchase.consentToConfirm:${purchaseId}`;

/**
 * Final review P-M3: who is told to confirm a signed consent form — every active holder of purchase.request in the
 * purchase's branch except the uploader (confirmConsent's own rule: purchase.request there, a different person).
 */
async function consentConfirmers(tx: DbOrTx, branchId: string, uploaderId: string): Promise<string[]> {
  const rows = await tx.select({ id: staff.id, branchId: staff.branchId, role: staffRoles.role }).from(staff)
    .innerJoin(staffRoles, eq(staffRoles.staffId, staff.id))
    .where(and(eq(staff.active, true), inArray(staffRoles.role, [...rolesWith('purchase.request')])));
  const byStaff = new Map<string, { branchId: string | null; roles: Role[] }>();
  for (const r of rows) {
    const e = byStaff.get(r.id) ?? { branchId: r.branchId, roles: [] };
    e.roles.push(r.role);
    byStaff.set(r.id, e);
  }
  return [...byStaff].filter(([id, e]) => id !== uploaderId && can({ staffId: id, roles: e.roles, branchId: e.branchId ?? '', ip: null }, 'purchase.request', { branchId }))
    .map(([id]) => id);
}

/** P-M3: closes the consent items (one per person, or the fallback role item). */
async function closeConsentItems(tx: DbOrTx, purchaseId: string, by: string): Promise<void> {
  const key = consentItemKey(purchaseId);
  await tx.update(actionItems).set({ doneAt: sql`now()`, doneBy: by })
    .where(and(isNull(actionItems.doneAt), or(eq(actionItems.dedupeKey, key), sql`starts_with(${actionItems.dedupeKey}, ${`${key}:to:`})`)));
}

// ---------------------------------------------------------------------------------------------------------------- services

/**
 * purchase.request: starts a DRAFT purchase `{ customerId, source, appraisalId | loanId }` (ref PUR000001).
 * One transaction: the appraisal (fresh; becomes USED — one purchase per appraisal, DB) or the loan + its lot (locked;
 * not frozen, not pledged out; one live purchase per loan, DB) → today's figures (stored: they are what the customer
 * signs) → purchase row → consent-form outbox row (document_jobs PURCHASE_CONSENT) → audit. Refused without a FINAL
 * consent form (decision Q4 applied to it), while any purchase setting is unset, or when there is nothing to pay out.
 */
export async function startPurchase(db: DbOrTx, actor: Actor, input: unknown): Promise<{ purchaseId: string; ref: string }> {
  assertCan(actor, 'purchase.request');
  const v = parseInput(startSchema, input);
  return db.transaction(async (tx) => {
    const g = await sourceGold(tx, actor, v, true);
    const [cust] = await tx.select({ language: customers.preferredLanguage }).from(customers).where(eq(customers.id, g.customerId));
    if (!(await finalPurchaseTemplate(tx, 'PURCHASE_CONSENT', cust?.language ?? 'en'))) throw new ValidationError(NO_FINAL_PURCHASE_TEMPLATE_MESSAGE.PURCHASE_CONSENT);
    const today = todayIST();
    const w = await workQuote(tx, g, today);
    if (w.figures.netPayablePaise === 0n) throw new ValidationError(NOTHING_TO_PAY_OUT_MESSAGE);
    const ref = await nextPurchaseRef(tx);
    let row: PurchaseRow;
    try {
      [row] = await tx.insert(goldPurchases).values({
        ref, customerId: g.customerId, branchId: g.branchId, source: g.source, appraisalId: g.appraisalId, sourceLoanId: g.loanId, lotId: g.lotId, takeoverId: g.takeoverId,
        rateDate: w.valuation.rateDate, valuation: snapshotOf(w.valuation), goldValuePaise: w.valuation.metalValuePaise, deductionLines: w.figures.lines,
        deductionsPaise: w.figures.deductionsPaise, loanSettlementPaise: w.settlement?.totalPaise ?? w.takeover?.totalPaise ?? 0n, netPayablePaise: w.figures.netPayablePaise,
        shortfallPaise: w.figures.shortfallPaise, createdBy: actor.staffId,
      }).returning() as [PurchaseRow];
    } catch (e) {
      if (isUnique(e)) throw new ConflictError(g.loanId ? 'This loan’s gold already has a purchase in progress.' : g.takeoverId ? 'This takeover’s gold already has a purchase in progress.' : 'This appraisal already has a purchase in progress.');
      throw e;
    }
    if (g.appraisalId && g.appraisalVersion !== null) {
      await tx.update(appraisals).set({ status: 'USED', version: g.appraisalVersion + 1 }).where(eq(appraisals.id, g.appraisalId));
      await completeActionItemsByDedupeKey(tx, `appraisal.completed:${g.appraisalId}`, actor.staffId);
    }
    await tx.insert(documentJobs).values({ kind: 'PURCHASE_CONSENT', sourceType: 'gold_purchase', sourceId: row.id, loanId: g.loanId, customerId: g.customerId });
    if (g.appraisalId && g.appraisalVersion !== null) {
      await recordAudit(tx, {
        actorStaffId: actor.staffId, action: 'appraisal.used_by_purchase', entityType: 'appraisal', entityId: g.appraisalId,
        before: { status: 'COMPLETED' }, after: { status: 'USED', purchaseId: row.id, ref }, ip: actor.ip,
      });
    }
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'purchase.started', entityType: 'gold_purchase', entityId: row.id,
      after: {
        ref, source: g.source, appraisalId: g.appraisalId, loanId: g.loanId, lotId: g.lotId, takeoverId: g.takeoverId, rateDate: w.valuation.rateDate,
        goldValuePaise: w.valuation.metalValuePaise, deductionsPaise: w.figures.deductionsPaise, loanSettlementPaise: w.settlement?.totalPaise ?? w.takeover?.totalPaise ?? 0n,
        netPayablePaise: w.figures.netPayablePaise,
      },
      ip: actor.ip,
    });
    return { purchaseId: row.id, ref };
  });
}

const isUnique = (e: unknown): boolean => {
  for (let cur: unknown = e, i = 0; i < 5 && typeof cur === 'object' && cur !== null; i++) {
    if ((cur as { code?: unknown }).code === '23505') return true;
    cur = (cur as { cause?: unknown }).cause;
  }
  return false;
};

/**
 * purchase.request: the figures for `{ purchaseId }` today (read-only; refuses while purchase.deductions / purchase.shortfall are unset).
 * Also previews a purchase before it is started: `{ customerId, source, appraisalId | loanId }` (the same figures
 * startPurchase would store; a quote with a shortfall is shown, the start refuses it).
 */
export async function quotePurchase(db: DbOrTx, actor: Actor, input: unknown): Promise<PurchaseQuote> {
  assertCan(actor, 'purchase.request');
  const v = parseInput(quoteSchema, input);
  const today = todayIST();
  if ('purchaseId' in v) {
    const [p] = await db.select().from(goldPurchases).where(eq(goldPurchases.id, v.purchaseId));
    if (!p) throw new NotFoundError('This purchase was not found.');
    assertCan(actor, 'purchase.request', { branchId: p.branchId });
    if (p.status === 'COMPLETED' || p.status === 'CANCELLED') return storedQuote(p);
    const g: SourceGold = {
      source: p.source, customerId: p.customerId, branchId: p.branchId, appraisalId: p.appraisalId, appraisalVersion: null, loanId: p.sourceLoanId,
      lotId: p.lotId, takeoverId: p.takeoverId, jewels: await jewelsOf(db, { appraisalId: p.appraisalId, lotId: p.appraisalId ? null : p.lotId, notInLot: !!p.takeoverId }),
    };
    return (await workQuote(db, g, today)).quote;
  }
  const g = await sourceGold(db, actor, v, false);
  return (await workQuote(db, g, today)).quote;
}

/** Files accepted as the signed consent form: a photo (EXIF / GPS removed) or a scanned PDF, ≤ 10 MB. */
export const CONSENT_PHOTO_MIME_TYPES: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'application/pdf': 'pdf' };
export const CONSENT_PHOTO_MAX_BYTES = 10 * 1024 * 1024;
export const consentPhotoPrefix = (customerId: string, purchaseId: string) => `vault/customers/${customerId}/purchase-consents/${purchaseId}/`;

/**
 * purchase.request: stores the photo of the signed consent form as the customer's PURCHASE_CONSENT document (Stage 2
 * upload rules as the payout proof: type sniffed from the bytes, camera metadata incl. GPS removed, ≤ 10 MB). The object
 * is written first and deleted again if the row fails; `onStored` hands the key to a caller whose own transaction may
 * still fail (discardUncommittedProof). Then call recordConsent in the same transaction.
 */
export async function uploadConsentPhoto(
  db: DbOrTx, s3: S3, actor: Actor, input: { purchaseId: string; file: { bytes: Uint8Array; mime: string; name?: string | null } },
  hooks: { onStored?: (s3Key: string) => void } = {},
): Promise<{ documentId: string }> {
  assertCan(actor, 'purchase.request');
  if (!z.uuid().safeParse(input.purchaseId).success) throw new NotFoundError('This purchase was not found.');
  const notAllowed = 'Upload a photo (JPEG, PNG, WebP) or a PDF of the signed form.';
  if (!CONSENT_PHOTO_MIME_TYPES[input.file.mime]) throw new ValidationError(notAllowed, { file: notAllowed });
  if (input.file.bytes.byteLength === 0 || input.file.bytes.byteLength > CONSENT_PHOTO_MAX_BYTES) {
    throw new ValidationError('The file must be at most 10 MB.', { file: 'The file must be at most 10 MB' });
  }
  const mime = sniffDocumentMime(input.file.bytes);
  if (!mime || !CONSENT_PHOTO_MIME_TYPES[mime]) throw new ValidationError(`This file is not a photo or a PDF. ${notAllowed}`, { file: notAllowed });
  if (mime !== 'application/pdf' && checkPhotoSize(input.file.bytes, mime) !== 'ok') {
    throw new ValidationError('This photo is too large or cannot be read. Take it again.', { file: 'Take the photo again' });
  }
  const [p] = await db.select().from(goldPurchases).where(eq(goldPurchases.id, input.purchaseId));
  if (!p) throw new NotFoundError('This purchase was not found.');
  assertCan(actor, 'purchase.request', { branchId: p.branchId });
  if (p.status !== 'DRAFT' && p.status !== 'CONSENT_UPLOADED') throw new ConflictError('The consent form of this purchase can no longer be changed.');
  const documentId = randomUUID();
  const ext = CONSENT_PHOTO_MIME_TYPES[mime]!;
  const s3Key = `${consentPhotoPrefix(p.customerId, p.id)}${documentId}.${ext}`;
  const bytes = mime === 'application/pdf' ? input.file.bytes : stripPhotoMetadata(input.file.bytes, mime);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  await putObject(s3, filesBucket(), s3Key, bytes, mime);
  hooks.onStored?.(s3Key);
  try {
    await db.transaction(async (tx) => {
      await tx.insert(documents).values({
        id: documentId, customerId: p.customerId, loanId: p.sourceLoanId, type: 'PURCHASE_CONSENT', category: 'GOLD', s3Key, sha256, mime,
        sizeBytes: bytes.byteLength, originalName: input.file.name ? safeFileName(input.file.name, `signed-consent.${ext}`) : null, uploadedBy: actor.staffId,
      });
      await recordAudit(tx, {
        actorStaffId: actor.staffId, action: 'purchase.consent_photo_uploaded', entityType: 'document', entityId: documentId,
        after: { purchaseId: p.id, ref: p.ref, mime, sizeBytes: bytes.byteLength }, ip: actor.ip,
      });
    });
  } catch (e) {
    await deleteObjects(s3, filesBucket(), [s3Key]).catch(() => console.error('[purchase] orphan consent object could not be removed', { documentId }));
    throw e;
  }
  return { documentId };
}

/**
 * purchase.request: the signed consent photo `{ purchaseId, documentId }` (uploader recorded).
 * The document must be a PURCHASE_CONSENT the actor uploaded for this customer — never the generated (unsigned) form,
 * nor a photo another purchase uses. DRAFT → CONSENT_UPLOADED (a new photo may replace it until it is confirmed);
 * My-actions item purchase.consentToConfirm for every other holder of purchase.request in the branch (P-M3).
 */
export async function recordConsent(db: DbOrTx, actor: Actor, input: unknown): Promise<void> {
  assertCan(actor, 'purchase.request');
  const v = parseInput(consentSchema, input);
  await db.transaction(async (tx) => {
    const p = await lockPurchase(tx, v.purchaseId);
    assertCan(actor, 'purchase.request', { branchId: p.branchId });
    if (p.version !== v.expectedVersion) throw new StaleEditError();
    if (p.status !== 'DRAFT' && p.status !== 'CONSENT_UPLOADED') throw new ConflictError('The consent form of this purchase can no longer be changed.');
    const [d] = await tx.select({ type: documents.type, customerId: documents.customerId, uploadedBy: documents.uploadedBy }).from(documents).where(eq(documents.id, v.documentId));
    if (!d || d.type !== 'PURCHASE_CONSENT' || d.customerId !== p.customerId) throw new ValidationError('Upload the photo of the signed consent form for this purchase.', { file: 'Upload the signed form' });
    if (d.uploadedBy !== actor.staffId) throw new ValidationError('Record a photo you uploaded yourself.', { file: 'Upload the photo yourself' });
    const [generated] = await tx.select({ id: generatedDocuments.documentId }).from(generatedDocuments).where(eq(generatedDocuments.documentId, v.documentId));
    if (generated) throw new ValidationError('That is the printed form, not the photo of the signed form. Photograph the form after the customer signs it.', { file: 'Photograph the signed form' });
    const [other] = await tx.select({ id: goldPurchases.id }).from(goldPurchases).where(eq(goldPurchases.consentDocumentId, v.documentId));
    if (other && other.id !== p.id) throw new ValidationError('That photo belongs to another purchase.', { file: 'Upload this purchase’s signed form' });
    await tx.update(goldPurchases).set({
      consentDocumentId: v.documentId, consentUploadedBy: actor.staffId, consentUploadedAt: new Date(), status: 'CONSENT_UPLOADED', version: p.version + 1,
    }).where(eq(goldPurchases.id, p.id));
    // P-M3: a new photo replaces the old one — the earlier items close and the confirmers are told again.
    await closeConsentItems(tx, p.id, actor.staffId);
    const item = { kind: 'purchase.consentToConfirm', branchId: p.branchId, entityType: 'gold_purchase', entityId: p.id, href: `/purchases/${p.id}`, params: { ref: p.ref } };
    const confirmers = await consentConfirmers(tx, p.branchId, actor.staffId);
    if (confirmers.length === 0) {
      // Nobody else may confirm it yet: one OH item for the branch, so it is never lost.
      await createActionItem(tx, { ...item, assigneeRole: 'OH', dedupeKey: consentItemKey(p.id) });
    }
    for (const id of confirmers) await createActionItem(tx, { ...item, assigneeStaffId: id, dedupeKey: `${consentItemKey(p.id)}:to:${id}` });
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'purchase.consent_recorded', entityType: 'gold_purchase', entityId: p.id,
      before: { status: p.status, documentId: p.consentDocumentId }, after: { status: 'CONSENT_UPLOADED', documentId: v.documentId }, ip: actor.ip,
    });
  });
}

/**
 * purchase.request: a different person confirms the consent `{ purchaseId, expectedVersion }` (service + DB CHECK).
 * CONSENT_UPLOADED → CONSENT_CONFIRMED; the consent item closes.
 */
export async function confirmConsent(db: DbOrTx, actor: Actor, input: unknown): Promise<void> {
  assertCan(actor, 'purchase.request');
  const v = parseInput(confirmSchema, input);
  await db.transaction(async (tx) => {
    const p = await lockPurchase(tx, v.purchaseId);
    assertCan(actor, 'purchase.request', { branchId: p.branchId });
    if (p.version !== v.expectedVersion) throw new StaleEditError();
    if (p.status !== 'CONSENT_UPLOADED') throw new ConflictError(p.status === 'DRAFT' ? 'Upload the photo of the signed consent form first.' : 'The consent of this purchase is already confirmed.');
    assertDifferentPeople(p.consentUploadedBy, actor.staffId, 'upload the signed consent form and also confirm it');
    await tx.update(goldPurchases).set({ consentConfirmedBy: actor.staffId, consentConfirmedAt: new Date(), status: 'CONSENT_CONFIRMED', version: p.version + 1 })
      .where(eq(goldPurchases.id, p.id));
    await closeConsentItems(tx, p.id, actor.staffId);
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'purchase.consent_confirmed', entityType: 'gold_purchase', entityId: p.id,
      before: { status: p.status }, after: { status: 'CONSENT_CONFIRMED', documentId: p.consentDocumentId, uploadedBy: p.consentUploadedBy }, ip: actor.ip,
    });
  });
}

/**
 * purchase.request: raises GOLD_PURCHASE (amount = net payable) after re-quoting.
 * Today's figures must be the ones the customer signed (rate, deductions, loan to close, net); otherwise the purchase is
 * refused — cancel it and start again so the customer signs the new figures. Lock order: purchase → loan → lot → request.
 */
export async function submitPurchase(db: DbOrTx, actor: Actor, input: unknown): Promise<{ requestId: string; ref: string }> {
  assertCan(actor, 'purchase.request');
  const v = parseInput(submitSchema, input);
  return db.transaction(async (tx) => {
    const p = await lockPurchase(tx, v.purchaseId);
    assertCan(actor, 'purchase.request', { branchId: p.branchId });
    if (p.version !== v.expectedVersion) throw new StaleEditError();
    if (p.status !== 'CONSENT_CONFIRMED') {
      throw new ConflictError(p.status === 'SUBMITTED' || p.status === 'COMPLETED' ? 'This purchase is already sent for approval.' : 'A second person must confirm the signed consent form first.');
    }
    if (p.netPayablePaise === 0n) throw new ValidationError(NOTHING_TO_PAY_OUT_MESSAGE);
    if (p.sourceLoanId) {
      const [l] = await tx.select({ id: loans.id, status: loans.status }).from(loans).where(eq(loans.id, p.sourceLoanId)).for('update');
      if (!l || l.status !== 'OPEN') throw new ConflictError('The loan of this purchase is already closed. Cancel this purchase.');
      await assertNoPartReleaseInFlight(tx, l.id);
      assertLotBuyable(await lockLot(tx, p.lotId!));
    }
    if (p.takeoverId) assertTakeoverLotBuyable(await lockLot(tx, p.lotId!));
    const g: SourceGold = {
      source: p.source, customerId: p.customerId, branchId: p.branchId, appraisalId: p.appraisalId, appraisalVersion: null, loanId: p.sourceLoanId,
      lotId: p.lotId, takeoverId: p.takeoverId, jewels: await jewelsOf(tx, { appraisalId: p.appraisalId, lotId: p.appraisalId ? null : p.lotId, notInLot: !!p.takeoverId }),
    };
    const worked = await workQuote(tx, g, todayIST());
    const now = worked.quote;
    if (!sameFigures(p, now)) {
      throw new ValidationError(
        `Today’s figures are not the ones the customer signed (now: value ${formatINR(now.goldValuePaise)}, deductions ${formatINR(now.deductionsPaise)}, loan ${formatINR(now.loanSettlementPaise)}, net ${formatINR(now.netPayablePaise)}). Cancel this purchase and start again, so the customer signs the new figures.`,
      );
    }
    const r = await raiseRequest(tx, actor, {
      type: 'GOLD_PURCHASE', customerId: p.customerId, amountPaise: p.netPayablePaise.toString(), appraisalId: null, loanId: p.sourceLoanId,
      data: goldPurchaseRequestDataSchema.parse({ purchaseId: p.id, deductionAccounting: worked.accounting }),
    });
    await tx.update(goldPurchases).set({ requestId: r.requestId, status: 'SUBMITTED', version: p.version + 1 }).where(eq(goldPurchases.id, p.id));
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'purchase.submitted', entityType: 'gold_purchase', entityId: p.id,
      before: { status: p.status }, after: { status: 'SUBMITTED', requestId: r.requestId, requestRef: r.ref, netPayablePaise: p.netPayablePaise }, ip: actor.ip,
    });
    return { requestId: r.requestId, ref: r.ref };
  });
}

/**
 * purchase.request: cancels a purchase not yet completed `{ purchaseId, reason }`.
 * Before submit: anyone with purchase.request. After submit: once its request is rejected or closed — or, when the
 * request was sent back, its raiser cancels both here. A fresh appraisal is freed (USED → COMPLETED).
 */
export async function cancelPurchase(db: DbOrTx, actor: Actor, input: unknown): Promise<void> {
  assertCan(actor, 'purchase.request');
  const v = parseInput(cancelSchema, input);
  await db.transaction(async (tx) => {
    const p = await lockPurchase(tx, v.purchaseId);
    assertCan(actor, 'purchase.request', { branchId: p.branchId });
    if (p.version !== v.expectedVersion) throw new StaleEditError();
    if (p.status === 'COMPLETED' || p.status === 'CANCELLED') throw new ConflictError(`This purchase is already ${p.status === 'COMPLETED' ? 'completed' : 'cancelled'}.`);
    if (p.status === 'SUBMITTED') {
      const [r] = await tx.select({ id: requests.id, status: requests.status, raisedBy: requests.raisedBy, version: requests.version }).from(requests).where(eq(requests.id, p.requestId!));
      if (r?.status === 'RETURNED' && r.raisedBy === actor.staffId) {
        await cancelRequest(tx, actor, { requestId: r.id, expectedVersion: r.version, reason: v.reason });
      } else if (r?.status !== 'REJECTED' && r?.status !== 'CANCELLED') {
        throw new ConflictError(r?.status === 'RETURNED'
          ? 'Only the person who sent this purchase for approval can cancel it now.'
          : 'This purchase is waiting for its approval or payout. It can be cancelled after its request is rejected, or closed by an OH or MD on the Approvals screen.');
      }
    }
    await cancelPurchaseRow(tx, actor, p, v.reason);
  });
}

/** The purchase CANCELLED, a fresh appraisal freed (USED → COMPLETED), its consent item closed; audit last. */
async function cancelPurchaseRow(tx: DbOrTx, actor: Actor, p: PurchaseRow, reason: string): Promise<void> {
  // N-1 (H migration 0029): a DRAFT may be cancelled before any consent photo.
  await tx.update(goldPurchases).set({ status: 'CANCELLED', cancelledBy: actor.staffId, cancelledAt: new Date(), cancelReason: reason, version: p.version + 1 })
    .where(eq(goldPurchases.id, p.id));
  if (p.appraisalId) {
    const [a] = await tx.select({ status: appraisals.status, version: appraisals.version }).from(appraisals).where(eq(appraisals.id, p.appraisalId)).for('update');
    const partConverted = p.takeoverId
      ? (await tx.select({ id: jewels.id }).from(jewels).where(and(eq(jewels.appraisalId, p.appraisalId), sql`${jewels.goldLotId} IS NOT NULL`)).limit(1)).length > 0
      : false;
    if (a?.status === 'USED' && !partConverted) {
      await tx.update(appraisals).set({ status: 'COMPLETED', version: a.version + 1 }).where(eq(appraisals.id, p.appraisalId));
      await recordAudit(tx, {
        actorStaffId: actor.staffId, action: 'appraisal.freed_by_purchase', entityType: 'appraisal', entityId: p.appraisalId,
        before: { status: 'USED' }, after: { status: 'COMPLETED', purchaseId: p.id, ref: p.ref }, reason, ip: actor.ip,
      });
    }
  }
  await closeConsentItems(tx, p.id, actor.staffId); // P: the OH item and each named confirmer's item
  await recordAudit(tx, {
    actorStaffId: actor.staffId, action: 'purchase.cancelled', entityType: 'gold_purchase', entityId: p.id,
    before: { status: p.status }, after: { status: 'CANCELLED' }, reason, ip: actor.ip,
  });
}

const closeRequestSchema = z.object({ requestId: uuid('Pick a request'), expectedVersion: version, reason: z.string().trim().min(3).max(500) });

/**
 * Final review m-D4: an OH or MD closes an approved GOLD_PURCHASE request before its payout (workflow closeRequest) —
 * the purchase is cancelled and a fresh appraisal freed in the same transaction, so the loan's gold / the appraisal is
 * free for a new purchase. Lock order: request → purchase → appraisal → audit.
 */
export async function closePurchaseRequest(db: DbOrTx, actor: Actor, input: unknown): Promise<void> {
  assertCan(actor, 'requests.close');
  const v = parseInput(closeRequestSchema, input);
  await db.transaction(async (tx) => {
    const [r] = await tx.select({ id: requests.id, type: requests.type, data: requests.data }).from(requests).where(eq(requests.id, v.requestId)).for('update');
    if (!r || r.type !== 'GOLD_PURCHASE') throw new NotFoundError('This request was not found.');
    const d = goldPurchaseRequestDataSchema.parse(r.data);
    const p = await lockPurchase(tx, d.purchaseId);
    await closeRequest(tx, actor, { requestId: r.id, expectedVersion: v.expectedVersion, reason: v.reason });
    if (p.status !== 'COMPLETED' && p.status !== 'CANCELLED') await cancelPurchaseRow(tx, actor, p, v.reason);
  });
}

function toView(p: PurchaseRow): PurchaseView {
  return {
    id: p.id, ref: p.ref, status: p.status as PurchaseStatus, customerId: p.customerId, quote: storedQuote(p),
    consent: { documentId: p.consentDocumentId, uploadedBy: p.consentUploadedBy, confirmedBy: p.consentConfirmedBy },
    requestId: p.requestId, payoutId: p.payoutId, lotId: p.lotId,
  };
}

/** purchase.request / stock.view: one purchase. */
export async function getPurchase(db: DbOrTx, actor: Actor, purchaseId: string): Promise<PurchaseView | null> {
  if (!viewPermission(actor)) throw new ForbiddenError('You do not have access to gold purchases.');
  if (!z.uuid().safeParse(purchaseId).success) return null;
  const [p] = await db.select().from(goldPurchases).where(eq(goldPurchases.id, purchaseId));
  if (!p) return null;
  try {
    assertCanSee(actor, p.branchId);
  } catch {
    return null;
  }
  return toView(p);
}

/** purchase.request / stock.view: purchases, newest first. */
export async function listPurchases(db: DbOrTx, actor: Actor, query: { status?: string }): Promise<PurchaseView[]> {
  const perm = viewPermission(actor);
  if (!perm) throw new ForbiddenError('You do not have access to gold purchases.');
  const scope = branchScope(actor, perm);
  const status = z.enum(['DRAFT', 'CONSENT_UPLOADED', 'CONSENT_CONFIRMED', 'SUBMITTED', 'COMPLETED', 'CANCELLED']).optional().safeParse(query.status || undefined);
  const rows = await db.select().from(goldPurchases)
    .where(and(scope ? eq(goldPurchases.branchId, scope) : undefined, status.success && status.data ? eq(goldPurchases.status, status.data) : undefined))
    .orderBy(desc(goldPurchases.createdAt)).limit(500);
  return rows.map(toView);
}

/** The list screen's rows: the purchase views with the customer's CID and name (same scope as listPurchases). */
export async function listPurchaseRows(db: DbOrTx, actor: Actor, query: { status?: string }): Promise<(PurchaseView & { customerCid: string; customerName: string })[]> {
  const views = await listPurchases(db, actor, query);
  if (views.length === 0) return [];
  const names = await db.select({ id: customers.id, cid: customers.cid, name: customers.fullName }).from(customers)
    .where(inArray(customers.id, [...new Set(views.map((v) => v.customerId))]));
  const by = new Map(names.map((n) => [n.id, n]));
  return views.map((v) => ({ ...v, customerCid: by.get(v.customerId)?.cid ?? '', customerName: by.get(v.customerId)?.name ?? '' }));
}

/** The purchase a GOLD_PURCHASE request was raised for (the registry's returnedHref lands on /purchases?request=). */
export async function purchaseIdOfRequest(db: DbOrTx, actor: Actor, requestId: string): Promise<string | null> {
  if (!z.uuid().safeParse(requestId).success) return null;
  const [p] = await db.select({ id: goldPurchases.id }).from(goldPurchases).where(eq(goldPurchases.requestId, requestId));
  return p && (await getPurchase(db, actor, p.id)) ? p.id : null;
}

/** The purchase page: the stored figures plus who, what and where (names, the loan, the jewels, the request, the documents). */
export interface PurchaseDetail extends PurchaseView {
  version: number;
  branchId: string;
  customer: { cid: string; name: string };
  source: PurchaseSource;
  appraisalId: string | null;
  loan: { id: string; subHead: string } | null;
  lotNo: string | null;
  rateDate: string;
  jewels: { lineNo: number; description: string; category: string; grossMg: number; stoneMg: number; netMg: number; purityPpt: number }[];
  createdBy: string;
  createdByName: string;
  createdAt: Date;
  consentUploadedByName: string | null;
  consentConfirmedByName: string | null;
  consentUploadedAt: Date | null;
  consentConfirmedAt: Date | null;
  request: { id: string; ref: string; status: string; currentStep: string | null; raisedBy: string } | null;
  payout: { id: string; mode: string; status: string } | null;
  cancelReason: string | null;
  /** The generated consent form / purchase slip (documents rows), when the outbox has made them. */
  consentFormDocumentId: string | null;
  slipDocumentId: string | null;
}

export async function getPurchaseDetail(db: DbOrTx, actor: Actor, purchaseId: string): Promise<PurchaseDetail | null> {
  const view = await getPurchase(db, actor, purchaseId);
  if (!view) return null;
  const [p] = await db.select().from(goldPurchases).where(eq(goldPurchases.id, purchaseId));
  const r = await db.execute(sql`SELECT c.cid, c.full_name AS "name", s1.name AS "createdByName", s2.name AS "uploadedByName", s3.name AS "confirmedByName",
      l.sub_head AS "subHead", g.lot_no AS "lotNo"
    FROM gold_purchases p JOIN customers c ON c.id = p.customer_id JOIN staff s1 ON s1.id = p.created_by
    LEFT JOIN staff s2 ON s2.id = p.consent_uploaded_by LEFT JOIN staff s3 ON s3.id = p.consent_confirmed_by
    LEFT JOIN loans l ON l.id = p.source_loan_id LEFT JOIN gold_lots g ON g.id = p.lot_id WHERE p.id = ${purchaseId}`);
  const x = r.rows[0] as { cid: string; name: string; createdByName: string; uploadedByName: string | null; confirmedByName: string | null; subHead: string | null; lotNo: string | null };
  const bought = await jewelsOf(db, { appraisalId: p!.appraisalId, lotId: p!.appraisalId ? null : p!.lotId });
  const [req] = p!.requestId ? await db.select({ id: requests.id, ref: requests.ref, status: requests.status, currentStep: requests.currentStep, raisedBy: requests.raisedBy })
    .from(requests).where(eq(requests.id, p!.requestId)) : [];
  const [pay] = p!.requestId ? await db.select({ id: payouts.id, mode: payouts.mode, status: payouts.status }).from(payouts)
    .where(eq(payouts.requestId, p!.requestId)).orderBy(desc(payouts.createdAt)).limit(1) : [];
  const gen = await db.select({ kind: generatedDocuments.kind, documentId: generatedDocuments.documentId }).from(generatedDocuments)
    .where(and(eq(generatedDocuments.sourceType, 'gold_purchase'), eq(generatedDocuments.sourceId, purchaseId)));
  return {
    ...view, version: p!.version, branchId: p!.branchId, customer: { cid: x.cid, name: x.name }, source: p!.source, appraisalId: p!.appraisalId,
    loan: p!.sourceLoanId ? { id: p!.sourceLoanId, subHead: x.subHead ?? '' } : null, lotNo: x.lotNo, rateDate: p!.rateDate,
    jewels: bought.map(({ id: _id, photoKeys: _k, ...j }) => j),
    createdBy: p!.createdBy, createdByName: x.createdByName, createdAt: p!.createdAt, consentUploadedByName: x.uploadedByName, consentConfirmedByName: x.confirmedByName,
    consentUploadedAt: p!.consentUploadedAt, consentConfirmedAt: p!.consentConfirmedAt,
    request: req ? { ...req, currentStep: req.currentStep ?? null } : null, payout: pay ?? null, cancelReason: p!.cancelReason,
    consentFormDocumentId: gen.find((g) => g.kind === 'PURCHASE_CONSENT')?.documentId ?? null,
    slipDocumentId: gen.find((g) => g.kind === 'PURCHASE_SLIP')?.documentId ?? null,
  };
}

/** The customer of a new purchase, by uuid or CID (normaliseCidInput), within the actor's purchase.request branch scope. */
export async function findPurchaseCustomer(db: DbOrTx, actor: Actor, idOrCid: string): Promise<{ id: string; cid: string; fullName: string; branchName: string }> {
  assertCan(actor, 'purchase.request');
  const scope = branchScope(actor, 'purchase.request');
  const key = idOrCid.trim();
  const byId = z.uuid().safeParse(key).success;
  const cid = byId ? null : normaliseCidInput(key);
  if (!byId && !cid) throw new ValidationError('Enter the customer’s CID, like CID0187.', { cid: 'Enter a CID like CID0187' });
  const [c] = await db.select({ id: customers.id, cid: customers.cid, fullName: customers.fullName, branchName: branches.name }).from(customers)
    .innerJoin(branches, eq(branches.id, customers.branchId))
    .where(and(cid ? eq(customers.cid, cid) : eq(customers.id, key), scope ? eq(customers.branchId, scope) : undefined));
  if (!c) throw new NotFoundError('No customer with this CID in your branch. Check the number.');
  return c;
}

/** What the new-purchase screen offers for a customer: completed appraisals not yet used, and open gold loans with their gold in custody. */
export async function purchaseSources(db: DbOrTx, actor: Actor, customerId: string): Promise<{
  appraisals: { id: string; completedAt: Date | null; totalNetMg: number | null; jewels: number }[];
  loans: { id: string; subHead: string; lotNo: string | null; lotStatus: string | null; frozen: boolean }[];
}> {
  assertCan(actor, 'purchase.request');
  if (!z.uuid().safeParse(customerId).success) throw new NotFoundError('This customer was not found.');
  const scope = branchScope(actor, 'purchase.request');
  const [c] = await db.select({ id: customers.id }).from(customers).where(and(eq(customers.id, customerId), scope ? eq(customers.branchId, scope) : undefined));
  if (!c) throw new NotFoundError('This customer was not found.');
  const ap = await db.execute(sql`SELECT a.id, a.completed_at AS "completedAt", a.total_net_mg AS "totalNetMg", (SELECT count(*)::int FROM jewels j WHERE j.appraisal_id = a.id) AS jewels
    FROM appraisals a WHERE a.customer_id = ${customerId} AND a.status = 'COMPLETED' ORDER BY a.completed_at DESC NULLS LAST LIMIT 20`);
  const ln = await db.execute(sql`SELECT l.id, l.sub_head AS "subHead", g.lot_no AS "lotNo", g.status AS "lotStatus", coalesce(g.frozen, false) AS frozen
    FROM loans l LEFT JOIN gold_lots g ON g.id = l.gold_lot_id WHERE l.customer_id = ${customerId} AND l.type = 'GOLD' AND l.status = 'OPEN' ORDER BY l.sub_head`);
  return {
    appraisals: (ap.rows as { id: string; completedAt: Date | null; totalNetMg: number | null; jewels: number }[]).map((a) => ({ ...a, completedAt: a.completedAt ? new Date(a.completedAt) : null })),
    loans: ln.rows as { id: string; subHead: string; lotNo: string | null; lotStatus: string | null; frozen: boolean }[],
  };
}

// ---------------------------------------------------------------------------------------------------------------- payout + completion

async function purchaseOfRequest(tx: DbOrTx, r: RequestRecord, lock: boolean): Promise<PurchaseRow> {
  const d = goldPurchaseRequestDataSchema.safeParse(r.data);
  if (!d.success) throw new ValidationError('This request’s details could not be read.');
  const p = lock ? await lockPurchase(tx, d.data.purchaseId) : (await tx.select().from(goldPurchases).where(eq(goldPurchases.id, d.data.purchaseId)))[0];
  if (!p || p.requestId !== r.id || p.customerId !== r.customerId) throw new ValidationError('This request does not match its purchase.');
  if (p.status !== 'SUBMITTED') throw new ConflictError(p.status === 'COMPLETED' ? 'This purchase is already completed.' : 'This purchase is not waiting for its payout.');
  if (r.amountPaise === null || r.amountPaise !== p.netPayablePaise) throw new ValidationError('The request amount is not the purchase’s net payable.');
  return p;
}

/**
 * Open question D-8 (reported): the loan's closing amount grows with interest between approval and payout. The approved
 * net is what the customer signed for, so a purchase whose loan no longer settles for the approved amount is refused
 * (no rule decides who would bear the difference) — close the request and start a new purchase.
 */
/** Stage 5: a takeover's receivable does not grow, but a payment correction may move it: the signed amount must still clear it. */
async function assertTakeoverSettlementUnchanged(tx: DbOrTx, p: PurchaseRow): Promise<TakeoverSaleSettlement | null> {
  if (!p.takeoverId) return null;
  const s = await takeoverSaleSettlementOn(tx, p.takeoverId);
  if (s.totalPaise !== p.loanSettlementPaise) {
    throw new ValidationError(`Takeover ${s.ref} now has ${formatINR(s.totalPaise)} to clear, not the ${formatINR(p.loanSettlementPaise)} the customer signed for and the MD approved, so this purchase cannot be paid out. An OH or MD must close this request on the Approvals screen; then start a new purchase.`);
  }
  return s;
}

async function assertSettlementUnchanged(tx: DbOrTx, p: PurchaseRow, asOf: string): Promise<LoanSettlement | null> {
  if (!p.sourceLoanId) return null;
  const s = await loanSettlementOn(tx, p.sourceLoanId, asOf);
  if (s.totalPaise !== p.loanSettlementPaise) {
    throw new ValidationError(
      `The amount to close loan ${s.subHead} is ${formatINR(s.totalPaise)} today, not the ${formatINR(p.loanSettlementPaise)} the customer signed for and the MD approved, so this purchase cannot be paid out. An OH or MD must close this request on the Approvals screen; then start a new purchase.`,
    );
  }
  return s;
}

/** preparePayout for a GOLD_PURCHASE: the net payable. */
export async function purchasePayoutTerms(tx: Tx, _actor: Actor, request: RequestRecord): Promise<PayoutTerms> {
  const p = await purchaseOfRequest(tx, request, false);
  await assertSameJewels(tx, p);
  const s = await assertSettlementUnchanged(tx, p, todayIST());
  const tk = await assertTakeoverSettlementUnchanged(tx, p);
  await assertRateStillGood(tx, p, todayIST());
  return { amountPaise: p.netPayablePaise, loanId: null, concernId: s?.concernId ?? tk?.concernId ?? null };
}

/** Interest and penal already receivable on the loan (the ledger's DR − CR on those accounts for the loan). */
async function receivableSoFar(tx: DbOrTx, loanId: string): Promise<{ interestPaise: bigint; penalPaise: bigint }> {
  const rows = await tx.select({
    kind: ledgerAccounts.kind,
    net: sql<string>`coalesce(sum(CASE WHEN ${ledgerEntries.side} = 'DR' THEN ${ledgerEntries.amountPaise} ELSE -${ledgerEntries.amountPaise} END), 0)::text`,
  }).from(ledgerEntries).innerJoin(ledgerAccounts, eq(ledgerAccounts.id, ledgerEntries.accountId))
    .where(and(eq(ledgerEntries.loanId, loanId), inArray(ledgerAccounts.kind, ['INTEREST_RECEIVABLE', 'PENAL_RECEIVABLE'])))
    .groupBy(ledgerAccounts.kind);
  const of = (k: string) => BigInt(rows.find((r) => r.kind === k)?.net ?? '0');
  return { interestPaise: of('INTEREST_RECEIVABLE'), penalPaise: of('PENAL_RECEIVABLE') };
}

/**
 * checkPayout of a GOLD_PURCHASE payout: the source loan closed (C's closeLoanInTx, reason PURCHASE), Stage 4 TO_STOCK
 * lot change (owner STOCK, status FOR_SALE — no physical move), posting, purchase COMPLETED, purchase slip outbox.
 *
 * Order (lock order AM-6: payout → request [checkPayout] → purchase → loan → lot → … → audit last):
 *  LOAN_LOT: loan + lot locked; the settlement today must be the approved one (D-8); interest / penal recognised as the
 *  difference to what is receivable (3a M-7, A's postInterestRecognition) — before this posting; ADJUSTMENT_IN
 *  PURCHASE_SETTLEMENT with the engine's split (AM-5; correctionInterest null).
 *  FRESH: a new lot (owner STOCK, status FOR_SALE) at the branch counter held by the appraiser of record, its INTAKE
 *  custody event (Stage 4 kernel), the jewels put in it.
 *  Then: GOLD_PURCHASE posting → TO_STOCK lot change (+ the lot's owner / status for a loan lot) → closeLoanInTx (C) →
 *  purchase COMPLETED → customer event GOLD_SOLD → purchase-slip outbox row → audit.
 */
export async function completePurchase(tx: Tx, actor: Actor, input: PayoutCompletionInput): Promise<PayoutCompletion> {
  const { payout: pay, request: r, businessDate } = input;
  if (!isIsoDate(businessDate)) throw new ValidationError('Completion needs a business date (YYYY-MM-DD).');
  if (r.type !== 'GOLD_PURCHASE' || pay.purpose !== 'GOLD_PURCHASE' || pay.requestId !== r.id) throw new ValidationError('This payout is not the payout of this gold purchase.');
  const p = await purchaseOfRequest(tx, r, true);
  if (pay.amountPaise !== p.netPayablePaise || pay.customerId !== p.customerId) {
    throw new ValidationError('The payout amount does not match the approved purchase. Cancel the payout and prepare it again.');
  }
  const [b] = await tx.select({ code: branches.code }).from(branches).where(eq(branches.id, p.branchId));
  const [src] = await tx.select({ code: ledgerAccounts.code }).from(ledgerAccounts).where(eq(ledgerAccounts.id, pay.sourceAccountId));
  if (!b || !src) throw new ValidationError('The branch or the payout’s source account was not found.');
  // Final review m-D1: the booking of the deductions as it was when the purchase was submitted (the setting may change).
  const snap = goldPurchaseRequestDataSchema.safeParse(r.data);
  const accounting = snap.success && snap.data.deductionAccounting ? snap.data.deductionAccounting : await getRequiredSetting(tx, 'purchase.deductionAccounting');
  await assertRateStillGood(tx, p, businessDate);

  let lotId: string;
  let lotBefore: { ownerKind: GoldLotOwnerKind; status: 'UNDER_LOAN' | 'IN_TRANSIT' | 'PLEDGED_OUT' | 'FOR_SALE' | 'RELEASED' };
  let settlement: LoanSettlement | null = null;
  let takeover: TakeoverSaleSettlement | null = null;
  let takeoverJewelIds: string[] = [];
  let adjustmentEventId: string | null = null;
  if (p.takeoverId) {
    // Stage 5: the takeover's lot (owner TAKEOVER) — its re-appraisal's jewels go into it, then it goes to stock.
    if (!takeoverSaleCompleter) throw new Error('The takeovers module is not loaded (registerTakeoverSaleCompleter)');
    const [t] = await tx.select().from(takeovers).where(eq(takeovers.id, p.takeoverId)).for('update');
    if (!t || !['COLLECTED', 'REAPPRAISED', 'CONVERTING'].includes(t.status) || t.goldLotId !== p.lotId) {
      throw new ConflictError('This takeover is no longer waiting for its gold to be converted, so its gold cannot be bought now. Cancel this payout; an OH or MD can then close the request.');
    }
    const lot = await lockLot(tx, t.goldLotId!);
    assertTakeoverLotBuyable(lot);
    const [a] = await tx.select({ status: appraisals.status }).from(appraisals).where(eq(appraisals.id, p.appraisalId!)).for('update');
    if (a?.status !== 'USED') throw new ValidationError('The re-appraisal of this purchase is not held for it.');
    const bought = await jewelsOf(tx, { appraisalId: p.appraisalId, lotId: null, notInLot: true });
    if (bought.length === 0) throw new ConflictError('The jewels of this purchase are already in a gold lot.');
    takeoverJewelIds = bought.map((j) => j.id);
    takeover = (await assertTakeoverSettlementUnchanged(tx, p))!;
    lotId = lot.id;
    lotBefore = { ownerKind: lot.ownerKind, status: lot.status };
    await tx.update(jewels).set({ goldLotId: lot.id }).where(inArray(jewels.id, takeoverJewelIds));
  } else if (p.sourceLoanId) {
    const [l] = await tx.select({ id: loans.id, status: loans.status, lotId: loans.goldLotId, subHead: loans.subHead }).from(loans).where(eq(loans.id, p.sourceLoanId)).for('update');
    if (!l || l.status !== 'OPEN') throw new ConflictError('The loan of this purchase is already closed, so its gold cannot be bought now. Cancel this payout; an OH or MD can then close the request.');
    const lot = await lockLot(tx, l.lotId!);
    if (lot.id !== p.lotId) throw new ValidationError('The loan’s gold lot is not the one this purchase bought.');
    assertLotBuyable(lot);
    await assertSameJewels(tx, p);
    lotId = lot.id;
    lotBefore = { ownerKind: lot.ownerKind, status: lot.status };
    settlement = (await assertSettlementUnchanged(tx, p, businessDate))!;
    await ensureServicingAccounts(tx, { concernId: settlement.concernId, concernCode: settlement.concernCode, loanType: 'GOLD' });
    // 3a M-7 / AM-17: recognise the difference between the engine's due and what is receivable, before this event's posting.
    const so = await receivableSoFar(tx, p.sourceLoanId);
    const recogniseInterest = interestToRecognise(settlement.interestPaise, so.interestPaise);
    const recognisePenal = interestToRecognise(settlement.penalPaise, so.penalPaise);
    if (recogniseInterest !== 0n || recognisePenal !== 0n) {
      const drafts = postInterestRecognition({
        loanId: p.sourceLoanId, subHead: l.subHead, concernId: settlement.concernId, concernCode: settlement.concernCode, loanType: 'GOLD',
        branchId: p.branchId, businessDate, interestPaise: recogniseInterest, penalPaise: recognisePenal, source: { type: 'gold_purchase', id: p.id },
      });
      for (const d of drafts) await post(tx, actor, d);
    }
    const [last] = await tx.select({ seq: loanEvents.seq }).from(loanEvents).where(eq(loanEvents.loanId, p.sourceLoanId)).orderBy(desc(loanEvents.seq)).limit(1);
    const payload = adjustmentInPayloadSchema.parse({
      reason: 'PURCHASE_SETTLEMENT', requestId: r.id, creditEntryId: null, purchaseId: p.id, correctionInterest: null,
      split: { interestPaise: settlement.interestPaise.toString(), penalPaise: settlement.penalPaise.toString(), principalPaise: settlement.principalPaise.toString() },
    });
    const cols = eventColumnsFor('ADJUSTMENT_IN', payload);
    const [ev] = await tx.insert(loanEvents).values({
      loanId: p.sourceLoanId, seq: (last?.seq ?? 0) + 1, kind: 'ADJUSTMENT_IN', eventDate: businessDate, principalPaise: cols.principalPaise,
      interestPaise: cols.interestPaise, payload, createdBy: actor.staffId,
    }).returning({ id: loanEvents.id });
    adjustmentEventId = ev!.id;
  } else {
    const [a] = await tx.select().from(appraisals).where(eq(appraisals.id, p.appraisalId!)).for('update');
    if (!a || a.status !== 'USED' || !a.appraiserStaffId) throw new ValidationError('The appraisal of this purchase is not a completed appraisal held for it.');
    const bought = await jewelsOf(tx, { appraisalId: a.id, lotId: null });
    if (bought.length === 0) throw new ValidationError('The appraisal has no jewels.');
    const photos = [...input.referencePhotoKeys].length ? [...input.referencePhotoKeys] : bought.flatMap((j) => j.photoKeys);
    if (photos.length === 0) throw new ValidationError('The jewels have no photos, so the gold cannot be taken into stock. Photograph them on the appraisal first.');
    const gross = bought.reduce((s, j) => s + j.grossMg, 0);
    const net = bought.reduce((s, j) => s + j.netMg, 0);
    const counter = await ensureCounterLocation(tx, p.branchId);
    const [lot] = await tx.insert(goldLots).values({
      lotNo: await nextGoldLotNo(tx), ownerKind: 'STOCK', customerId: p.customerId, branchId: p.branchId, status: 'FOR_SALE', referenceGrossMg: gross,
      referenceNetMg: net, referencePhotoKeys: photos, location: 'COUNTER', locationId: counter.id, holderStaffId: a.appraiserStaffId, createdBy: actor.staffId,
    }).returning({ id: goldLots.id });
    lotId = lot!.id;
    lotBefore = { ownerKind: 'STOCK', status: 'FOR_SALE' };
    await recordIntakeInTx(tx, actor, { lotId, holderStaffId: a.appraiserStaffId, photoKeys: photos });
    await tx.update(jewels).set({ goldLotId: lotId }).where(eq(jewels.appraisalId, a.id));
    await createActionItem(tx, {
      kind: 'custody.toLocker', assigneeStaffId: a.appraiserStaffId, branchId: p.branchId, entityType: 'gold_lot', entityId: lotId,
      href: `/custody/lots/${lotId}`, params: { lotNo: (await tx.select({ n: goldLots.lotNo }).from(goldLots).where(eq(goldLots.id, lotId)))[0]!.n },
      dedupeKey: `custody.toLocker:${lotId}`,
    });
  }

  // The posting (stock at cost per purchase.deductionAccounting; the loan's buckets; the payout's source).
  const stock = await ensureStockGoldAccount(tx, p.branchId);
  void stock;
  const owner = settlement ?? takeover;
  if (accounting === 'FEE_INCOME' && p.deductionsPaise > 0n && owner) {
    await ensureAccount(tx, {
      code: `FEE_INCOME:${owner.concernCode}:GOLD`, name: `${owner.concernCode} gold — fee income`, type: 'INCOME', kind: 'FEE_INCOME',
      concernId: owner.concernId, loanType: 'GOLD',
    });
  }
  const posted = await post(tx, actor, postGoldPurchase({
    purchaseId: p.id, purchaseRef: p.ref, branchId: p.branchId, branchCode: b.code, concernId: owner?.concernId ?? null,
    concernCode: owner?.concernCode ?? null, businessDate, goldValuePaise: p.goldValuePaise, deductionsPaise: p.deductionsPaise, deductionAccounting: accounting,
    settlement: {
      loanId: p.sourceLoanId, principalPaise: settlement?.principalPaise ?? 0n, interestPaise: settlement?.interestPaise ?? 0n, penalPaise: settlement?.penalPaise ?? 0n,
    },
    netPayablePaise: p.netPayablePaise, shortfallPaise: p.shortfallPaise, payoutSourceAccountCode: src.code,
    takeover: takeover ? { takeoverId: takeover.takeoverId, receivablePaise: takeover.totalPaise } : null,
  }));

  // Stage 4: the gold becomes MMGC's stock (no physical move — it stays where its custody chain says).
  const [change] = await tx.insert(goldLotChanges).values({
    lotId, kind: 'TO_STOCK', ownerKindBefore: lotBefore.ownerKind, ownerKindAfter: 'STOCK', statusBefore: lotBefore.status, statusAfter: 'FOR_SALE',
    loanFromId: p.sourceLoanId, requestId: r.id, recordedBy: actor.staffId,
    reason: p.sourceLoanId ? `Bought from the customer by purchase ${p.ref}; loan settled`
      : takeover ? `Takeover ${takeover.ref}'s gold bought from the customer by purchase ${p.ref}` : `Fresh gold bought from the customer by purchase ${p.ref}`,
  }).returning({ id: goldLotChanges.id });
  if (p.sourceLoanId || takeover) await tx.update(goldLots).set({ ownerKind: 'STOCK', status: 'FOR_SALE', version: sql`${goldLots.version} + 1` }).where(eq(goldLots.id, lotId));

  if (p.sourceLoanId) {
    await closeLoanInTx(tx, actor, {
      loanId: p.sourceLoanId, asOf: businessDate, reason: 'PURCHASE', closingRules: 'APPLY', adjustmentEventIds: [adjustmentEventId!], paymentIds: [], requestId: r.id,
    });
    // Final review m-D2: the purchase's posting must leave the closed loan's books at exactly 0 (as a closure's must).
    await assertBooksClear(tx, { id: p.sourceLoanId, subHead: settlement!.subHead, concernCode: settlement!.concernCode, type: 'GOLD' });
  }
  await tx.update(goldPurchases).set({ status: 'COMPLETED', payoutId: pay.id, lotId, lotChangeId: change!.id, version: p.version + 1 }).where(eq(goldPurchases.id, p.id));
  if (takeover) {
    await takeoverSaleCompleter!(tx, actor, {
      takeoverId: takeover.takeoverId, purchaseId: p.id, preparedBy: p.createdBy, appraisalId: p.appraisalId!,
      jewelIds: takeoverJewelIds, receivablePaise: takeover.totalPaise,
      lotChangeId: change!.id, ledgerTransactionId: posted.transactionId,
    });
  }
  await tx.insert(customerEvents).values({
    customerId: p.customerId, kind: 'GOLD_SOLD', actorStaffId: actor.staffId, entityType: 'gold_purchase', entityId: p.id,
    summary: toAuditJson({ ref: p.ref, netPayablePaise: p.netPayablePaise, loanId: p.sourceLoanId, mode: pay.mode }) as Record<string, unknown>,
  });
  await tx.insert(documentJobs).values({ kind: 'PURCHASE_SLIP', sourceType: 'gold_purchase', sourceId: p.id, loanId: p.sourceLoanId, customerId: p.customerId });
  await recordAudit(tx, {
    actorStaffId: actor.staffId, action: 'purchase.completed', entityType: 'gold_purchase', entityId: p.id,
    before: { status: 'SUBMITTED' },
    after: {
      status: 'COMPLETED', ref: p.ref, payoutId: pay.id, lotId, lotChangeId: change!.id, ledgerTransactionId: posted.transactionId, loanId: p.sourceLoanId,
      adjustmentEventId, netPayablePaise: p.netPayablePaise, businessDate,
    },
    ip: actor.ip,
  });
  return { kind: 'PURCHASE_COMPLETED', purchaseId: p.id, purchaseRef: p.ref, loanId: p.sourceLoanId, ledgerTransactionId: posted.transactionId, lotId };
}

// ---------------------------------------------------------------------------------------------------------------- documents (outbox)

/**
 * The render input of a purchase document from the stored purchase (never today's figures). For A's outbox runner
 * (document_jobs kinds PURCHASE_CONSENT / PURCHASE_SLIP, source 'gold_purchase') and the action's after-commit run.
 */
export async function purchaseDocumentData(db: DbOrTx, purchaseId: string, kind: 'PURCHASE_CONSENT' | 'PURCHASE_SLIP'): Promise<{ data: PurchaseConsentData; language: 'en' | 'ta'; customerId: string; loanId: string | null; createdBy: string; branchId: string }> {
  const [p] = await db.select().from(goldPurchases).where(eq(goldPurchases.id, purchaseId));
  if (!p) throw new NotFoundError('This purchase was not found.');
  const [c] = await db.select({ name: customers.fullName, cid: customers.cid, language: customers.preferredLanguage }).from(customers).where(eq(customers.id, p.customerId));
  const [b] = await db.select({ name: branches.name }).from(branches).where(eq(branches.id, p.branchId));
  const v = appraisalValuationSchema.parse(p.valuation);
  const lines = purchaseDeductionLinesSchema.parse(p.deductionLines);
  const bought = await jewelsOf(db, { appraisalId: p.appraisalId, lotId: p.appraisalId ? null : p.lotId });
  const [loan] = p.sourceLoanId ? await db.select({ subHead: loans.subHead }).from(loans).where(eq(loans.id, p.sourceLoanId)) : [];
  const [pay] = kind === 'PURCHASE_SLIP' && p.payoutId ? await db.select({ mode: payouts.mode, reference: payouts.reference }).from(payouts).where(eq(payouts.id, p.payoutId)) : [];
  if (kind === 'PURCHASE_SLIP' && p.status !== 'COMPLETED') throw new ConflictError('The purchase slip is made once the purchase is completed.');
  // Final review m-D3: the slip is dated the day the purchase was paid out (its GOLD_PURCHASE posting), not started.
  const [paid] = kind === 'PURCHASE_SLIP'
    ? await db.select({ businessDate: ledgerTransactions.businessDate }).from(ledgerTransactions)
      .where(and(eq(ledgerTransactions.kind, 'GOLD_PURCHASE'), eq(ledgerTransactions.sourceId, p.id))).limit(1)
    : [];
  const data: PurchaseConsentData = {
    kind, source: { type: 'gold_purchase', id: p.id }, branchName: b?.name ?? '', customer: { name: c?.name ?? '', cid: c?.cid ?? '' }, purchaseRef: p.ref,
    purchaseDate: paid?.businessDate ?? new Date(p.createdAt.getTime() + 330 * 60_000).toISOString().slice(0, 10),
    jewels: bought.map(({ id: _id, photoKeys: _k, ...j }) => j),
    totalNetMg: v.totalNetMg, rateDate: v.rateDate,
    rates: v.byPurity.map((x) => ({ purityPpt: x.purityPpt, netMg: x.netMg, ratePaisePerGram: BigInt(x.ratePaisePerGram), valuePaise: BigInt(x.valuePaise) })),
    metalValuePaise: p.goldValuePaise,
    deductions: lines.map((l) => ({ code: l.code, label: PURCHASE_DEDUCTION_LABELS[l.code], bps: l.kind === 'FIXED' ? null : l.bps, amountPaise: BigInt(l.amountPaise) })),
    deductionsPaise: p.deductionsPaise, loan: loan ? { subHead: loan.subHead, settlementPaise: p.loanSettlementPaise } : null,
    netPayablePaise: p.netPayablePaise, shortfallPaise: p.shortfallPaise, payout: pay ? { mode: pay.mode, reference: pay.reference } : null,
  };
  return { data, language: c?.language ?? 'en', customerId: p.customerId, loanId: p.sourceLoanId, createdBy: p.createdBy, branchId: p.branchId };
}

/**
 * Generates one purchase document job (document_jobs row `jobId`, kind PURCHASE_CONSENT / PURCHASE_SLIP): renders from
 * the stored purchase with the latest FINAL template (customer's language, else English), stores it (storeGeneratedPdf,
 * source gold_purchase), marks the job done. Idempotent: a done job returns its document. A's runDocumentJobs calls
 * this for these kinds (H wiring); the purchase actions also run it after commit (redoable, best effort).
 * `actor` null = the system: the document is filed under the purchase's creator.
 */
export async function generatePurchaseDocument(db: Db, jobId: string, actor: Actor | null): Promise<{ documentId: string }> {
  const [job] = await db.select().from(documentJobs).where(eq(documentJobs.id, jobId));
  if (!job || job.sourceType !== 'gold_purchase' || (job.kind !== 'PURCHASE_CONSENT' && job.kind !== 'PURCHASE_SLIP')) throw new NotFoundError('This document job was not found.');
  if (job.doneAt && job.documentId) return { documentId: job.documentId };
  const kind = job.kind;
  const d = await purchaseDocumentData(db, job.sourceId, kind);
  const template = await finalPurchaseTemplate(db, kind, d.language);
  if (!template) throw new ValidationError(NO_FINAL_PURCHASE_TEMPLATE_MESSAGE[kind]);
  const bytes = await renderPurchaseConsent(d.data, template, { language: template.language, draft: false, branding: await loadBranding(db) });
  // A system run files a fresh-gold document under the purchase's creator (storeGeneratedPdf needs a person when there is no loan).
  const filedBy: Actor | null = actor ?? (d.loanId ? null : { staffId: d.createdBy, roles: [], branchId: d.branchId, ip: null });
  // Storage first, outside the transaction (I6: no S3 while a lock or the audit chain is held); a lost race leaves an
  // unreferenced object (the Stage 10 orphan sweep), never a row without its file.
  const stored = await putGeneratedPdf({
    customerId: d.customerId, loanId: d.loanId, kind, bytes, templateVersionId: template.id, isDraft: false, dataSha256: renderDataSha256(d.data),
    source: { type: 'gold_purchase', id: job.sourceId },
  });
  return db.transaction(async (tx) => {
    const [cur] = await tx.select().from(documentJobs).where(eq(documentJobs.id, jobId)).for('update');
    if (cur?.doneAt && cur.documentId) return { documentId: cur.documentId };
    const { documentId } = await recordGeneratedPdf(tx, filedBy, stored);
    await tx.update(documentJobs).set({ doneAt: new Date(), documentId, attempts: sql`${documentJobs.attempts} + 1` }).where(eq(documentJobs.id, jobId));
    return { documentId };
  });
}

/** The pending document job of a purchase (kind), for the after-commit run of an action. */
export async function purchaseDocumentJobId(db: DbOrTx, purchaseId: string, kind: 'PURCHASE_CONSENT' | 'PURCHASE_SLIP'): Promise<string | null> {
  const [j] = await db.select({ id: documentJobs.id }).from(documentJobs)
    .where(and(eq(documentJobs.kind, kind), eq(documentJobs.sourceType, 'gold_purchase'), eq(documentJobs.sourceId, purchaseId), isNull(documentJobs.doneAt)));
  return j?.id ?? null;
}
