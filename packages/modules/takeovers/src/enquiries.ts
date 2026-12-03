// Stage 5 · A — takeover enquiries that never reached approval (DV 5.143, 5.144): lender (from the list or typed), amount
// and the drop reason from takeover.lists. Append-only; the intelligence report (E) counts them.
import { and, desc, eq, takeoverEnquiries, type DbOrTx } from '@mmgc/db';
import { recordEnquiryInputSchema } from '@mmgc/domain';
import { NotFoundError, ValidationError, assertCan, can, getSetting, parseInput, recordAudit, type Actor } from '@mmgc/platform';

/** takeover.raise — one enquiry, with the drop reason (its note when the reason asks for one). */
export async function recordEnquiry(db: DbOrTx, actor: Actor, input: unknown): Promise<{ enquiryId: string }> {
  assertCan(actor, 'takeover.raise');
  const inp = parseInput(recordEnquiryInputSchema, input);
  if (!can(actor, 'takeover.raise', { branchId: inp.branchId })) throw new NotFoundError('This branch was not found.');
  const lists = await getSetting(db, 'takeover.lists');
  const reason = lists.dropReasons.find((r) => r.code === inp.dropReasonCode);
  if (!reason) throw new ValidationError('Choose why the enquiry did not go ahead.');
  if (reason.needsNote && !(inp.note ?? '').trim()) throw new ValidationError('Write a short note for this reason.', { note: 'Write a short note' });
  return db.transaction(async (tx) => {
    const [e] = await tx.insert(takeoverEnquiries).values({
      customerId: inp.customerId, branchId: inp.branchId, lenderId: inp.lenderId, lenderName: inp.lenderId ? null : inp.lenderName,
      amountPaise: inp.amountPaise === null ? null : BigInt(inp.amountPaise), dropReasonCode: inp.dropReasonCode, note: inp.note || null, recordedBy: actor.staffId,
    }).returning({ id: takeoverEnquiries.id });
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'takeover.enquiry_recorded', entityType: 'takeover_enquiry', entityId: e!.id,
      after: { dropReasonCode: inp.dropReasonCode, amountPaise: inp.amountPaise, lenderId: inp.lenderId }, ip: actor.ip,
    });
    return { enquiryId: e!.id };
  });
}

/** takeover.view — the latest enquiries of the caller's branch. */
export async function listEnquiries(db: DbOrTx, actor: Actor) {
  assertCan(actor, 'takeover.view');
  return db.select().from(takeoverEnquiries).where(and(eq(takeoverEnquiries.branchId, actor.branchId))).orderBy(desc(takeoverEnquiries.createdAt)).limit(50);
}
