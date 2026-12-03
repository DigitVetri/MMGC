// Stage 5 · C — the gold is worth less than what was paid (takeover.shortfall, SL 5#10). Only MD_EXCEPTION is built: a
// TAKEOVER_EXCEPTION (kind SHORTFALL) whose approval lets the loan be booked above the scheme's eligible amount by up to
// the approved figure (convertToLoan uses it). Other rules are refused with a plain message until built.
import { eq, requests, takeovers, type DbOrTx } from '@mmgc/db';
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
