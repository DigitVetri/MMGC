// Stage 5 · C — the gold is worth less than what was paid (takeover.shortfall, SL 5#10). Only MD_EXCEPTION is built: a
// TAKEOVER_EXCEPTION (kind SHORTFALL) whose approval lets the loan be booked above the scheme's eligible amount by up to
// the approved figure (convertToLoan uses it). Other rules are refused with a plain message until built.
import { eq, inArray, requests, takeoverLenderLoans, takeovers, type DbOrTx } from '@mmgc/db';
import { z } from 'zod';
import { overpayAllowed } from '@mmgc/domain';
import { lineApprovedPaise } from './lender-payouts';
import { requestShortfallExceptionInputSchema, takeoverSettingsSnapshotSchema } from '@mmgc/domain';
import { ConflictError, NotFoundError, ValidationError, assertCan, createActionItem, parseInput, recordAudit, type Actor } from '@mmgc/platform';
import { raiseRequest } from '@mmgc/workflow';
import { and, sql } from '@mmgc/db';

/** takeover.convert — TAKEOVER_EXCEPTION kind SHORTFALL. */
export async function requestShortfallException(db: DbOrTx, actor: Actor, input: unknown): Promise<{ requestId: string; ref: string }> {
  const i = parseInput(requestShortfallExceptionInputSchema, input);
  return db.transaction(async (tx) => {
    const [t] = await tx.select().from(takeovers).where(eq(takeovers.id, i.takeoverId)).for('update');
    if (!t) throw new NotFoundError('This takeover was not found.');
    assertCan(actor, 'takeover.convert', { branchId: t.branchId });
    if (!['COLLECTED', 'REAPPRAISED', 'CONVERTING'].includes(t.status)) throw new ConflictError('A shortfall is asked for once the gold is collected and re-appraised.');
    const rule = takeoverSettingsSnapshotSchema.parse(t.settingsSnapshot).shortfall.gap;
    if (rule.kind === 'REFUSE_OR_SALE') throw new ValidationError('Settings say a shortfall is refused: convert the gold to a sale instead, or the customer pays the gap.');
    if (rule.kind !== 'MD_EXCEPTION') throw new ValidationError('Settings say the customer pays the gap; collecting that payment is not built yet.');
    const [open] = await tx.select({ id: requests.id }).from(requests).where(and(eq(requests.type, 'TAKEOVER_EXCEPTION'), eq(requests.status, 'PENDING'),
      sql`${requests.data}->>'takeoverId' = ${t.id}`, sql`${requests.data}->>'kind' = 'SHORTFALL'`));
    if (open) throw new ConflictError('A shortfall request for this takeover is already waiting.');
    const r = await raiseRequest(tx, actor, {
      type: 'TAKEOVER_EXCEPTION', customerId: t.customerId, amountPaise: i.shortfallPaise,
      data: { takeoverId: t.id, kind: 'SHORTFALL', amountPaise: i.shortfallPaise, reason: i.reason },
    });
    await createActionItem(tx, {
      kind: 'takeover.shortfall', assigneeRole: 'OH', branchId: t.branchId, entityType: 'takeover', entityId: t.id, href: `/takeovers/${t.id}`,
      params: { ref: t.ref }, dedupeKey: `takeover.shortfall:${t.id}`,
    });
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'takeover.shortfall_requested', entityType: 'takeover', entityId: t.id, after: { requestId: r.requestId, shortfallPaise: i.shortfallPaise }, reason: i.reason, ip: actor.ip });
    return { requestId: r.requestId, ref: r.ref };
  });
}

/** The approved (COMPLETED, not withdrawn) shortfall allowance of a takeover, paise (0 when none). */
export async function approvedShortfallPaise(db: DbOrTx, takeoverId: string): Promise<{ paise: bigint; requestId: string | null }> {
  const rows = await db.select({ id: requests.id, amount: requests.amountPaise, withdrawnAt: requests.withdrawnAt }).from(requests)
    .where(and(eq(requests.type, 'TAKEOVER_EXCEPTION'), eq(requests.status, 'COMPLETED'), sql`${requests.data}->>'takeoverId' = ${takeoverId}`, sql`${requests.data}->>'kind' = 'SHORTFALL'`));
  const ok = rows.filter((r) => !r.withdrawnAt).sort((a, b) => (b.amount! > a.amount! ? 1 : -1))[0];
  return ok ? { paise: ok.amount ?? 0n, requestId: ok.id } : { paise: 0n, requestId: null };
}

/**
 * takeover.convert (the raiser's roles) — SL 5#14: the lender's closing figure on the day is above what Settings let
 * Accounts pay (takeover.overpayTolerance). The case goes back for approval of the day's figure: a TAKEOVER_EXCEPTION
 * kind OVERPAY for the excess over the approved figure; once approved, Accounts may pay up to that figure.
 */
export async function requestOverpayApproval(db: DbOrTx, actor: Actor, input: unknown): Promise<{ requestId: string; ref: string }> {
  const i = parseInput(z.object({ lenderLoanId: z.uuid(), dayFigurePaise: z.string().regex(/^[1-9]\d*$/, 'Enter the amount'), reason: z.string().trim().min(3).max(500) }), input);
  return db.transaction(async (tx) => {
    const [x] = await tx.select().from(takeoverLenderLoans).where(eq(takeoverLenderLoans.id, i.lenderLoanId));
    if (!x) throw new NotFoundError('This lender loan was not found.');
    const [t] = await tx.select().from(takeovers).where(eq(takeovers.id, x.takeoverId)).for('update');
    assertCan(actor, 'takeover.convert', { branchId: t!.branchId });
    if (!['APPROVED', 'PAYING'].includes(t!.status) || x.approved !== true || x.payoutId) throw new ConflictError('Only an approved lender loan not yet paid takes a new figure.');
    const approved = lineApprovedPaise(x);
    const day = BigInt(i.dayFigurePaise);
    const over = overpayAllowed(approved, day, takeoverSettingsSnapshotSchema.parse(t!.settingsSnapshot).overpayTolerance);
    if (over.allowed) throw new ValidationError('This figure is within what Settings let Accounts pay; no approval is needed.', { dayFigurePaise: 'Within the allowance' });
    const [open] = await tx.select({ id: requests.id }).from(requests).where(and(eq(requests.type, 'TAKEOVER_EXCEPTION'), inArray(requests.status, ['PENDING', 'RETURNED']),
      sql`${requests.data}->>'kind' = 'OVERPAY'`, sql`${requests.data}->>'lenderLoanId' = ${x.id}`));
    if (open) throw new ConflictError('A request for this lender loan\'s figure is already waiting.');
    const excess = (day - approved).toString();
    const r = await raiseRequest(tx, actor, {
      type: 'TAKEOVER_EXCEPTION', customerId: t!.customerId, amountPaise: excess,
      data: { takeoverId: t!.id, kind: 'OVERPAY', amountPaise: excess, reason: i.reason, lenderLoanId: x.id, dayFigurePaise: i.dayFigurePaise },
    });
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'takeover.overpay_requested', entityType: 'takeover', entityId: t!.id, after: { requestId: r.requestId, lenderLoanId: x.id, approvedPaise: approved, dayFigurePaise: day }, reason: i.reason, ip: actor.ip });
    return { requestId: r.requestId, ref: r.ref };
  });
}
