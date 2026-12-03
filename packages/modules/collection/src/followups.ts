// Stage 6 · C — the call / visit log and promises (PDF §10.1 steps 5–6). One log per contact: channel, outcome (DV 6.099),
// the loans it is about, a note where required (DV 6.102), a call-back time (DV 6.101), a promise (DV 6.120–6.127), the
// phone's location for a visit (DV 6.106). Same business day only (DV 6.108); never edited (DV 6.109). "Says paid
// earlier" → Accounts trace it (DV 6.103); "disputes the amount" → a complaint (DV 6.104). Promises are settled by the
// promises watch: kept once paid in full across the promised loans by any mode, broken N hours after the promised time.
import { z } from 'zod';
import {
  and, desc, eq, gte, inArray, isNull, sql, complaints, followUps, loans, promises, riskBandTasks, staff, type DbOrTx, type Tx,
} from '@mmgc/db';
import { FOLLOW_UP_CHANNELS, FOLLOW_UP_OUTCOMES, UNREACHED_OUTCOMES, addDays, formatINR, promiseVerdict, todayIST } from '@mmgc/domain';
import { loanDues } from '@mmgc/lending';
import {
  ForbiddenError, ValidationError, assertCan, can, createActionItem, getSetting, parseInput, recordAudit, type Actor,
} from '@mmgc/platform';
import { currentCollector, isCollectionHead } from './lists';

const istDate = (d: Date) => todayIST(d);
const istHhmm = (d: Date) => new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: false }).format(d);

/** The outcomes a collector picks from: the built-ins and the MD's additions, each with whether a note is needed. */
export async function outcomeChoices(db: DbOrTx): Promise<{ code: string; label: string | null; needsNote: boolean }[]> {
  const o = await getSetting(db, 'collection.outcomes');
  const needs = new Set(o.noteRequiredFor);
  return [
    ...FOLLOW_UP_OUTCOMES.map((code) => ({ code, label: null, needsNote: needs.has(code) })),
    ...o.extra.map((x) => ({ code: x.code, label: x.label, needsNote: needs.has(x.code) })),
  ];
}

const logSchema = z.object({
  customerId: z.string().uuid(),
  loanIds: z.array(z.string().uuid()).min(1, 'Choose the loans this is about').max(50),
  channel: z.enum(FOLLOW_UP_CHANNELS, 'Choose how you contacted the customer'),
  outcome: z.string().regex(/^[A-Z][A-Z0-9_]{1,29}$/, 'Choose an outcome'),
  note: z.string().trim().max(1000).optional(),
  nextFollowUpAt: z.string().datetime({ offset: true }).optional(),
  promise: z.object({
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Enter the promised date'),
    time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).optional(),
    amountPaise: z.string().regex(/^\d+$/, 'Enter the promised amount'),
  }).strict().optional(),
  geo: z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180), accuracyM: z.number().int().min(0).max(100_000).optional() }).strict().optional(),
  deviceAt: z.string().datetime({ offset: true }).optional(),
}).strict();

export interface LoggedFollowUp { id: string; promiseId: string | null; complaintId: string | null }

/** collection.log — record one contact. */
export async function logFollowUp(db: DbOrTx, actor: Actor, input: unknown, now = new Date()): Promise<LoggedFollowUp> {
  assertCan(actor, 'collection.log');
  const v = parseInput(logSchema, input);
  const today = istDate(now);
  const [choices, cfg] = await Promise.all([outcomeChoices(db), getSetting(db, 'collection.promises')]);
  const choice = choices.find((c) => c.code === v.outcome);
  if (!choice) throw new ValidationError('Choose an outcome from the list.', { outcome: 'Choose an outcome' });
  const note = v.note?.trim() || null;
  if (choice.needsNote && !note) throw new ValidationError('Type a note for this outcome.', { note: 'A note is needed for this outcome' });
  // DV 6.108: same day only (an entry made offline keeps its real time, but must be today's).
  const deviceAt = v.deviceAt ? new Date(v.deviceAt) : null;
  if (deviceAt && istDate(deviceAt) !== today) throw new ValidationError('A call or visit can be logged only on the day it happened.', { deviceAt: 'Only today' });

  // The loans must be the customer's live loans.
  const ls = await db.select({ id: loans.id, customerId: loans.customerId, status: loans.status }).from(loans).where(inArray(loans.id, v.loanIds));
  if (ls.length !== new Set(v.loanIds).size || ls.some((l) => l.customerId !== v.customerId || l.status === 'CLOSED')) {
    throw new ValidationError('Choose this customer\'s open loans.', { loanIds: 'Choose this customer\'s open loans' });
  }
  // DV 6.091: a collector logs only a note for a customer who is not on their own list.
  const own = await currentCollector(db, v.customerId);
  const plainCollector = actor.roles.every((r) => r === 'COLLECTION') && !(await isCollectionHead(db, actor.staffId));
  if (plainCollector && own !== actor.staffId && (v.outcome !== 'OTHER' || v.promise)) {
    throw new ForbiddenError('This customer is not on your list: you can add a note (outcome "Other") only.');
  }

  const nextAt = v.nextFollowUpAt ? new Date(v.nextFollowUpAt) : null;
  if (v.outcome === 'CALL_BACK' && !nextAt) throw new ValidationError('Choose when to call back.', { nextFollowUpAt: 'Choose a date and time' });
  if (nextAt && nextAt.getTime() <= now.getTime()) throw new ValidationError('The next follow-up must be later than now.', { nextFollowUpAt: 'Choose a later time' });

  let promiseDue: Date | null = null;
  let promiseAmount = 0n;
  if (v.outcome === 'PROMISED' && !v.promise) throw new ValidationError('Enter the promised date and amount.', { promise: 'Enter the promise' });
  if (v.promise) {
    if (v.outcome !== 'PROMISED') throw new ValidationError('A promise goes with the outcome "Promised to pay".', { outcome: 'Choose "Promised to pay"' });
    if (v.promise.date < today || v.promise.date > addDays(today, cfg.maxDaysAhead)) {
      throw new ValidationError(`A promise can be for today or up to ${cfg.maxDaysAhead} days ahead.`, { 'promise.date': 'Pick a nearer date' });
    }
    promiseDue = new Date(`${v.promise.date}T${v.promise.time ?? cfg.noTimeMeans}:00+05:30`);
    if (promiseDue.getTime() <= now.getTime()) throw new ValidationError('The promised time has already passed.', { 'promise.time': 'Pick a later time' });
    promiseAmount = BigInt(v.promise.amountPaise);
    if (promiseAmount <= 0n) throw new ValidationError('Enter the promised amount.', { 'promise.amountPaise': 'Enter the amount' });
    if (cfg.mustCoverInterest) {
      let interest = 0n;
      for (const id of v.loanIds) {
        try {
          interest += (await loanDues(db, id, today)).due.filter((d) => d.bucket === 'INTEREST').reduce((a, d) => a + d.paise, 0n);
        } catch {
          // A loan whose dues cannot be read sets no floor (its own alert says so).
        }
      }
      if (promiseAmount < interest) {
        throw new ValidationError(`The promise must cover at least the interest due (${formatINR(interest)}).`, { 'promise.amountPaise': `At least ${formatINR(interest)}` });
      }
    }
  }

  return db.transaction(async (tx) => {
    let complaintId: string | null = null;
    if (v.outcome === 'DISPUTES') {
      // DV 6.104: logged as a complaint (owner chosen on the complaints screen; deadline per collection.promises).
      const [c] = await tx.insert(complaints).values({
        customerId: v.customerId, category: 'PAYMENT', description: note ?? 'Disputes the amount due', ownerStaffId: null,
        dueDate: addDays(today, cfg.disputeComplaintDays), createdBy: actor.staffId,
      }).returning({ id: complaints.id });
      complaintId = c!.id;
      await tx.execute(sql`INSERT INTO customer_events (customer_id, kind, actor_staff_id, entity_type, entity_id, summary)
        VALUES (${v.customerId}, 'COMPLAINT_RAISED', ${actor.staffId}, 'complaint', ${complaintId}, ${JSON.stringify({ category: 'PAYMENT', dueDate: addDays(today, cfg.disputeComplaintDays), from: 'collection' })}::jsonb)`);
    }
    const [f] = await tx.insert(followUps).values({
      customerId: v.customerId, loanIds: [...new Set(v.loanIds)], channel: v.channel, outcome: v.outcome, note, nextFollowUpAt: nextAt,
      geoLat: v.geo?.lat ?? null, geoLng: v.geo?.lng ?? null, geoAccuracyM: v.geo?.accuracyM ?? null, deviceAt, staffId: actor.staffId, businessDate: today, complaintId,
    }).returning({ id: followUps.id });
    let promiseId: string | null = null;
    if (promiseDue) {
      const [p] = await tx.insert(promises).values({
        customerId: v.customerId, loanIds: [...new Set(v.loanIds)], amountPaise: promiseAmount, dueAt: promiseDue, followUpId: f!.id, createdBy: actor.staffId,
      }).returning({ id: promises.id });
      promiseId = p!.id;
      // DV 6.128: more than N promises in a calendar month → the collection head is told.
      const monthStart = `${today.slice(0, 7)}-01`;
      const { n } = ((await tx.execute(sql`SELECT count(*)::int AS n FROM promises WHERE customer_id = ${v.customerId} AND created_at >= ${new Date(`${monthStart}T00:00:00+05:30`)}`)).rows as { n: number }[])[0]!;
      if (n > cfg.perMonthBeforeEscalation) {
        for (const h of await heads(tx)) {
          await createActionItem(tx, { kind: 'collection.manyPromises', assigneeStaffId: h, entityType: 'customer', entityId: v.customerId, href: `/customers/${v.customerId}`, params: { count: n }, dedupeKey: `collection.manyPromises:${v.customerId}:${today.slice(0, 7)}:${n}:${h}` });
        }
      }
    }
    if (v.outcome === 'SAYS_PAID') {
      const [c] = (await tx.execute(sql`SELECT branch_id FROM customers WHERE id = ${v.customerId}`)).rows as { branch_id: string }[];
      await createActionItem(tx, {
        kind: 'collection.paymentTrace', assigneeRole: 'ACCOUNTS', branchId: c!.branch_id, entityType: 'customer', entityId: v.customerId, href: `/customers/${v.customerId}`,
        params: { note: note ?? '' }, dedupeKey: `collection.paymentTrace:${f!.id}`, dueAt: new Date(now.getTime() + cfg.paymentTraceHours * 3_600_000),
      });
    }
    // Today's list item is done; a broken promise's follow-up item closes; an open band task stops repeating (DV 6.021).
    await tx.execute(sql`UPDATE collection_list_items SET done_at = ${now}, done_by = ${actor.staffId}
      WHERE customer_id = ${v.customerId} AND business_date = ${today} AND done_at IS NULL`);
    await tx.execute(sql`UPDATE action_items SET done_at = now() WHERE kind IN ('collection.promiseBroken', 'risk.bandTask') AND done_at IS NULL
      AND ((entity_type = 'customer' AND entity_id = ${v.customerId}::text)
        OR (entity_type = 'risk_band_task' AND entity_id IN (SELECT id::text FROM risk_band_tasks WHERE customer_id = ${v.customerId} AND closed_at IS NULL)))`);
    await tx.update(riskBandTasks).set({ lastRemindedAt: now }).where(and(eq(riskBandTasks.customerId, v.customerId), isNull(riskBandTasks.closedAt)));
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'collection.followUp', entityType: 'customer', entityId: v.customerId,
      after: { followUpId: f!.id, channel: v.channel, outcome: v.outcome, loanIds: v.loanIds, promiseId, complaintId }, ip: actor.ip,
    });
    return { id: f!.id, promiseId, complaintId };
  });
}

async function heads(tx: DbOrTx): Promise<string[]> {
  return (await tx.select({ id: staff.id }).from(staff).where(and(eq(staff.department, 'COLLECTION'), eq(staff.isDepartmentHead, true), eq(staff.active, true)))).map((h) => h.id);
}

/** Worker (every 10 min): settle open promises — kept when paid in full, broken N hours after the promised time. */
export async function runPromisesWatch(db: DbOrTx, now = new Date()): Promise<{ kept: number; broken: number }> {
  const cfg = await getSetting(db, 'collection.promises');
  const open = await db.select().from(promises).where(eq(promises.status, 'OPEN'));
  let kept = 0;
  let broken = 0;
  for (const p of open) {
    const { paid } = ((await db.execute(sql`
      SELECT COALESCE(sum(amount_paise), 0)::text AS paid FROM payments
       WHERE loan_id IN (${sql.join(p.loanIds.map((id) => sql`${id}::uuid`), sql`, `)}) AND reversed_at IS NULL AND received_at >= ${p.createdAt}`)).rows as { paid: string }[])[0]!;
    const verdict = promiseVerdict(p, BigInt(paid), now, cfg.graceHours);
    if (verdict === 'OPEN') continue;
    await db.transaction(async (tx: Tx) => {
      const [row] = await tx.update(promises).set({ status: verdict, settledAt: now, paidPaise: BigInt(paid) })
        .where(and(eq(promises.id, p.id), eq(promises.status, 'OPEN'))).returning({ id: promises.id });
      if (!row || verdict === 'KEPT') return;
      // DV 6.129 / 6.130: the collector follows up within N hours; the head after M broken, the OH after K (last 30 days).
      const collector = (await currentCollector(tx, p.customerId)) ?? p.createdBy;
      const [c] = (await tx.execute(sql`SELECT branch_id FROM customers WHERE id = ${p.customerId}`)).rows as { branch_id: string }[];
      const params = { amount: formatINR(p.amountPaise), paid: formatINR(BigInt(paid)), date: istDate(p.dueAt), time: istHhmm(p.dueAt) };
      await createActionItem(tx, {
        kind: 'collection.promiseBroken', assigneeStaffId: collector, entityType: 'customer', entityId: p.customerId, href: `/customers/${p.customerId}`,
        params, dedupeKey: `collection.promiseBroken:${p.id}`, dueAt: new Date(now.getTime() + cfg.followUpHours * 3_600_000),
      });
      const { n } = ((await tx.execute(sql`SELECT count(*)::int AS n FROM promises WHERE customer_id = ${p.customerId} AND status = 'BROKEN' AND settled_at >= ${new Date(now.getTime() - 30 * 86_400_000)}`)).rows as { n: number }[])[0]!;
      const copy = { ...params, count: n };
      if (n >= cfg.brokenToDeptHead) {
        for (const h of await heads(tx)) {
          await createActionItem(tx, { kind: 'collection.promiseBrokenCopy', assigneeStaffId: h, entityType: 'customer', entityId: p.customerId, href: `/customers/${p.customerId}`, params: copy, dedupeKey: `collection.promiseBrokenCopy:${p.id}:${h}` });
        }
      }
      if (n >= cfg.brokenToOh) {
        await createActionItem(tx, { kind: 'collection.promiseBrokenCopy', assigneeRole: 'OH', branchId: c!.branch_id, entityType: 'customer', entityId: p.customerId, href: `/customers/${p.customerId}`, params: copy, dedupeKey: `collection.promiseBrokenCopy:${p.id}:OH` });
      }
    });
    if (verdict === 'KEPT') kept++;
    else broken++;
  }
  return { kept, broken };
}

/** A customer's contact history (newest first) with their promises — Customer 360 and the collector's card. */
export async function customerFollowUps(db: DbOrTx, actor: Actor, customerId: string, limit = 30): Promise<{
  followUps: { id: string; at: Date; channel: string; outcome: string; note: string | null; staffName: string | null; nextFollowUpAt: Date | null; visit: boolean }[];
  promises: { id: string; amountPaise: bigint; dueAt: Date; status: string; paidPaise: bigint | null }[];
}> {
  if (!can(actor, 'collection.view.own') && !can(actor, 'collection.view.all') && !can(actor, 'collection.log')) {
    throw new ForbiddenError('You cannot see the collection history.');
  }
  const fs = await db.select({ f: followUps, staffName: staff.name }).from(followUps).leftJoin(staff, eq(staff.id, followUps.staffId))
    .where(eq(followUps.customerId, customerId)).orderBy(desc(followUps.createdAt)).limit(limit);
  const ps = await db.select().from(promises).where(eq(promises.customerId, customerId)).orderBy(desc(promises.createdAt)).limit(limit);
  return {
    followUps: fs.map(({ f, staffName }) => ({ id: f.id, at: f.deviceAt ?? f.createdAt, channel: f.channel, outcome: f.outcome, note: f.note, staffName, nextFollowUpAt: f.nextFollowUpAt, visit: f.geoLat !== null })),
    promises: ps.map((p) => ({ id: p.id, amountPaise: p.amountPaise, dueAt: p.dueAt, status: p.status, paidPaise: p.paidPaise })),
  };
}

/** For the morning build: customers with a promise due today, a promise broken lately and not followed up, a call-back due. */
export async function listSignals(db: DbOrTx, today: string, followUpHours: number, now: Date): Promise<{
  promised: Map<string, string[]>; broken: Map<string, string[]>; callBack: Map<string, string[]>;
  lastContact: Map<string, { reachedAt: Date | null; recentOutcomes: string[] }>;
  tracing: Set<string>;
}> {
  const dayStart = new Date(`${today}T00:00:00+05:30`);
  const dayEnd = new Date(`${addDays(today, 1)}T00:00:00+05:30`);
  const promised = new Map<string, string[]>();
  for (const p of await db.select({ c: promises.customerId, l: promises.loanIds }).from(promises)
    .where(and(eq(promises.status, 'OPEN'), gte(promises.dueAt, dayStart), sql`${promises.dueAt} < ${dayEnd}`))) promised.set(p.c, p.l);
  const broken = new Map<string, string[]>();
  for (const p of (await db.execute(sql`
    SELECT p.customer_id, p.loan_ids FROM promises p WHERE p.status = 'BROKEN' AND p.settled_at >= ${new Date(now.getTime() - Math.max(followUpHours, 24) * 3_600_000)}
       AND NOT EXISTS (SELECT 1 FROM follow_ups f WHERE f.customer_id = p.customer_id AND f.created_at > p.settled_at)`)).rows as { customer_id: string; loan_ids: string[] }[]) {
    broken.set(p.customer_id, p.loan_ids);
  }
  const callBack = new Map<string, string[]>();
  const lastContact = new Map<string, { reachedAt: Date | null; recentOutcomes: string[] }>();
  type FRow = { customer_id: string; loan_ids: string[]; outcome: string; next_follow_up_at: string | Date | null; created_at: string | Date; rn: string | number };
  const rows = (await db.execute(sql`
    SELECT customer_id, loan_ids, outcome, next_follow_up_at, created_at,
           row_number() OVER (PARTITION BY customer_id ORDER BY created_at DESC) AS rn
      FROM follow_ups WHERE created_at >= ${new Date(now.getTime() - 120 * 86_400_000)}`)).rows as FRow[];
  for (const r of rows) {
    const rn = Number(r.rn);
    const lc = lastContact.get(r.customer_id) ?? { reachedAt: null, recentOutcomes: [] };
    if (rn <= 10) lc.recentOutcomes.push(r.outcome);
    if (!lc.reachedAt && !UNREACHED_OUTCOMES.includes(r.outcome)) lc.reachedAt = new Date(r.created_at);
    lastContact.set(r.customer_id, lc);
    if (rn === 1 && r.next_follow_up_at && new Date(r.next_follow_up_at) < dayEnd) callBack.set(r.customer_id, r.loan_ids);
  }
  const tracing = new Set(((await db.execute(sql`SELECT DISTINCT entity_id FROM action_items WHERE kind = 'collection.paymentTrace' AND done_at IS NULL AND entity_id IS NOT NULL`)).rows as { entity_id: string }[]).map((r) => r.entity_id));
  return { promised, broken, callBack, lastContact, tracing };
}

