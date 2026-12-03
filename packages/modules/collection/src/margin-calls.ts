// Stage 6 · E1 — margin calls (PDF §10.1 step 7). The revaluation raises one per loan whose LTV (the scope's subject) meets
// marginCall.trigger; what is asked (a part payment, or 916 gold) brings the loan's own LTV under marginCall.cure. The OH
// approves the notice (DV 6.136) — the deadline starts then; the collector sends the MD-approved wording on WhatsApp;
// extensions are recorded rows (6.143); back under the cure level closes it by itself (DV 6.141); a missed deadline follows
// marginCall.terms.onLapse (6.144). Nothing is raised while a rule is unset (the MDs get one item).
import { z } from 'zod';
import {
  and, asc, counters, customerPhones, customers, desc, eq, inArray, loans, marginCallExtensions, marginCalls, messageTemplates, sql, staff,
  type DbOrTx, type Tx,
} from '@mmgc/db';
import {
  MARGIN_CALL_LIVE, addDays, belowCure, cureLtvBps, extensionAllowed, formatINR, marginCallRequirement, marginCallTriggered, renderTemplate, todayIST,
  upiLink, type LtvBandsV2, type MarginCallCure, type MarginCallStatus, type MarginCallTerms, type MarginCallTrigger,
} from '@mmgc/domain';
import {
  ConflictError, ForbiddenError, NotFoundError, ValidationError, assertCan, branchScope, can, completeActionItemsByDedupeKey, createActionItem, getSetting,
  parseInput, recordAudit, type Actor,
} from '@mmgc/platform';
import { currentCollector } from './lists';

export interface MarginCallRules { trigger: MarginCallTrigger | null; cure: MarginCallCure | null; terms: MarginCallTerms | null; automatic: boolean }

export async function marginCallRules(db: DbOrTx): Promise<MarginCallRules> {
  const trigger = await getSetting(db, 'marginCall.trigger');
  const cure = await getSetting(db, 'marginCall.cure');
  const terms = await getSetting(db, 'marginCall.terms');
  const approval = await getSetting(db, 'marginCall.noticeApproval');
  return { trigger, cure, terms, automatic: approval === 'AUTOMATIC' };
}

const dmy = (iso: string) => `${iso.slice(8, 10)}-${iso.slice(5, 7)}-${iso.slice(0, 4)}`;
const grams = (mg: bigint) => `${mg / 1000n}.${(mg % 1000n).toString().padStart(3, '0')} g`;
const SETTINGS_KEY = 'collection.marginSettings';

async function nextRef(tx: DbOrTx): Promise<string> {
  await tx.insert(counters).values({ name: 'margin_call.ref', nextValue: 1 }).onConflictDoNothing();
  const [r] = await tx.update(counters).set({ nextValue: sql`${counters.nextValue} + 1` }).where(eq(counters.name, 'margin_call.ref'))
    .returning({ issued: sql<number>`${counters.nextValue} - 1` });
  return `MC${String(r!.issued).padStart(6, '0')}`;
}

/** Inside revalueLoansInTx, before its loop: whether calls can be raised at all (an item to the MDs while a rule is unset). */
export async function marginCallContext(tx: Tx, bands: LtvBandsV2 | null): Promise<(MarginCallRules & { cureBps: number }) | null> {
  const rules = await marginCallRules(tx);
  const cureBps = rules.cure ? cureLtvBps(rules.cure, bands) : null;
  const bandsNeeded = rules.trigger !== null && rules.trigger.kind !== 'LTV_AT_LEAST' && !bands;
  if (!rules.trigger || !rules.terms || cureBps === null || bandsNeeded) {
    const missing = [!rules.trigger && 'marginCall.trigger', !rules.cure && 'marginCall.cure', !rules.terms && 'marginCall.terms', (bandsNeeded || (rules.cure && cureBps === null)) && 'ltv.bands']
      .filter(Boolean).join(', ');
    await createActionItem(tx, { kind: 'collection.marginSettings', assigneeRole: 'MD', entityType: 'setting', params: { names: missing }, dedupeKey: SETTINGS_KEY, href: '/admin/settings#margin-calls' });
    return null;
  }
  await completeActionItemsByDedupeKey(tx, SETTINGS_KEY);
  return { ...rules, cureBps };
}

/**
 * One loan's revaluation (the row just written): raise a call, or close the live one when the loan is back under the cure
 * level. `drivingLtv` is the scope's subject's LTV (the trigger); the requirement uses the loan's own owed and value.
 */
export async function applyMarginCallInTx(tx: Tx, ctx: MarginCallRules & { cureBps: number; bands: LtvBandsV2 | null; valuePerGram916Paise: bigint | null }, f: {
  loanId: string; customerId: string; branchId: string; loanNo: string; owedPaise: bigint; valuePaise: bigint | null; drivingLtv: number | null;
  revaluationId: string; now: Date;
}): Promise<'RAISED' | 'CLOSED' | null> {
  const [live] = await tx.select().from(marginCalls).where(and(eq(marginCalls.loanId, f.loanId), inArray(marginCalls.status, [...MARGIN_CALL_LIVE]))).for('update');
  if (live) {
    if (f.valuePaise === null || !belowCure(f.owedPaise, f.valuePaise, live.cureLtvBps)) return null;
    const status: MarginCallStatus = f.owedPaise < live.owedPaise ? 'MET' : 'BACK_BELOW';
    await closeCall(tx, live.id, status, { revaluationId: f.revaluationId, now: f.now, note: null });
    return 'CLOSED';
  }
  if (f.valuePaise === null || f.valuePaise <= 0n || f.drivingLtv === null || !marginCallTriggered(f.drivingLtv, ctx.trigger!, ctx.bands)) return null;
  const need = marginCallRequirement({ owedPaise: f.owedPaise, valuePaise: f.valuePaise, cureBps: ctx.cureBps, valuePerGram916Paise: ctx.valuePerGram916Paise });
  if (need.paymentPaise <= 0n) return null; // the loan itself is already under the cure level (a customer-scope trigger)
  const today = todayIST(f.now);
  const ref = await nextRef(tx);
  const [row] = await tx.insert(marginCalls).values({
    ref, loanId: f.loanId, customerId: f.customerId, branchId: f.branchId, status: ctx.automatic ? 'OPEN' : 'AWAITING_APPROVAL',
    raisedByRevaluationId: f.revaluationId, raisedAt: f.now, ltvBps: Math.round(Number(f.owedPaise * 10_000n / f.valuePaise)), cureLtvBps: ctx.cureBps,
    owedPaise: f.owedPaise, valuePaise: f.valuePaise, paymentPaise: need.paymentPaise, goldMg: need.goldMg, goldValuePaise: need.goldValuePaise,
    deadline: ctx.automatic ? addDays(today, ctx.terms!.deadlineDays) : null,
  }).returning({ id: marginCalls.id });
  const params = { ref, loanNo: f.loanNo, amount: formatINR(need.paymentPaise) };
  if (ctx.automatic) await raiseSendItem(tx, { id: row!.id, customerId: f.customerId, branchId: f.branchId, params, round: 0 });
  else {
    await createActionItem(tx, {
      kind: 'collection.marginApprove', assigneeRole: 'OH', branchId: f.branchId, entityType: 'margin_call', entityId: row!.id,
      href: `/collection/margin-calls/${row!.id}`, params, dedupeKey: `collection.marginApprove:${row!.id}`,
    });
  }
  await recordAudit(tx, { actorStaffId: null, action: 'marginCall.raised', entityType: 'margin_call', entityId: row!.id, after: { ref, loanId: f.loanId, ...need, revaluationId: f.revaluationId } });
  return 'RAISED';
}

async function raiseSendItem(tx: DbOrTx, i: { id: string; customerId: string; branchId: string; params: Record<string, string>; round: number }): Promise<void> {
  const collector = await currentCollector(tx, i.customerId);
  const to = collector ? { assigneeStaffId: collector } : { assigneeRole: 'COLLECTION' as const, branchId: i.branchId };
  await createActionItem(tx, {
    kind: 'collection.marginSend', ...to, entityType: 'margin_call', entityId: i.id, href: `/collection/margin-calls/${i.id}`, params: i.params,
    dedupeKey: `collection.marginSend:${i.id}:${i.round}`,
  });
}

async function closeItems(tx: DbOrTx, id: string): Promise<void> {
  await tx.execute(sql`UPDATE action_items SET done_at = now() WHERE kind IN ('collection.marginApprove', 'collection.marginSend') AND entity_id = ${id} AND done_at IS NULL`);
}

async function closeCall(tx: DbOrTx, id: string, status: MarginCallStatus, o: { revaluationId?: string | null; by?: string | null; now: Date; note: string | null }): Promise<void> {
  await tx.update(marginCalls).set({ status, closedAt: o.now, closedBy: o.by ?? null, closedByRevaluationId: o.revaluationId ?? null, closeNote: o.note })
    .where(eq(marginCalls.id, id));
  await closeItems(tx, id);
  await recordAudit(tx, { actorStaffId: o.by ?? null, action: 'marginCall.closed', entityType: 'margin_call', entityId: id, after: { status, revaluationId: o.revaluationId ?? null, note: o.note } });
}

async function lockCall(tx: DbOrTx, actor: Actor, id: string) {
  if (!z.uuid().safeParse(id).success) throw new NotFoundError('This margin call was not found.');
  const [c] = await tx.select().from(marginCalls).where(eq(marginCalls.id, id)).for('update');
  if (!c || !can(actor, 'marginCall.view', { branchId: c.branchId })) throw new NotFoundError('This margin call was not found.');
  return c;
}

const idSchema = z.object({ id: z.uuid() }).strict();

/** marginCall.approve (DV 6.136): the OH approves the notice — the deadline starts today; the collector is asked to send it. */
export async function approveMarginCallNotice(db: DbOrTx, actor: Actor, input: unknown): Promise<{ deadline: string }> {
  assertCan(actor, 'marginCall.approve');
  const v = parseInput(idSchema, input);
  const terms = await getSetting(db, 'marginCall.terms');
  if (!terms) throw new ValidationError('An MD must set the margin-call days in Settings first.');
  return db.transaction(async (tx) => {
    const c = await lockCall(tx, actor, v.id);
    if (!can(actor, 'marginCall.approve', { branchId: c.branchId })) throw new ForbiddenError();
    if (c.status !== 'AWAITING_APPROVAL') throw new ConflictError('This notice is not waiting for approval.');
    const deadline = addDays(todayIST(), terms.deadlineDays);
    await tx.update(marginCalls).set({ status: 'OPEN', deadline, noticeApprovedBy: actor.staffId, noticeApprovedAt: new Date() }).where(eq(marginCalls.id, c.id));
    await completeActionItemsByDedupeKey(tx, `collection.marginApprove:${c.id}`, actor.staffId);
    const [l] = await tx.select({ loanNo: loans.subHead }).from(loans).where(eq(loans.id, c.loanId));
    await raiseSendItem(tx, { id: c.id, customerId: c.customerId, branchId: c.branchId, params: { ref: c.ref, loanNo: l!.loanNo, amount: formatINR(c.paymentPaise) }, round: 0 });
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'marginCall.noticeApproved', entityType: 'margin_call', entityId: c.id, after: { deadline }, ip: actor.ip });
    return { deadline };
  });
}

/** marginCall.send: the collector sent the notice (WhatsApp, the MD-approved wording). */
export async function markMarginCallSent(db: DbOrTx, actor: Actor, input: unknown): Promise<void> {
  assertCan(actor, 'marginCall.send');
  const v = parseInput(idSchema, input);
  await db.transaction(async (tx) => {
    const c = await lockCall(tx, actor, v.id);
    if (!can(actor, 'marginCall.send', { branchId: c.branchId })) throw new ForbiddenError();
    if (c.status !== 'OPEN') throw new ConflictError('Only an open margin call is sent.');
    await tx.update(marginCalls).set({ noticeSentBy: actor.staffId, noticeSentAt: new Date() }).where(eq(marginCalls.id, c.id));
    await tx.execute(sql`UPDATE action_items SET done_at = now(), done_by = ${actor.staffId} WHERE kind = 'collection.marginSend' AND entity_id = ${c.id} AND done_at IS NULL`);
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'marginCall.noticeSent', entityType: 'margin_call', entityId: c.id, after: { secondNotice: c.secondNotice }, ip: actor.ip });
  });
}

const extendSchema = z.object({ id: z.uuid(), days: z.coerce.number().int().min(1, 'At least 1 day').max(90), reason: z.string().trim().min(3, 'Give a reason').max(500) }).strict();

/** marginCall.extend: move the deadline by `days` (6.143: only the role marginCall.terms names, up to its most days in all). */
export async function extendMarginCall(db: DbOrTx, actor: Actor, input: unknown): Promise<{ deadline: string }> {
  assertCan(actor, 'marginCall.extend');
  const v = parseInput(extendSchema, input);
  const terms = await getSetting(db, 'marginCall.terms');
  if (!terms) throw new ValidationError('An MD must set the margin-call terms in Settings first.');
  if (!actor.roles.includes(terms.extension.by)) {
    throw new ForbiddenError(terms.extension.by === 'MD' ? 'Only an MD may extend a margin call.' : 'Only the OH may extend a margin call.');
  }
  return db.transaction(async (tx) => {
    const c = await lockCall(tx, actor, v.id);
    if (c.status !== 'OPEN' || !c.deadline) throw new ConflictError('Only an open margin call is extended.');
    const [used] = await tx.select({ d: sql<number>`coalesce(sum(${marginCallExtensions.days}), 0)::int` }).from(marginCallExtensions).where(eq(marginCallExtensions.marginCallId, c.id));
    if (!extensionAllowed(terms, used?.d ?? 0, v.days)) {
      throw new ValidationError(`At most ${terms.extension.maxDays} days in all may be given (${used?.d ?? 0} given).`, { days: 'Too many days' });
    }
    const deadline = addDays(c.deadline, v.days);
    await tx.insert(marginCallExtensions).values({ marginCallId: c.id, fromDeadline: c.deadline, toDeadline: deadline, days: v.days, reason: v.reason, createdBy: actor.staffId });
    await tx.update(marginCalls).set({ deadline }).where(eq(marginCalls.id, c.id));
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'marginCall.extended', entityType: 'margin_call', entityId: c.id, after: { from: c.deadline, to: deadline, days: v.days }, reason: v.reason, ip: actor.ip });
    return { deadline };
  });
}

/**
 * The watch (worker, hourly): calls of closed loans close; the day before the deadline the collector is reminded; past
 * the deadline, a second notice (once, when marginCall.terms says so) or LAPSED with an item to the OH and the MDs.
 */
export async function runMarginCallWatch(db: DbOrTx, now = new Date()): Promise<{ closed: number; near: number; secondNotices: number; lapsed: number }> {
  const out = { closed: 0, near: 0, secondNotices: 0, lapsed: 0 };
  const today = todayIST(now);
  const terms = await getSetting(db, 'marginCall.terms');
  const live = await db.select({ c: marginCalls, loanStatus: loans.status, loanNo: loans.subHead }).from(marginCalls).innerJoin(loans, eq(loans.id, marginCalls.loanId))
    .where(inArray(marginCalls.status, [...MARGIN_CALL_LIVE])).orderBy(asc(marginCalls.raisedAt));
  for (const { c, loanStatus, loanNo } of live) {
    await db.transaction(async (tx) => {
      const [cur] = await tx.select().from(marginCalls).where(eq(marginCalls.id, c.id)).for('update');
      if (!cur || !(MARGIN_CALL_LIVE as readonly string[]).includes(cur.status)) return;
      const params = { ref: cur.ref, loanNo, amount: formatINR(cur.paymentPaise), deadline: cur.deadline ? dmy(cur.deadline) : '' };
      if (loanStatus === 'CLOSED') { await closeCall(tx, cur.id, 'LOAN_CLOSED', { now, note: null }); out.closed++; return; }
      if (cur.status !== 'OPEN' || !cur.deadline) return;
      if (cur.deadline >= today && cur.deadline <= addDays(today, 1)) {
        const collector = await currentCollector(tx, cur.customerId);
        const to = collector ? { assigneeStaffId: collector } : { assigneeRole: 'COLLECTION' as const, branchId: cur.branchId };
        const item = await createActionItem(tx, { kind: 'collection.marginNear', ...to, entityType: 'margin_call', entityId: cur.id, href: `/collection/margin-calls/${cur.id}`, params, dedupeKey: `collection.marginNear:${cur.id}:${cur.deadline}` });
        if (item) out.near++;
        return;
      }
      if (cur.deadline >= today || !terms) return;
      if (terms.onLapse.kind === 'SECOND_NOTICE' && cur.secondNotice === 0) {
        const deadline = addDays(today, terms.onLapse.days);
        await tx.update(marginCalls).set({ deadline, secondNotice: 1, noticeSentAt: null, noticeSentBy: null }).where(eq(marginCalls.id, cur.id));
        await raiseSendItem(tx, { id: cur.id, customerId: cur.customerId, branchId: cur.branchId, params, round: 1 });
        await recordAudit(tx, { actorStaffId: null, action: 'marginCall.secondNotice', entityType: 'margin_call', entityId: cur.id, after: { from: cur.deadline, to: deadline } });
        out.secondNotices++;
        return;
      }
      await closeCall(tx, cur.id, 'LAPSED', { now, note: terms.onLapse.kind });
      const lapsed = { ...params, next: terms.onLapse.kind };
      await createActionItem(tx, { kind: 'collection.marginLapsed', assigneeRole: 'OH', branchId: cur.branchId, entityType: 'margin_call', entityId: cur.id, href: `/collection/margin-calls/${cur.id}`, params: lapsed, dedupeKey: `collection.marginLapsed:${cur.id}:OH` });
      await createActionItem(tx, { kind: 'collection.marginLapsed', assigneeRole: 'MD', entityType: 'margin_call', entityId: cur.id, href: `/collection/margin-calls/${cur.id}`, params: lapsed, dedupeKey: `collection.marginLapsed:${cur.id}:MD` });
      out.lapsed++;
    });
  }
  return out;
}

export interface MarginCallRow {
  id: string; ref: string; status: MarginCallStatus; loanId: string; loanNo: string; customerId: string; customerName: string; customerCid: string;
  ltvBps: number; cureLtvBps: number; paymentPaise: bigint; goldMg: bigint | null; deadline: string | null; raisedAt: Date; noticeSentAt: Date | null;
}

/** marginCall.view: the calls (live first), branch-scoped. */
export async function listMarginCalls(db: DbOrTx, actor: Actor, q: { live?: boolean } = {}): Promise<MarginCallRow[]> {
  assertCan(actor, 'marginCall.view');
  const scope = branchScope(actor, 'marginCall.view');
  const rows = await db.select({ c: marginCalls, loanNo: loans.subHead, customerName: customers.fullName, customerCid: customers.cid }).from(marginCalls)
    .innerJoin(loans, eq(loans.id, marginCalls.loanId)).innerJoin(customers, eq(customers.id, marginCalls.customerId))
    .where(and(q.live ? inArray(marginCalls.status, [...MARGIN_CALL_LIVE]) : undefined, scope ? eq(marginCalls.branchId, scope) : undefined))
    .orderBy(sql`${marginCalls.status} IN ('AWAITING_APPROVAL', 'OPEN') DESC`, asc(marginCalls.deadline), desc(marginCalls.raisedAt)).limit(500);
  return rows.map(({ c, ...r }) => ({
    id: c.id, ref: c.ref, status: c.status, loanId: c.loanId, loanNo: r.loanNo, customerId: c.customerId, customerName: r.customerName, customerCid: r.customerCid,
    ltvBps: c.ltvBps, cureLtvBps: c.cureLtvBps, paymentPaise: c.paymentPaise, goldMg: c.goldMg, deadline: c.deadline, raisedAt: c.raisedAt, noticeSentAt: c.noticeSentAt,
  }));
}

/** One call: its figures, extensions, the notice text (the MD-approved MARGIN_CALL wording in the customer's language). */
export async function marginCallDetail(db: DbOrTx, actor: Actor, id: string) {
  assertCan(actor, 'marginCall.view');
  if (!z.uuid().safeParse(id).success) return null;
  const [row] = await db.select({ c: marginCalls, loanNo: loans.subHead, customerName: customers.fullName, customerCid: customers.cid, language: customers.preferredLanguage })
    .from(marginCalls).innerJoin(loans, eq(loans.id, marginCalls.loanId)).innerJoin(customers, eq(customers.id, marginCalls.customerId)).where(eq(marginCalls.id, id));
  if (!row || !can(actor, 'marginCall.view', { branchId: row.c.branchId })) return null;
  const c = row.c;
  const extensions = await db.select({ x: marginCallExtensions, by: staff.name }).from(marginCallExtensions).innerJoin(staff, eq(staff.id, marginCallExtensions.createdBy))
    .where(eq(marginCallExtensions.marginCallId, c.id)).orderBy(asc(marginCallExtensions.createdAt));
  const language = row.language === 'ta' ? 'ta' : 'en';
  const [template] = await db.select().from(messageTemplates)
    .where(and(eq(messageTemplates.kind, 'MARGIN_CALL'), eq(messageTemplates.language, language), eq(messageTemplates.status, 'APPROVED'))).limit(1);
  const [phone] = await db.select({ m: customerPhones.phone, wa: customerPhones.whatsapp }).from(customerPhones)
    .where(and(eq(customerPhones.customerId, c.customerId), eq(customerPhones.isPrimary, true)));
  const collector = await currentCollector(db, c.customerId);
  const [collectorName] = collector ? await db.select({ n: staff.name }).from(staff).where(eq(staff.id, collector)) : [];
  const vpa = await getSetting(db, 'payments.upiVpa');
  const link = vpa && c.paymentPaise > 0n ? upiLink({ vpa, payee: 'MMGC', amountPaise: c.paymentPaise, note: row.loanNo, ref: c.ref }) : '';
  const message = template && c.deadline ? renderTemplate(template.body, {
    name: row.customerName, loans: row.loanNo, amount: formatINR(c.paymentPaise), dueDate: dmy(c.deadline), breakup: '', upiLink: link,
    collector: collectorName?.n ?? '', grams: c.goldMg === null ? '' : grams(c.goldMg),
  }) : null;
  const terms = await getSetting(db, 'marginCall.terms');
  const usedDays = extensions.reduce((a, e) => a + e.x.days, 0);
  return {
    ...c, loanNo: row.loanNo, customerName: row.customerName, customerCid: row.customerCid, language, message, templateMissing: !template,
    mobile: phone?.m ?? null, whatsapp: phone?.wa ?? false, extensions: extensions.map((e) => ({ ...e.x, byName: e.by })),
    extension: terms ? { by: terms.extension.by, leftDays: Math.max(0, terms.extension.maxDays - usedDays) } : null,
    grams: c.goldMg === null ? null : grams(c.goldMg),
  };
}

/** The live call of a loan (the loan page's risk section), or null. */
export async function liveMarginCallOf(db: DbOrTx, loanId: string): Promise<{ id: string; ref: string; status: MarginCallStatus; deadline: string | null } | null> {
  const [c] = await db.select({ id: marginCalls.id, ref: marginCalls.ref, status: marginCalls.status, deadline: marginCalls.deadline }).from(marginCalls)
    .where(and(eq(marginCalls.loanId, loanId), inArray(marginCalls.status, [...MARGIN_CALL_LIVE])));
  return c ?? null;
}
