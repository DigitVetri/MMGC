// Stage 5 contracts → owner: track C. Conversion (spec §4.7): to loan (bookTakeoverLoanInTx), to sale (3b purchase, source TAKEOVER_LOT), part loan + part sale; the last closes money at risk.
// Bodies are the track's; the signatures are the contract (s5-contracts-report.md appendix). Mutations validate `input`
// with parseInput and the domain schemas; I6 (gatedAction) at the web layer; audit row last.
import {
  actionItems, and, appraisals, desc, eq, goldLots, isNull, jewels, moneyAtRisk, schemes, schemeVersions, sql, takeoverConversions, takeovers, type DbOrTx, type Tx,
} from '@mmgc/db';
import {
  confirmConversionInputSchema, convertToLoanInputSchema, convertToSaleInputSchema, formatINR, gapDaysInterest, quoteConversionInputSchema, takeoverFee,
  takeoverSettingsSnapshotSchema, todayIST,
} from '@mmgc/domain';
import { bookTakeoverLoanInTx, registerTakeoverSaleCompleter, startPurchase, takeoverSaleSettlementOn, type TakeoverSaleCompleter } from '@mmgc/lending';
import { ConflictError, NotFoundError, ValidationError, assertCan, parseInput, completeActionItemsByDedupeKey, createActionItem, recordAudit, type Actor } from '@mmgc/platform';
import { closeMoneyAtRiskInTx } from './money-at-risk';
import { approvedShortfallPaise } from './shortfall';
import { closeToCompleteItem } from '@mmgc/workflow';
import type { ConversionQuote, ConversionResult } from './types';

interface Plan { takeoverId: string; appraisalId: string; jewelIds: string[]; schemeId: string; schemeVersion: number; extraCashPaise: bigint }

async function planFor(db: DbOrTx, actor: Actor, p: Plan, now = new Date()) {
  const [t] = await db.select().from(takeovers).where(eq(takeovers.id, p.takeoverId));
  if (!t) throw new NotFoundError('This takeover was not found.');
  assertCan(actor, 'takeover.view', { branchId: t.branchId });
  if (!['COLLECTED', 'REAPPRAISED', 'CONVERTING'].includes(t.status) || !t.goldLotId) throw new ConflictError('This takeover has no collected gold to convert.');
  const [lot] = await db.select({ frozen: goldLots.frozen }).from(goldLots).where(eq(goldLots.id, t.goldLotId));
  if (lot?.frozen) throw new ValidationError('The collected gold is frozen (weight difference): the OH and an MD clear it first.');
  if (t.reappraisalId !== p.appraisalId) throw new ValidationError('Convert with this takeover\'s re-appraisal.');
  const [a] = await db.select().from(appraisals).where(eq(appraisals.id, p.appraisalId));
  if (!a || a.status !== 'COMPLETED') throw new ValidationError('The re-appraisal is not completed yet.');
  const all = await db.select({ id: jewels.id }).from(jewels).where(eq(jewels.appraisalId, a.id));
  if (all.length === 0 || all.length !== new Set(p.jewelIds).size || all.some((j) => !p.jewelIds.includes(j.id))) {
    throw new ValidationError('Converting part of the gold is not built yet: convert every jewel of the re-appraisal.');
  }
  const snapshot = takeoverSettingsSnapshotSchema.parse(t.settingsSnapshot);
  if (snapshot.lenderCharges.bearer !== 'CUSTOMER_ADDED') throw new ValidationError('Conversion with lender charges not added to the loan is not built yet.');
  if (snapshot.gapDaysInterest.rule.kind === 'SEPARATE_MONTHLY_RATE') throw new ValidationError('Gap-days interest at a separate rate is not built yet.');
  if (p.extraCashPaise !== 0n) throw new ValidationError('Extra cash on a takeover conversion is not built yet.');
  const receivable = BigInt(((await db.execute(sql`SELECT takeover_receivable_paise(${t.id}) AS b`)).rows[0] as { b: string }).b);
  const { feePaise, gstPaise } = takeoverFee(receivable, snapshot.fee);
  if (feePaise > 0n || gstPaise > 0n) throw new ValidationError('A takeover fee on conversion is not built yet (its GST treatment waits for the CA, S8-Q5).');
  const [m] = await db.select({ openedAt: moneyAtRisk.openedAt }).from(moneyAtRisk).where(eq(moneyAtRisk.takeoverId, t.id));
  const today = todayIST(now);
  const gap = gapDaysInterest(receivable, m ? todayIST(m.openedAt) : today, today, snapshot.gapDaysInterest.rule);
  const principal = receivable + feePaise + gstPaise + p.extraCashPaise;
  const elig = (a.eligibility as { schemes?: { schemeId: string; schemeVersion: number; eligible: boolean; eligiblePaise: string }[] } | null)?.schemes ?? [];
  const sch = elig.find((x) => x.schemeId === p.schemeId && x.schemeVersion === p.schemeVersion);
  if (!sch || !sch.eligible) throw new ValidationError('This scheme is not open for this gold. Choose another scheme.');
  const [own] = await db.select({ concernId: schemes.concernId }).from(schemes).where(eq(schemes.id, p.schemeId));
  if (own?.concernId !== t.concernId) throw new ValidationError('Choose a scheme of this takeover\'s concern.');
  const shortfall = principal > BigInt(sch.eligiblePaise) ? principal - BigInt(sch.eligiblePaise) : 0n;
  return { t, receivable, feePaise, gstPaise, gap, principal, shortfall, today };
}

/** takeover.view — from the settings snapshot only. */
export async function quoteConversion(db: DbOrTx, actor: Actor, input: unknown): Promise<ConversionQuote> {
  const i = parseInput(quoteConversionInputSchema, input);
  const part = i.parts[0]!;
  if (i.parts.length !== 1 || part.kind !== 'LOAN' || !part.appraisalId || !part.schemeId) throw new ValidationError('Only one whole-gold loan conversion is built yet.');
  const sv = await latestSchemeVersion(db, part.schemeId);
  const q = await planFor(db, actor, { takeoverId: i.takeoverId, appraisalId: part.appraisalId, jewelIds: part.jewelIds, schemeId: part.schemeId, schemeVersion: sv, extraCashPaise: BigInt(part.extraCashPaise) });
  return {
    takeoverId: q.t.id, receivablePaise: q.receivable, feePaise: q.feePaise, feeGstPaise: q.gstPaise, gapInterestPaise: q.gap.interestPaise, lenderChargesPaise: 0n,
    parts: [{ kind: 'LOAN', jewelIds: part.jewelIds, principalPaise: q.principal, extraCashPaise: BigInt(part.extraCashPaise) }], shortfallPaise: q.shortfall,
  };
}

async function latestSchemeVersion(db: DbOrTx, schemeId: string): Promise<number> {
  const [r] = await db.select({ v: schemeVersions.version }).from(schemeVersions).where(eq(schemeVersions.schemeId, schemeId)).orderBy(desc(schemeVersions.version)).limit(1);
  if (!r) throw new ValidationError('This scheme was not found.');
  return r.v;
}

const confirmKey = (takeoverId: string) => `takeover.conversionToConfirm:${takeoverId}`;

/** takeover.convert — without extra cash the conversion waits for confirmConversion by another person (Accounts). */
export async function convertToLoan(db: DbOrTx, actor: Actor, input: unknown): Promise<ConversionResult> {
  const i = parseInput(convertToLoanInputSchema, input);
  return db.transaction(async (tx) => {
    const [locked] = await tx.select().from(takeovers).where(eq(takeovers.id, i.takeoverId)).for('update');
    if (!locked) throw new NotFoundError('This takeover was not found.');
    assertCan(actor, 'takeover.convert', { branchId: locked.branchId });
    const q = await planFor(tx, actor, { ...i, extraCashPaise: BigInt(i.extraCashPaise) });
    if (q.shortfall > 0n) {
      const allowed = await approvedShortfallPaise(tx, locked.id);
      if (allowed.paise < q.shortfall) {
        throw new ValidationError(`The gold covers ${formatINR(q.principal - q.shortfall)} under this scheme, ${formatINR(q.shortfall)} less than the amount paid. Ask for a shortfall exception first.`);
      }
    }
    const [open] = await tx.select({ id: actionItems.id }).from(actionItems).where(and(eq(actionItems.dedupeKey, confirmKey(locked.id)), isNull(actionItems.doneAt)));
    if (open) throw new ConflictError('A conversion of this takeover already waits for its second person.');
    if (locked.status !== 'CONVERTING') await tx.update(takeovers).set({ status: 'CONVERTING', version: locked.version + 1 }).where(eq(takeovers.id, locked.id));
    const item = await createActionItem(tx, {
      kind: 'takeover.conversionToConfirm', assigneeRole: 'ACCOUNTS', branchId: locked.branchId, entityType: 'takeover', entityId: locked.id,
      href: `/takeovers/${locked.id}`, dedupeKey: confirmKey(locked.id),
      params: { ref: locked.ref, appraisalId: i.appraisalId, jewelIds: i.jewelIds.join(','), schemeId: i.schemeId, schemeVersion: i.schemeVersion,
        preparedBy: actor.staffId, principalPaise: q.principal.toString(), amount: formatINR(q.principal) },
    });
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'takeover.conversion_prepared', entityType: 'takeover', entityId: locked.id,
      after: { appraisalId: i.appraisalId, schemeId: i.schemeId, schemeVersion: i.schemeVersion, principalPaise: q.principal }, ip: actor.ip,
    });
    return { conversionId: item!.id, loanId: null, purchaseId: null, moneyAtRiskClosed: false };
  });
}

/** takeover.conversion.confirm — a second person (preparer ≠ confirmer, DB) books the loan and closes money at risk. */
export async function confirmConversion(db: DbOrTx, actor: Actor, input: unknown): Promise<ConversionResult> {
  const i = parseInput(confirmConversionInputSchema, input);
  return db.transaction(async (tx) => {
    const [item] = await tx.select().from(actionItems).where(eq(actionItems.id, i.conversionDraftId)).for('update');
    if (!item || item.kind !== 'takeover.conversionToConfirm' || !item.entityId) throw new NotFoundError('This conversion was not found.');
    if (item.doneAt) throw new ConflictError('This conversion was already confirmed.');
    const p = item.params as { appraisalId: string; jewelIds: string; schemeId: string; schemeVersion: number; preparedBy: string; principalPaise: string };
    if (p.preparedBy === actor.staffId) throw new ValidationError('Another person confirms the conversion you prepared.');
    const [t] = await tx.select().from(takeovers).where(eq(takeovers.id, item.entityId)).for('update');
    if (!t) throw new NotFoundError('This takeover was not found.');
    assertCan(actor, 'takeover.conversion.confirm', { branchId: t.branchId });
    const jewelIds = p.jewelIds.split(',');
    const q = await planFor(tx, actor, { takeoverId: t.id, appraisalId: p.appraisalId, jewelIds, schemeId: p.schemeId, schemeVersion: p.schemeVersion, extraCashPaise: 0n });
    if (q.principal.toString() !== p.principalPaise) throw new ConflictError('The amounts changed since the conversion was prepared. Ask for it to be prepared again.');
    const allowance = q.shortfall > 0n ? await approvedShortfallPaise(tx, t.id) : null;
    if (allowance && allowance.paise < q.shortfall) throw new ValidationError('The approved shortfall no longer covers the gap. Ask for a new shortfall exception.');
    if (allowance?.requestId) await closeToCompleteItem(tx, allowance.requestId, actor.staffId);
    const booked = await bookTakeoverLoanInTx(tx, actor, {
      takeoverId: t.id, appraisalId: p.appraisalId, jewelIds, schemeId: p.schemeId, schemeVersion: p.schemeVersion,
      clearedReceivablePaise: q.receivable, feePaise: q.feePaise, feeGstPaise: q.gstPaise, lenderChargesPaise: 0n, extraCashPaise: 0n, extraCashPayoutId: null,
      disbursalDate: q.gap.disbursalDate, businessDate: q.today, lastConversion: true, referencePhotoKeys: [],
    });
    const [conv] = await tx.insert(takeoverConversions).values({
      takeoverId: t.id, kind: 'LOAN', loanId: booked.loanId, appraisalId: p.appraisalId, jewelIds, receivableClearedPaise: q.receivable,
      lotChangeId: booked.lotChangeId, preparedBy: p.preparedBy, confirmedBy: actor.staffId, ledgerTransactionId: booked.ledgerTransactionId,
    }).returning({ id: takeoverConversions.id });
    await completeActionItemsByDedupeKey(tx, confirmKey(t.id), actor.staffId);
    await closeMoneyAtRiskInTx(tx, actor, { takeoverId: t.id, conversionId: conv!.id, repaymentId: null });
    return { conversionId: conv!.id, loanId: booked.loanId, purchaseId: null, moneyAtRiskClosed: true };
  });
}

/**
 * takeover.convert — starts the TAKEOVER_LOT purchase (3b: consent, second person, MD approval, payout) of all the
 * re-appraised gold; settlement = takeoverSaleSettlement. The purchase's payout check closes the takeover
 * (completeTakeoverSale: SALE conversion, money at risk closed).
 */
export async function convertToSale(db: DbOrTx, actor: Actor, input: unknown): Promise<{ purchaseId: string }> {
  const i = parseInput(convertToSaleInputSchema, input);
  const [t] = await db.select().from(takeovers).where(eq(takeovers.id, i.takeoverId));
  if (!t) throw new NotFoundError('This takeover was not found.');
  assertCan(actor, 'takeover.convert', { branchId: t.branchId });
  if (t.reappraisalId !== i.appraisalId) throw new ValidationError('Sell with this takeover\'s re-appraisal.');
  const all = await db.select({ id: jewels.id }).from(jewels).where(eq(jewels.appraisalId, i.appraisalId));
  if (all.length === 0 || all.length !== new Set(i.jewelIds).size || all.some((j) => !i.jewelIds.includes(j.id))) {
    throw new ValidationError('Selling part of the gold this way is not possible: sell every jewel, or convert part of it to a loan first.');
  }
  const [open] = await db.select({ id: actionItems.id }).from(actionItems).where(and(eq(actionItems.dedupeKey, confirmKey(t.id)), isNull(actionItems.doneAt)));
  if (open) throw new ConflictError('A loan conversion of this takeover already waits for its second person.');
  return db.transaction(async (tx) => {
    const { purchaseId } = await startPurchase(tx, actor, { source: 'TAKEOVER_LOT', customerId: t.customerId, takeoverId: t.id });
    await toConverting(tx, t.id);
    return { purchaseId };
  });
}

/** COLLECTED / REAPPRAISED → CONVERTING (a conversion is under way). */
async function toConverting(tx: DbOrTx, takeoverId: string): Promise<void> {
  const [t] = await tx.select({ status: takeovers.status, version: takeovers.version }).from(takeovers).where(eq(takeovers.id, takeoverId)).for('update');
  if (t && (t.status === 'COLLECTED' || t.status === 'REAPPRAISED')) await tx.update(takeovers).set({ status: 'CONVERTING', version: t.version + 1 }).where(eq(takeovers.id, takeoverId));
}

/** The purchase's payout check (3b completePurchase) calls this in its transaction: the SALE conversion closes the takeover. */
export const completeTakeoverSale: TakeoverSaleCompleter = async (tx, actor, i) => {
  await toConverting(tx, i.takeoverId);
  const [conv] = await tx.insert(takeoverConversions).values({
    takeoverId: i.takeoverId, kind: 'SALE', purchaseId: i.purchaseId, appraisalId: i.appraisalId, jewelIds: i.jewelIds, receivableClearedPaise: i.receivablePaise,
    lotChangeId: i.lotChangeId, preparedBy: i.preparedBy, confirmedBy: actor.staffId, ledgerTransactionId: i.ledgerTransactionId,
  }).returning({ id: takeoverConversions.id });
  await closeMoneyAtRiskInTx(tx, actor, { takeoverId: i.takeoverId, conversionId: conv!.id, repaymentId: null });
  await recordAudit(tx, {
    actorStaffId: actor.staffId, action: 'takeover.converted_to_sale', entityType: 'takeover', entityId: i.takeoverId,
    after: { purchaseId: i.purchaseId, conversionId: conv!.id, receivableClearedPaise: i.receivablePaise }, ip: actor.ip,
  });
};
registerTakeoverSaleCompleter(completeTakeoverSale);

/** 3b purchase TAKEOVER_LOT settlement hook (receivable + gap interest when sameOnSale). */
export async function takeoverSaleSettlement(tx: Tx, input: { takeoverId: string; asOf: string }): Promise<{ settlementPaise: bigint; gapInterestPaise: bigint }> {
  const s = await takeoverSaleSettlementOn(tx, input.takeoverId);
  return { settlementPaise: s.totalPaise, gapInterestPaise: s.gapInterestPaise };
}
