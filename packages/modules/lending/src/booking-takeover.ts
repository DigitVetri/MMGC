// Stage 5 contracts → owner: track C (body), signature fixed by the contract (s5-contracts-report.md appendix).
// The loan booked from a takeover (spec §4.7; plan §3.3): 3a booking rules (bookable scheme version, approved rates of the
// re-appraisal's date, FINAL agreement in the customer's language, concern active) with source TAKEOVER:
//  - principal = clearedReceivablePaise + feePaise + lenderChargesPaise + extraCashPaise (each from the takeover's
//    settings snapshot — domain takeoverFee / gapDaysInterest; one calculation);
//  - loans.takeover_id = the takeover (DB: set at insert, same customer, takeover collected);
//  - the lot: the last conversion takes the takeover lot (TAKEOVER_CONVERSION lot change owner TAKEOVER → LOAN naming the
//    loan, jewels attached); a part conversion books a new lot by INTAKE and reduces the takeover lot (TAKEOVER_CONVERSION
//    part change) — DB gold_lot_changes_takeover_before_insert / loans_gold_lot_guard;
//  - ledger: TAKEOVER_CONVERSION posting (takeoverId set) Dr LOAN_PRINCIPAL / Cr TAKEOVER_RECEIVABLE (+ Cr FEE_INCOME,
//    GST_PAYABLE; + Cr BANK / CASH for the extra cash, whose payout check books the loan);
//  - DISBURSAL loan event dated `disbursalDate` (the lender payment day when the snapshot's gap rule is
//    LOAN_DATED_FROM_PAYMENT_DAY — no DB guard refuses an earlier event date; see NEEDS_CONTEXT N-1 on the payload).
import {
  and, appraisalGoldRates, appraisals, asc, concerns, customerEvents, customers, eq, goldLotChanges, goldLots, jewels, loanDocumentJobs, loanEvents,
  inArray, loanGoldRates, loans, schemes, schemeVersions, takeovers, type Tx,
} from '@mmgc/db';
import { accountCode, assertBookableSchemeConfig, disbursalPayloadSchema, isIsoDate, parseStoredSchemeConfig, SchemeConfigError, SchemeNotBookableError } from '@mmgc/domain';
import { ensureLoanAccounts, post } from '@mmgc/ledger';
import { NO_FINAL_AGREEMENT_MESSAGE, agreementForBooking } from '@mmgc/pdf';
import { ConflictError, NotFoundError, ValidationError, assertCan, recordAudit, toAuditJson, type Actor } from '@mmgc/platform';
import { SCHEME_RULE_MISSING_AT_PAYOUT } from './booking';
import { nextGoldLotNo, nextLoanSubHead } from './loan-series';
import { recordIntakeInTx } from '@mmgc/custody/kernel';
import type { BookedLoan } from './types-3a';

export interface BookTakeoverLoanInput {
  takeoverId: string;
  /** The conversion appraisal (3a, USED by this conversion) and the jewels it books. */
  appraisalId: string;
  jewelIds: string[];
  schemeId: string;
  schemeVersion: number;
  clearedReceivablePaise: bigint;
  feePaise: bigint;
  feeGstPaise: bigint;
  lenderChargesPaise: bigint;
  extraCashPaise: bigint;
  /** The extra-cash payout being checked (null for a no-cash conversion confirmed by a second person). */
  extraCashPayoutId: string | null;
  /** IST date the loan runs from (gapDaysInterest(...).disbursalDate). */
  disbursalDate: string;
  businessDate: string;
  /** True when no other jewel of the takeover lot remains: the loan takes the takeover lot itself. */
  lastConversion: boolean;
  referencePhotoKeys: readonly string[];
}

export async function bookTakeoverLoanInTx(tx: Tx, actor: Actor, input: BookTakeoverLoanInput): Promise<BookedLoan & { lotChangeId: string }> {
  if (!isIsoDate(input.businessDate) || !isIsoDate(input.disbursalDate)) throw new ValidationError('Booking needs its dates (YYYY-MM-DD).');
  if (input.extraCashPaise !== 0n || input.extraCashPayoutId) throw new ValidationError('Extra cash on a takeover conversion is not built yet.');
  const [t] = await tx.select().from(takeovers).where(eq(takeovers.id, input.takeoverId)).for('update');
  if (!t || !t.goldLotId) throw new NotFoundError('This takeover has no collected gold.');
  assertCan(actor, 'takeover.conversion.confirm', { branchId: t.branchId });
  const [a] = await tx.select().from(appraisals).where(eq(appraisals.id, input.appraisalId)).for('update');
  const all = a ? await tx.select().from(jewels).where(eq(jewels.appraisalId, a.id)).orderBy(asc(jewels.lineNo)) : [];
  const partDone = all.some((j) => j.goldLotId);
  if (!a || a.customerId !== t.customerId || !a.rateDate || !(a.status === 'COMPLETED' || (a.status === 'USED' && partDone))) {
    throw new ValidationError('The re-appraisal of this takeover\'s gold is not completed.');
  }
  const want = new Set(input.jewelIds);
  const jewelRows = all.filter((j) => want.has(j.id));
  if (jewelRows.length === 0 || jewelRows.length !== want.size) throw new ValidationError('Choose jewels of the re-appraisal.');
  if (jewelRows.some((j) => j.goldLotId)) throw new ConflictError('These jewels are already in a gold lot.');
  const left = all.filter((j) => !j.goldLotId);
  if ((left.length === jewelRows.length) !== input.lastConversion) throw new ValidationError('The last conversion takes every jewel still to convert, and only then.');
  const pinned = await tx.select({ purity: appraisalGoldRates.purity, goldRateId: appraisalGoldRates.goldRateId }).from(appraisalGoldRates)
    .where(eq(appraisalGoldRates.appraisalId, a.id));
  const [sv] = await tx.select({ config: schemeVersions.config, concernId: schemes.concernId, loanType: schemes.loanType }).from(schemeVersions)
    .innerJoin(schemes, eq(schemes.id, schemeVersions.schemeId))
    .where(and(eq(schemeVersions.schemeId, input.schemeId), eq(schemeVersions.version, input.schemeVersion)));
  if (!sv || sv.concernId !== t.concernId || sv.loanType !== 'GOLD') throw new ValidationError('The chosen scheme version is not a gold scheme of this takeover\'s concern.');
  let config;
  try {
    config = assertBookableSchemeConfig(parseStoredSchemeConfig(sv.config));
  } catch (e) {
    if (e instanceof SchemeNotBookableError && e.missing.length > 0) throw new ValidationError(SCHEME_RULE_MISSING_AT_PAYOUT);
    if (e instanceof SchemeConfigError) throw new ValidationError(e.message);
    throw e;
  }
  const [concern] = await tx.select({ id: concerns.id, code: concerns.code, active: concerns.active }).from(concerns).where(eq(concerns.id, t.concernId));
  if (!concern?.active) throw new ValidationError('This takeover\'s concern is switched off, so no loan can be booked under it.');
  const [cust] = await tx.select({ language: customers.preferredLanguage }).from(customers).where(eq(customers.id, t.customerId));
  const template = await agreementForBooking(tx, cust?.language ?? 'en');
  if (!template) throw new ValidationError(NO_FINAL_AGREEMENT_MESSAGE);
  const principal = input.clearedReceivablePaise + input.feePaise + input.feeGstPaise + input.lenderChargesPaise + input.extraCashPaise;
  if (principal <= 0n) throw new ValidationError('The loan amount must be above zero.');

  const subHead = await nextLoanSubHead(tx, concern.code, 'GOLD');
  // The loan first without its lot; the lot change names it; then the loan takes the lot (loans_gold_lot_guard).
  const [loan] = await tx.insert(loans).values({
    customerId: t.customerId, concernId: concern.id, type: 'GOLD', subHead, status: 'OPEN', principalPaise: principal,
    roiBpsPerMonth: config.interestBasis === 'MONTHLY_RATE' ? config.rateBps : null, loanDate: input.disbursalDate, source: 'NATIVE',
    schemeId: input.schemeId, schemeVersion: input.schemeVersion, appraisalId: a.id, agreementTemplateId: template.id, takeoverId: t.id, createdBy: actor.staffId,
  }).returning({ id: loans.id });
  const loanId = loan!.id;
  if (pinned.length) await tx.insert(loanGoldRates).values(pinned.map((x) => ({ loanId, purity: x.purity, goldRateId: x.goldRateId })));
  if (a.status === 'COMPLETED') await tx.update(appraisals).set({ status: 'USED', version: a.version + 1 }).where(eq(appraisals.id, a.id));

  const [tlot] = await tx.select().from(goldLots).where(eq(goldLots.id, t.goldLotId)).for('update');
  let lot = tlot!;
  let change: { id: string } | undefined;
  if (input.lastConversion) {
    [change] = await tx.insert(goldLotChanges).values({
      lotId: lot.id, kind: 'TAKEOVER_CONVERSION', jewelIds: input.jewelIds, ownerKindBefore: 'TAKEOVER', ownerKindAfter: 'LOAN',
      statusBefore: lot.status, statusAfter: 'UNDER_LOAN', loanToId: loanId, reason: `Takeover ${t.ref} converted to loan ${subHead}`, recordedBy: actor.staffId,
    }).returning({ id: goldLotChanges.id });
    await tx.update(goldLots).set({ ownerKind: 'LOAN', status: 'UNDER_LOAN' }).where(eq(goldLots.id, lot.id));
    await tx.update(loans).set({ goldLotId: lot.id }).where(eq(loans.id, loanId));
  } else {
    // A part conversion: the chosen jewels leave the takeover lot (at the counter) for a new lot of their own (INTAKE),
    // and the takeover lot's reference loses their weight (the jewels kept when that would not be a weight).
    if (lot.location !== 'COUNTER' || !lot.holderStaffId) throw new ValidationError('Bring the takeover\'s gold to the counter to split it between loans.');
    const gross = jewelRows.reduce((x, j) => x + j.grossMg, 0);
    const net = jewelRows.reduce((x, j) => x + j.netMg, 0);
    const photos = input.referencePhotoKeys.length ? [...input.referencePhotoKeys] : jewelRows.flatMap((j) => j.photoKeys);
    if (photos.length === 0) throw new ValidationError('These jewels have no photos. Photograph them on the re-appraisal first.');
    const kept = left.filter((j) => !want.has(j.id));
    let grossAfter = lot.referenceGrossMg - gross;
    let netAfter = lot.referenceNetMg - net;
    if (netAfter <= 0 || grossAfter < netAfter) {
      grossAfter = kept.reduce((x, j) => x + j.grossMg, 0);
      netAfter = kept.reduce((x, j) => x + j.netMg, 0);
    }
    [change] = await tx.insert(goldLotChanges).values({
      lotId: lot.id, kind: 'TAKEOVER_CONVERSION', jewelIds: input.jewelIds, referenceGrossBeforeMg: lot.referenceGrossMg, referenceGrossAfterMg: grossAfter,
      referenceNetBeforeMg: lot.referenceNetMg, referenceNetAfterMg: netAfter, loanToId: loanId,
      reason: `Takeover ${t.ref}: ${jewelRows.length} jewel(s) converted to loan ${subHead}`, recordedBy: actor.staffId,
    }).returning({ id: goldLotChanges.id });
    await tx.update(goldLots).set({ referenceGrossMg: grossAfter, referenceNetMg: netAfter, version: lot.version + 1 }).where(eq(goldLots.id, lot.id));
    const [nl] = await tx.insert(goldLots).values({
      lotNo: await nextGoldLotNo(tx), ownerKind: 'LOAN', customerId: t.customerId, branchId: t.branchId, status: 'UNDER_LOAN', referenceGrossMg: gross,
      referenceNetMg: net, referencePhotoKeys: photos, location: 'COUNTER', locationId: lot.locationId, holderStaffId: lot.holderStaffId, createdBy: actor.staffId,
    }).returning();
    await recordIntakeInTx(tx, actor, { lotId: nl!.id, holderStaffId: lot.holderStaffId, photoKeys: photos });
    await tx.update(loans).set({ goldLotId: nl!.id }).where(eq(loans.id, loanId));
    lot = nl!;
  }
  await tx.update(jewels).set({ goldLotId: lot.id }).where(inArray(jewels.id, input.jewelIds));

  // One posting (migration 0032): the loan's DISBURSAL naming the takeover — the new loan clears the takeover receivable.
  await ensureLoanAccounts(tx, { concernId: concern.id, concernCode: concern.code, loanType: 'GOLD' });
  const entries = [
    { accountCode: accountCode.loanPrincipal(concern.code, 'GOLD'), side: 'DR' as const, amountPaise: principal, loanId, memo: null },
    { accountCode: accountCode.takeoverReceivable(concern.code), side: 'CR' as const, amountPaise: input.clearedReceivablePaise, loanId, memo: null },
  ];
  if (input.feePaise > 0n || input.feeGstPaise > 0n || input.lenderChargesPaise > 0n) throw new ValidationError('A takeover fee or separate lender charges on conversion are not built yet.');
  const posted = await post(tx, actor, {
    kind: 'DISBURSAL', businessDate: input.businessDate, narration: `Takeover ${t.ref} converted to loan ${subHead}`, branchId: t.branchId, concernId: concern.id,
    loanId, takeoverId: t.id, source: { type: 'takeover_conversion', id: a.id }, entries,
  });
  const [ev] = await tx.insert(loanEvents).values({
    loanId, seq: 1, kind: 'DISBURSAL', eventDate: input.disbursalDate, principalPaise: principal, createdBy: actor.staffId,
    payload: disbursalPayloadSchema.parse({ takeoverId: t.id, appraisalId: a.id, ledgerTransactionId: posted.transactionId }),
  }).returning({ id: loanEvents.id });
  await tx.insert(customerEvents).values({
    customerId: t.customerId, kind: 'LOAN_BOOKED', actorStaffId: actor.staffId, entityType: 'loan', entityId: loanId,
    summary: toAuditJson({ subHead, lotNo: lot.lotNo, principalPaise: principal, takeover: t.ref }) as Record<string, unknown>,
  });
  await tx.insert(loanDocumentJobs).values({ loanId });
  await recordAudit(tx, {
    actorStaffId: actor.staffId, action: 'loan.booked', entityType: 'loan', entityId: loanId,
    after: { subHead, lotNo: lot.lotNo, takeoverId: t.id, ref: t.ref, principalPaise: principal, schemeId: input.schemeId, schemeVersion: input.schemeVersion,
      ledgerTransactionId: posted.transactionId, businessDate: input.businessDate, disbursalDate: input.disbursalDate },
    ip: actor.ip,
  });
  return { loanId, subHead, goldLotId: lot.id, lotNo: lot.lotNo, ledgerTransactionId: posted.transactionId, disbursalEventId: ev!.id, lotChangeId: change!.id };
}
