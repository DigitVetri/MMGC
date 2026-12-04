// Stage 10 · A — how the AI reader did. At read time each value's sha256 is kept (never the value); when a person confirms,
// each field is recorded as CONFIRMED (kept as read), CORRECTED (changed) or UNREAD (nothing read). A document type whose
// month runs over ai.accuracy's corrected share pauses (the reader refuses it, staff type by hand) until an MD resumes it.
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { aiFieldOutcomes, aiTypePauses, and, eq, isNull, sql, type DbOrTx } from '@mmgc/db';
import { normaliseAiValue, todayIST } from '@mmgc/domain';
import { ConflictError, NotFoundError, assertCan, completeActionItemsByDedupeKey, createActionItem, getSetting, parseInput, recordAudit, type Actor } from '@mmgc/platform';

export const hashAiValue = (v: string | null | undefined) => createHash('sha256').update(normaliseAiValue(v)).digest('hex');
const EMPTY = hashAiValue('');

/** Refuses a read of a paused type. */
export async function assertTypeNotPaused(db: DbOrTx, docType: string) {
  const [p] = await db.select().from(aiTypePauses).where(and(eq(aiTypePauses.docType, docType), isNull(aiTypePauses.resumedAt)));
  if (p) throw new ConflictError(`AI reading of this kind of document is paused (${p.correctedPct} % of its fields were corrected in ${p.month}). Type the details by hand; an MD can resume it.`);
}

/** Refuses a read beyond the person's daily limit (ai.readLimits). Counts the reader's audit rows. */
export async function assertDailyReads(db: DbOrTx, actor: Actor) {
  const { perDay } = (await getSetting(db, 'ai.readLimits'))!;
  const [{ n }] = (await db.execute(sql`SELECT count(*)::int AS n FROM audit_log WHERE actor_staff_id = ${actor.staffId} AND action = 'document.aiRead'
    AND (at AT TIME ZONE 'Asia/Kolkata')::date = ${todayIST()}`)).rows as [{ n: number }];
  if (n >= perDay) throw new ConflictError(`You have used the AI reader ${perDay} times today. Enter the details by hand.`);
}

/** At confirmation: one outcome per field the AI read; then pause the type if its month is over the line. */
export async function recordReaderOutcomes(
  tx: DbOrTx, actor: Actor, input: { docType: string; entityId: string; hashes: Record<string, string>; confidence: Record<string, number>; confirmed: Record<string, string | null> },
) {
  const rows = Object.entries(input.hashes).map(([field, h]) => {
    const typed = hashAiValue(input.confirmed[field]);
    const outcome = h === EMPTY ? 'UNREAD' : typed === h ? 'CONFIRMED' : 'CORRECTED';
    return { helper: 'READER', docType: input.docType, field, outcome, confidence: Math.round((input.confidence[field] ?? 0) * 100), staffId: actor.staffId, entityId: input.entityId };
  });
  if (!rows.length) return;
  await tx.insert(aiFieldOutcomes).values(rows);
  const month = todayIST().slice(0, 7);
  const { pauseAbovePct, minFields } = (await getSetting(tx, 'ai.accuracy'))!;
  const [m] = (await tx.execute(sql`SELECT count(*)::int AS n, count(*) FILTER (WHERE outcome = 'CORRECTED')::int AS c FROM ai_field_outcomes
    WHERE doc_type = ${input.docType} AND outcome <> 'UNREAD' AND to_char(at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM') = ${month}`)).rows as { n: number; c: number }[];
  if (!m || m.n < minFields) return;
  const pct = Math.round((m.c * 100) / m.n);
  if (pct <= pauseAbovePct) return;
  const [p] = await tx.insert(aiTypePauses).values({ docType: input.docType, month, correctedPct: pct }).onConflictDoNothing().returning({ id: aiTypePauses.id });
  if (!p) return;
  await createActionItem(tx, { kind: 'ai.typePaused', assigneeRole: 'MD', entityType: 'ai_type_pause', entityId: p.id, href: '/ai/usage', params: { type: input.docType, pct: String(pct) }, dedupeKey: `ai.typePaused:${p.id}` });
  await recordAudit(tx, { actorStaffId: null, action: 'ai.type_paused', entityType: 'ai_type_pause', entityId: p.id, after: { docType: input.docType, month, correctedPct: pct } });
}

/** ai.resume — an MD resumes a paused type, with a reason. */
export async function resumeAiType(db: DbOrTx, actor: Actor, input: { pauseId: string; reason: string }) {
  assertCan(actor, 'ai.resume');
  const v = parseInput(z.object({ pauseId: z.string().uuid(), reason: z.string().trim().min(5).max(300) }), input);
  return db.transaction(async (tx) => {
    const r = await tx.update(aiTypePauses).set({ resumedBy: actor.staffId, resumedAt: new Date(), resumeReason: v.reason })
      .where(and(eq(aiTypePauses.id, v.pauseId), isNull(aiTypePauses.resumedAt))).returning();
    if (!r.length) throw new NotFoundError('This pause was not found or is already resumed.');
    await completeActionItemsByDedupeKey(tx, `ai.typePaused:${v.pauseId}`);
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'ai.type_resumed', entityType: 'ai_type_pause', entityId: v.pauseId, reason: v.reason, ip: actor.ip });
  });
}

/** ai.usage.view — one month: per helper and type, fields read and corrected; pauses; calls, tokens and failures. */
export async function aiUsage(db: DbOrTx, actor: Actor, month: string) {
  assertCan(actor, 'ai.usage.view');
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new ConflictError('Choose a month.');
  const accuracy = (await db.execute(sql`SELECT helper, doc_type, count(*)::int AS fields,
      count(*) FILTER (WHERE outcome = 'CORRECTED')::int AS corrected, count(*) FILTER (WHERE outcome = 'UNREAD')::int AS unread, count(DISTINCT entity_id)::int AS reads
    FROM ai_field_outcomes WHERE to_char(at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM') = ${month} GROUP BY helper, doc_type ORDER BY helper, doc_type`)).rows as {
    helper: string; doc_type: string; fields: number; corrected: number; unread: number; reads: number;
  }[];
  const calls = (await db.execute(sql`SELECT purpose::text, count(*)::int AS calls, count(*) FILTER (WHERE outcome <> 'OK')::int AS failed,
      coalesce(sum(tokens_in), 0)::int AS tokens_in, coalesce(sum(tokens_out), 0)::int AS tokens_out, round(avg(latency_ms))::int AS avg_ms
    FROM ai_calls WHERE to_char(created_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM') = ${month} GROUP BY purpose ORDER BY purpose`)).rows as {
    purpose: string; calls: number; failed: number; tokens_in: number; tokens_out: number; avg_ms: number;
  }[];
  const pauses = (await db.execute(sql`SELECT p.id, p.doc_type, p.month, p.corrected_pct, p.paused_at, p.resumed_at, p.resume_reason, s.name AS resumed_by
    FROM ai_type_pauses p LEFT JOIN staff s ON s.id = p.resumed_by ORDER BY p.paused_at DESC LIMIT 50`)).rows as {
    id: string; doc_type: string; month: string; corrected_pct: number; paused_at: Date; resumed_at: Date | null; resume_reason: string | null; resumed_by: string | null;
  }[];
  return { accuracy, calls, pauses };
}
