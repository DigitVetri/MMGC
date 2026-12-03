// Owner: 3a track D. Replace the body, keep the signature.
import { requestCustomerId } from '@mmgc/workflow';
import {
  and, appraisalGoldRates, appraisals, asc, concerns, customerChecklistItems, customerEvents, customers, eq,
  goldLots, goldRates, jewels, ledgerAccounts, loanDocumentJobs, loanEvents, loanGoldRates, loans, payouts, requests, schemeVersions, schemes, type Tx,
} from '@mmgc/db';
import {
  addDays, assertBookableSchemeConfig, disbursalPayloadSchema, goldLoanRequestDataSchema, isIsoDate, parseStoredSchemeConfig, SchemeConfigError, SchemeNotBookableError,
} from '@mmgc/domain';
import { ensureCounterLocation, recordIntakeInTx } from '@mmgc/custody/kernel';
import { NO_FINAL_AGREEMENT_MESSAGE, agreementForBooking } from '@mmgc/pdf';
import { ensureLoanAccounts, post, postDisbursal } from '@mmgc/ledger';
import {
  ConflictError, NotFoundError, ValidationError, assertCan, createActionItem, getRequiredSetting, recordAudit, toAuditJson, type Actor,
} from '@mmgc/platform';
import { approvedGoldRatesOn, dayLabel } from './appraisal';
import { assertFlaggedLoanPolicy } from './flagged';
import { nextGoldLotNo, nextLoanSubHead } from './loan-series';
import type { BookedLoan, BookGoldLoanInput } from './types-3a';

/**
 * What staff can do when a request can no longer be booked (final review I2): no one can send a request back at a
 * payout step; once the payout is cancelled, an OH or MD who did not raise the request closes it (product owner, 30 Nov),
 * which frees its appraisal.
 */
const CANNOT_BOOK_WAY_OUT =
  'Cancel this payout; then an OH or MD who did not raise the request can close it on the Approvals screen (its appraisal is freed).';

/**
 * Books a gold loan inside checkPayout's transaction (loans.book). In order: nextLoanSubHead (D8) → gold lot
 * (nextGoldLotNo, reference weights = Σ jewels, reference photos) → loans row (scheme_id + version pinned, appraisal,
 * gold lot, current agreement template, loan_date = businessDate) → loan_gold_rates from appraisal_gold_rates →
 * jewels.gold_lot_id → post(postDisbursal(...)) → DISBURSAL loan event (seq 1, disbursalPayloadSchema — it carries
 * the ledgerTransactionId, so the posting comes first) → requests.loan_id → checklist copied to
 * customer_checklist_items (request type GOLD_LOAN, loan_id) → customer event LOAN_BOOKED → documents outbox → Stage 4: INTAKE custody
 * event at the branch COUNTER held by the appraiser of record (recordIntakeInTx) + custody.toLocker item → audit 'loan.booked' (last).
 * Refuses: a scheme version that is not bookable (assertBookableSchemeConfig; the DB trigger loans_native_scheme
 * repeats it); a gold rate that is not the approved rate of the appraisal's date (D8 stale rate); an appraisal whose
 * rate date is more than setting appraisal.maxRateAgeDays (getRequiredSetting — required, no default: booking is
 * refused with SettingNotSetError until an MD sets it) days before businessDate.
 *
 * The caller (checkPayout) has locked the payout and request and checked the two-person rules; this checks the
 * booking's own preconditions again (payout PREPARED for this request, request at its PAYOUT_CHECK step, amounts equal).
 */

/** AM-15 (H): the payout check of a gold loan whose approved scheme version lacks a rule added on 2 Dec. */
export const SCHEME_RULE_MISSING_AT_PAYOUT =
  'This scheme version is missing a rule MMGC still has to confirm; an MD must choose it and save the scheme again, then the request is raised again under the new version.';
export async function bookGoldLoan(tx: Tx, actor: Actor, input: BookGoldLoanInput): Promise<BookedLoan> {
  if (!isIsoDate(input.businessDate)) throw new ValidationError('Booking needs a business date (YYYY-MM-DD).');
  const [r] = await tx.select().from(requests).where(eq(requests.id, input.requestId)).for('update');
  if (!r) throw new NotFoundError('This request was not found.');
  assertCan(actor, 'loans.book', { branchId: r.branchId });
  if (r.type !== 'GOLD_LOAN') throw new ValidationError('Only a gold-loan request books a gold loan.');
  if (r.status !== 'PENDING') throw new ConflictError('This request is no longer open.');
  if (r.loanId) throw new ConflictError('A loan has already been booked for this request.');
  const data = goldLoanRequestDataSchema.safeParse(r.data);
  if (!data.success) throw new ValidationError('This request’s details could not be read. Ask the person who raised it to check it.');
  const d = data.data;
  // Decision 30 Nov: the MD's flagged-customer policy is checked again at booking (a flag may have appeared since).
  await assertFlaggedLoanPolicy(tx, requestCustomerId(r));

  const [p] = await tx.select().from(payouts).where(eq(payouts.id, input.payoutId)).for('update');
  if (!p || p.requestId !== r.id) throw new NotFoundError('This payout was not found for the request.');
  if (p.status !== 'PREPARED') throw new ConflictError('This payout was already checked or cancelled.');
  if (p.purpose !== 'LOAN_DISBURSAL' || p.customerId !== requestCustomerId(r)) throw new ValidationError('This payout is not the disbursal of this gold loan.');
  if (p.amountPaise !== r.amountPaise || BigInt(d.amountPaise) !== p.amountPaise) {
    throw new ValidationError('The payout amount does not match the approved loan amount. Cancel the payout and prepare it again.');
  }

  // Appraisal: the request's, used, the same customer; its rates must still be the approved rates of its date.
  if (r.appraisalId !== d.appraisalId) throw new ValidationError('The request and its details name different appraisals.');
  const [a] = await tx.select().from(appraisals).where(eq(appraisals.id, d.appraisalId)).for('update');
  if (!a || a.status !== 'USED' || a.customerId !== r.customerId || !a.rateDate) {
    throw new ValidationError('The appraisal for this request is not a completed appraisal of this customer.');
  }
  const maxAge = await getRequiredSetting(tx, 'appraisal.maxRateAgeDays');
  if (addDays(a.rateDate, maxAge) < input.businessDate) {
    throw new ValidationError(
      `The appraisal used the gold rate of ${dayLabel(a.rateDate)}, more than ${maxAge} day(s) before ${dayLabel(input.businessDate)}, so this loan cannot be booked. ${CANNOT_BOOK_WAY_OUT}`,
    );
  }
  const pinned = await tx
    .select({ purity: appraisalGoldRates.purity, goldRateId: appraisalGoldRates.goldRateId, status: goldRates.status, rateDate: goldRates.rateDate })
    .from(appraisalGoldRates)
    .innerJoin(goldRates, eq(goldRates.id, appraisalGoldRates.goldRateId))
    .where(eq(appraisalGoldRates.appraisalId, a.id))
    .orderBy(asc(appraisalGoldRates.purity));
  const jewelRows = await tx.select().from(jewels).where(eq(jewels.appraisalId, a.id)).orderBy(asc(jewels.lineNo));
  if (jewelRows.length === 0) throw new ValidationError('The appraisal has no jewels.');
  if (jewelRows.some((j) => j.goldLotId)) throw new ConflictError('These jewels are already in a gold lot.');
  // B's shared helper (approved rates of exactly that date, latest decision first per purity), as at submit (F).
  const purities = [...new Set(jewelRows.map((j) => j.purityPpt))];
  const current = await approvedGoldRatesOn(tx, a.rateDate, purities);
  for (const purity of purities) {
    const pin = pinned.find((x) => x.purity === purity);
    const approved = current.find((c) => c.purity === purity);
    if (!pin || pin.status !== 'APPROVED' || pin.rateDate !== a.rateDate || !approved || approved.id !== pin.goldRateId) {
      throw new ValidationError(
        `The ${purity} gold rate the appraisal used is no longer the approved rate of ${dayLabel(a.rateDate)}, so this loan cannot be booked. ${CANNOT_BOOK_WAY_OUT}`,
      );
    }
  }

  // Scheme version: the chosen one, of this concern, gold, bookable (every money rule chosen by an MD).
  const [sv] = await tx
    .select({ config: schemeVersions.config, concernId: schemes.concernId, loanType: schemes.loanType })
    .from(schemeVersions)
    .innerJoin(schemes, eq(schemes.id, schemeVersions.schemeId))
    .where(and(eq(schemeVersions.schemeId, d.schemeId), eq(schemeVersions.version, d.schemeVersion)));
  if (!sv || sv.concernId !== d.concernId || sv.loanType !== 'GOLD') throw new ValidationError('The chosen scheme version is not a gold scheme of this concern.');
  let config;
  try {
    config = assertBookableSchemeConfig(parseStoredSchemeConfig(sv.config));
  } catch (e) {
    // AM-15 (H): a request approved before 2 Dec under a version now lacking a required rule — a plain counter message.
    if (e instanceof SchemeNotBookableError && e.missing.length > 0) throw new ValidationError(SCHEME_RULE_MISSING_AT_PAYOUT);
    if (e instanceof SchemeConfigError) throw new ValidationError(e.message);
    throw e;
  }
  const [concern] = await tx.select({ id: concerns.id, code: concerns.code, active: concerns.active }).from(concerns).where(eq(concerns.id, d.concernId));
  if (!concern) throw new ValidationError('The concern of this request was not found.');
  // G-1 (controller rule): no lending under an inactive concern — checked again at booking.
  if (!concern.active) throw new ValidationError(`This loan’s concern has been switched off, so it cannot be booked. ${CANNOT_BOOK_WAY_OUT}`);
  const [cust] = await tx.select({ language: customers.preferredLanguage }).from(customers).where(eq(customers.id, r.customerId));
  // The agreement version the loan pins: the latest FINAL (customer's language, else English) — agreementForBooking.
  const template = await agreementForBooking(tx, cust?.language ?? 'en');
  if (!template) throw new ValidationError(NO_FINAL_AGREEMENT_MESSAGE); // decision Q4: never booked with a draft

  // Numbers, gold lot, loan.
  const subHead = await nextLoanSubHead(tx, concern.code, 'GOLD');
  const lotNo = await nextGoldLotNo(tx);
  const gross = jewelRows.reduce((s, j) => s + j.grossMg, 0);
  const net = jewelRows.reduce((s, j) => s + j.netMg, 0);
  if (!Number.isSafeInteger(gross) || net <= 0) throw new ValidationError('The jewels’ weights could not be added up.');
  // Stage 4: the lot starts at the branch COUNTER, held by the appraiser of record (Q6 — they weighed it and have it);
  // its INTAKE custody event is written below (recordIntakeInTx, the custody kernel), before booking's audit row.
  const holderStaffId = a.appraiserStaffId;
  if (!holderStaffId) throw new ValidationError('The appraisal has no appraiser of record.');
  const counter = await ensureCounterLocation(tx, r.branchId);
  const [lot] = await tx
    .insert(goldLots)
    .values({
      lotNo, ownerKind: 'LOAN', customerId: r.customerId, branchId: r.branchId, status: 'UNDER_LOAN', referenceGrossMg: gross, referenceNetMg: net,
      referencePhotoKeys: input.referencePhotoKeys, location: 'COUNTER', locationId: counter.id, holderStaffId, createdBy: actor.staffId,
    })
    .returning({ id: goldLots.id });
  const [loan] = await tx
    .insert(loans)
    .values({
      customerId: r.customerId, concernId: concern.id, type: 'GOLD', subHead, status: 'OPEN', principalPaise: p.amountPaise,
      roiBpsPerMonth: config.interestBasis === 'MONTHLY_RATE' ? config.rateBps : null, loanDate: input.businessDate, source: 'NATIVE',
      schemeId: d.schemeId, schemeVersion: d.schemeVersion, appraisalId: a.id, goldLotId: lot!.id, agreementTemplateId: template.id,
      createdBy: actor.staffId,
    })
    .returning({ id: loans.id });
  const loanId = loan!.id;
  await tx.insert(loanGoldRates).values(pinned.map((x) => ({ loanId, purity: x.purity, goldRateId: x.goldRateId })));
  await tx.update(jewels).set({ goldLotId: lot!.id }).where(eq(jewels.appraisalId, a.id));

  // Ledger first (the DISBURSAL event carries the transaction id).
  const [src] = await tx.select({ code: ledgerAccounts.code }).from(ledgerAccounts).where(eq(ledgerAccounts.id, p.sourceAccountId));
  if (!src) throw new ValidationError('The payout’s source account was not found.');
  await ensureLoanAccounts(tx, { concernId: concern.id, concernCode: concern.code, loanType: 'GOLD' });
  const posted = await post(tx, actor, postDisbursal({
    loanId, subHead, concernId: concern.id, concernCode: concern.code, loanType: 'GOLD', branchId: r.branchId, businessDate: input.businessDate,
    amountPaise: p.amountPaise, sourceAccountCode: src.code, payoutId: p.id,
  }));
  const [ev] = await tx
    .insert(loanEvents)
    .values({
      loanId, seq: 1, kind: 'DISBURSAL', eventDate: input.businessDate, principalPaise: p.amountPaise, createdBy: actor.staffId,
      payload: disbursalPayloadSchema.parse({ requestId: r.id, payoutId: p.id, mode: p.mode, ledgerTransactionId: posted.transactionId }),
    })
    .returning({ id: loanEvents.id });

  await tx.update(requests).set({ loanId }).where(eq(requests.id, r.id));
  const now = new Date();
  if (d.checklist.length) {
    await tx.insert(customerChecklistItems).values(d.checklist.map((c) => ({
      customerId: requestCustomerId(r), requestType: 'GOLD_LOAN', itemCode: c.itemCode, loanId, status: c.status, note: c.note ?? null,
      markedBy: c.status === 'NOT_MARKED' ? null : r.raisedBy, markedAt: c.status === 'NOT_MARKED' ? null : now,
    })));
  }
  await tx.insert(customerEvents).values({
    customerId: r.customerId, kind: 'LOAN_BOOKED', actorStaffId: actor.staffId, entityType: 'loan', entityId: loanId,
    summary: toAuditJson({ subHead, lotNo, principalPaise: p.amountPaise, mode: p.mode }) as Record<string, unknown>,
  });
  // D-7: the documents (agreement, slip, receipt) are generated after the commit from this outbox row — never lost,
  // never inside the money transaction.
  await tx.insert(loanDocumentJobs).values({ loanId });
  // Stage 4 (contracts): every gram traceable from the first gram — the INTAKE event, and the holder is asked to put the
  // gold in a locker (closed by the hand-over that takes it off the counter). Before the audit row (written last).
  await recordIntakeInTx(tx, actor, { lotId: lot!.id, holderStaffId, photoKeys: input.referencePhotoKeys });
  await createActionItem(tx, {
    kind: 'custody.toLocker', assigneeStaffId: holderStaffId, branchId: r.branchId, entityType: 'gold_lot', entityId: lot!.id,
    href: `/custody/lots/${lot!.id}`, params: { lotNo }, dedupeKey: `custody.toLocker:${lot!.id}`,
  });
  await recordAudit(tx, {
    actorStaffId: actor.staffId, action: 'loan.booked', entityType: 'loan', entityId: loanId,
    after: {
      subHead, lotNo, requestId: r.id, ref: r.ref, payoutId: p.id, principalPaise: p.amountPaise, schemeId: d.schemeId, schemeVersion: d.schemeVersion,
      agreementTemplateId: template.id, goldRateIds: pinned.map((x) => x.goldRateId), ledgerTransactionId: posted.transactionId,
      referenceNetMg: net, jewels: jewelRows.length, businessDate: input.businessDate,
    },
    ip: actor.ip,
  });
  return { loanId, subHead, goldLotId: lot!.id, lotNo, ledgerTransactionId: posted.transactionId, disbursalEventId: ev!.id };
}
