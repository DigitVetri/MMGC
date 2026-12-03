// Owner: 3b track A. Correct an imported loan's opening balance (spec §2.10, 3a money I-2; money review I-3): Accounts or an
// MD raises OPENING_CORRECTION, a different MD approves (product owner 2 Dec 2026 — placeholder chain until MMGC answers,
// client sheet Stage 3 Q46). Replace the bodies, keep the signatures (s3b-contracts-report.md appendix, AM-18).
import { z } from 'zod';
import { and, eq, isNull, loanEvents, requests, sql, type DbOrTx } from '@mmgc/db';
import {
  OPENING_CORRECTION_DIRECTIONS, accountCode, adjustmentInPayloadSchema, adjustmentOutPayloadSchema, openingCorrectionRequestDataSchema, paiseString, todayIST,
} from '@mmgc/domain';
import { ensureAccount, ensureServicingAccounts, post, postOpeningCorrection } from '@mmgc/ledger';
import {
  ConflictError, ForbiddenError, NotFoundError, ValidationError, assertCan, can, getRequiredSetting, parseInput, recordAudit, type Actor,
} from '@mmgc/platform';
import { WITHDRAWN_APPROVAL_MESSAGE, closeToCompleteItem, raiseRequest } from '@mmgc/workflow';
import {
  SERVICING_MESSAGES, assertServiceable, goldDues, goldEngineState, nextEventSeq, openingBalancePosted, postingContext, servicingLoan,
} from './servicing-state';

export const OPENING_CORRECTION_MESSAGES = {
  importedOnly: 'Only an imported loan’s opening balance is corrected this way.',
  overSettled:
    'This correction would lower the interest below what the customer has already paid. Paying that back to the customer from a correction is not built yet (it needs a decision on how it is recorded); ask IT.',
} as const;

const requestSchema = z.object({
  loanId: z.uuid(),
  direction: z.enum(OPENING_CORRECTION_DIRECTIONS, 'Choose whether the opening balance was too low (up) or too high (down)'),
  principalPaise: paiseString,
  interestPaise: paiseString,
  reason: z.string().trim().min(3, 'Say what was wrong in the sheet (at least 3 characters)').max(500),
}).strict();

/**
 * openingCorrection.request: raises OPENING_CORRECTION (openingCorrectionRequestDataSchema) for an IMPORT loan with its
 * scheme assigned; `correctionInterest` is servicing.openingCorrection at submit (unset → refuse with its notSetMessage).
 */
export async function requestOpeningCorrection(db: DbOrTx, actor: Actor, input: unknown): Promise<{ requestId: string; ref: string }> {
  assertCan(actor, 'openingCorrection.request');
  const v = parseInput(requestSchema, input);
  return db.transaction(async (tx) => {
    // AM-15: required, no default — refused with the setting's own message while no MD has chosen it.
    const correctionInterest = await getRequiredSetting(tx, 'servicing.openingCorrection');
    const l = await servicingLoan(tx, v.loanId);
    if (!can(actor, 'openingCorrection.request', { branchId: l.branchId })) throw new NotFoundError(SERVICING_MESSAGES.notFound);
    if (l.source !== 'IMPORT') throw new ValidationError(OPENING_CORRECTION_MESSAGES.importedOnly);
    assertServiceable(l);
    const data = openingCorrectionRequestDataSchema.parse({ ...v, correctionInterest });
    const r = await raiseRequest(tx, actor, { type: 'OPENING_CORRECTION', customerId: l.customerId, amountPaise: null, loanId: l.id, data });
    return { requestId: r.requestId, ref: r.ref };
  });
}

/**
 * The approved (COMPLETED) OPENING_CORRECTION `{ requestId }`, by its raiser or any holder of openingCorrection.request
 * (AM-9): ONE ADJUSTMENT_OUT (UP) or ADJUSTMENT_IN (DOWN, creditEntryId null) with reason OPENING_CORRECTION and the
 * request's `correctionInterest`, its posting, and — when a correction down credits interest already paid (AM-17 (5))
 * — that excess routed to the customer (credit) in the same transaction.
 *
 * Track A: the event first, then the loan is re-derived by the engine (the catch-up interest on the corrected principal is
 * the engine's, never typed); the posting (ADJUSTMENT, source the event) moves principal and the sheet's own pending
 * interest against opening equity. A correction down that the engine refuses as more interest settled than charged is
 * refused with a plain message (routing it to the customer needs a credit source the DB does not have — NEEDS_CONTEXT).
 */
export async function completeOpeningCorrection(db: DbOrTx, actor: Actor, input: unknown): Promise<{ loanEventId: string; ledgerTransactionId: string }> {
  const v = parseInput(z.object({ requestId: z.uuid() }).strict(), input);
  return db.transaction(async (tx) => {
    const [r] = await tx.select().from(requests).where(eq(requests.id, v.requestId)).for('update');
    if (!r || r.type !== 'OPENING_CORRECTION') throw new NotFoundError('This correction request was not found.');
    if (r.raisedBy !== actor.staffId && !can(actor, 'openingCorrection.request', { branchId: r.branchId })) throw new ForbiddenError();
    if (r.status !== 'COMPLETED') throw new ConflictError('This correction is not approved yet.');
    if (r.withdrawnAt) throw new ConflictError(WITHDRAWN_APPROVAL_MESSAGE);
    await closeToCompleteItem(tx, r.id, actor.staffId); // P-I2: the raiser's "carry it out" item
    const d = openingCorrectionRequestDataSchema.parse(r.data);
    const [done] = await tx.select({ id: loanEvents.id }).from(loanEvents)
      .where(and(eq(loanEvents.loanId, d.loanId), sql`${loanEvents.payload}->>'requestId' = ${r.id}`));
    if (done) throw new ConflictError('This correction has already been applied.');
    const l = await servicingLoan(tx, d.loanId, { lock: true });
    if (l.source !== 'IMPORT') throw new ValidationError(OPENING_CORRECTION_MESSAGES.importedOnly);
    assertServiceable(l);
    if (!(await openingBalancePosted(tx, l.id))) throw new ConflictError(SERVICING_MESSAGES.openingNotPosted);
    const today = todayIST();
    const up = d.direction === 'UP';
    const payload = up
      ? adjustmentOutPayloadSchema.parse({ reason: 'OPENING_CORRECTION', requestId: r.id, principalPaise: d.principalPaise, interestPaise: d.interestPaise, correctionInterest: d.correctionInterest })
      : adjustmentInPayloadSchema.parse({
        reason: 'OPENING_CORRECTION', requestId: r.id, creditEntryId: null, correctionInterest: d.correctionInterest,
        split: { interestPaise: d.interestPaise, penalPaise: '0', principalPaise: d.principalPaise },
      });
    const [ev] = await tx.insert(loanEvents).values({
      loanId: l.id, seq: await nextEventSeq(tx, l.id), kind: up ? 'ADJUSTMENT_OUT' : 'ADJUSTMENT_IN', eventDate: today,
      principalPaise: BigInt(d.principalPaise), interestPaise: BigInt(d.interestPaise), payload, createdBy: actor.staffId,
    }).returning({ id: loanEvents.id });
    // Re-derive: the engine computes the interest on the corrected principal (I-3); a refusal is never committed.
    const s = await goldEngineState(tx, l);
    try {
      goldDues(s, today, 'ORDINARY');
    } catch (e) {
      if (e instanceof ValidationError && e.message === SERVICING_MESSAGES.eventsUnreadable) throw new ConflictError(OPENING_CORRECTION_MESSAGES.overSettled);
      throw e;
    }
    await ensureServicingAccounts(tx, { concernId: l.concernId, concernCode: l.concernCode, loanType: l.type });
    await ensureAccount(tx, { code: accountCode.openingEquity(l.concernCode), name: `${l.concernCode} opening equity`, type: 'EQUITY', kind: 'OTHER', concernId: l.concernId });
    const posted = await post(tx, actor, postOpeningCorrection({
      ...postingContext(l, today), loanEventId: ev!.id, direction: d.direction, principalPaise: BigInt(d.principalPaise), interestPaise: BigInt(d.interestPaise),
    }));
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'loan.opening_corrected', entityType: 'loan', entityId: l.id,
      after: {
        requestId: r.id, ref: r.ref, direction: d.direction, principalPaise: d.principalPaise, interestPaise: d.interestPaise,
        correctionInterest: d.correctionInterest, loanEventId: ev!.id, ledgerTransactionId: posted.transactionId,
      },
      reason: d.reason, ip: actor.ip,
    });
    return { loanEventId: ev!.id, ledgerTransactionId: posted.transactionId };
  });
}

/** openingCorrection.request: the loan's corrections — waiting for an MD, or approved and not applied yet (the loan page lists them). */
export async function openingCorrectionsOf(db: DbOrTx, actor: Actor, loanId: string) {
  assertCan(actor, 'openingCorrection.request');
  const rows = await db.select({ id: requests.id, ref: requests.ref, status: requests.status, data: requests.data }).from(requests)
    .where(and(eq(requests.type, 'OPENING_CORRECTION'), eq(requests.loanId, loanId), sql`${requests.status} IN ('PENDING', 'RETURNED', 'COMPLETED')`, isNull(requests.withdrawnAt)));
  const applied = new Set((await db.select({ requestId: sql<string>`${loanEvents.payload}->>'requestId'` }).from(loanEvents)
    .where(and(eq(loanEvents.loanId, loanId), sql`${loanEvents.payload}->>'reason' = 'OPENING_CORRECTION'`))).map((r) => r.requestId));
  return rows.filter((r) => !applied.has(r.id)).flatMap((r) => {
    const d = openingCorrectionRequestDataSchema.safeParse(r.data);
    return d.success ? [{ requestId: r.id, ref: r.ref, status: r.status, data: d.data }] : [];
  });
}
