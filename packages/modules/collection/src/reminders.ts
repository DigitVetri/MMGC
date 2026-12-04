// Stage 6 · D — reminders (PDF §10.1 steps 2–3). Each morning one message per customer (DV 6.056) is queued in the
// customer's language from an MD-approved template, with the amount to bring the loans up to date and its break-up —
// from loanDues only, copied once — and a UPI link. Sundays / holidays move to the working day before (DV 6.052). The stop
// list (DV 6.066) holds a customer back; an opt-out (DV 6.057) or a main number without WhatsApp means the collector calls.
// A collector sends from the queue through WhatsApp (wa.me) and marks it sent; at day end the unsent carry to tomorrow.
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  and, asc, desc, eq, gte, inArray, isNull, lte, ne, sql, customerPhones, customers, holidays, loans, messageTemplates, promises, reminderStops, reminders, staff,
  type DbOrTx,
} from '@mmgc/db';
import {
  CUSTOMER_LANGUAGES, REMINDER_KINDS, STOP_REASONS, MESSAGE_TEMPLATE_KINDS, addDays, formatINR, reminderKindsOn, renderTemplate, todayIST, unknownTemplateFields, upiLink,
  type ReminderKind, type MessageTemplateKind,
} from '@mmgc/domain';
import { collectionFacts, loanDues, upcomingDueDates } from '@mmgc/lending';
import {
  ConflictError, ForbiddenError, NotFoundError, ValidationError, assertCan, can, completeActionItemsByDedupeKey, createActionItem, getSetting, parseInput, recordAudit,
  type Actor,
} from '@mmgc/platform';
import { currentCollectors, isCollectionHead } from './lists';

const BUCKET_WORDS: Record<string, Record<string, string>> = {
  en: { INTEREST: 'interest', PENAL: 'penal interest', PRINCIPAL: 'principal', FEES: 'charges' },
  ta: { INTEREST: 'வட்டி', PENAL: 'அபராத வட்டி', PRINCIPAL: 'அசல்', FEES: 'கட்டணங்கள்' },
};
const NO_COLLECTOR: Record<string, string> = { en: 'Collections team', ta: 'வசூல் குழு' };
const dmy = (iso: string) => `${iso.slice(8, 10)}-${iso.slice(5, 7)}-${iso.slice(0, 4)}`;

// ------------------------------------------------------------------------------------------------ templates

export async function listTemplates(db: DbOrTx, actor: Actor) {
  if (!can(actor, 'templates.edit') && !can(actor, 'templates.approve') && !can(actor, 'reminders.view')) throw new ForbiddenError('You cannot see the message templates.');
  return db.select({ t: messageTemplates, approver: staff.name }).from(messageTemplates).leftJoin(staff, eq(staff.id, messageTemplates.approvedBy))
    .orderBy(asc(messageTemplates.kind), asc(messageTemplates.language), desc(messageTemplates.version));
}

const draftSchema = z.object({
  kind: z.enum(MESSAGE_TEMPLATE_KINDS), language: z.enum(CUSTOMER_LANGUAGES), body: z.string().trim().min(10, 'Write the message').max(1000),
}).strict();

/** templates.edit: a new DRAFT version (the text of a version never changes). */
export async function saveTemplateDraft(db: DbOrTx, actor: Actor, input: unknown): Promise<{ id: string; version: number }> {
  assertCan(actor, 'templates.edit');
  const v = parseInput(draftSchema, input);
  const bad = unknownTemplateFields(v.body);
  if (bad.length > 0) throw new ValidationError(`These fields are not allowed in a message: ${bad.map((b) => `{${b}}`).join(', ')}.`, { body: 'Only the listed fields' });
  return db.transaction(async (tx) => {
    const { n } = ((await tx.execute(sql`SELECT COALESCE(max(version), 0)::int AS n FROM message_templates WHERE kind = ${v.kind} AND language = ${v.language}`)).rows as { n: number }[])[0]!;
    const [row] = await tx.insert(messageTemplates).values({ kind: v.kind, language: v.language, version: n + 1, body: v.body, createdBy: actor.staffId }).returning({ id: messageTemplates.id });
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'template.draft', entityType: 'message_template', entityId: row!.id, after: { kind: v.kind, language: v.language, version: n + 1 }, ip: actor.ip });
    return { id: row!.id, version: n + 1 };
  });
}

/** templates.approve (MD; the DB checks the role too): the draft goes live; the previous approved version is withdrawn. */
export async function approveTemplate(db: DbOrTx, actor: Actor, id: string, now = new Date()): Promise<void> {
  assertCan(actor, 'templates.approve');
  await db.transaction(async (tx) => {
    const [t] = await tx.select().from(messageTemplates).where(eq(messageTemplates.id, id)).for('update');
    if (!t) throw new NotFoundError('This template was not found.');
    if (t.status !== 'DRAFT') throw new ConflictError('Only a draft can be approved.');
    await tx.update(messageTemplates).set({ status: 'WITHDRAWN', withdrawnBy: actor.staffId, withdrawnAt: now })
      .where(and(eq(messageTemplates.kind, t.kind), eq(messageTemplates.language, t.language), eq(messageTemplates.status, 'APPROVED')));
    await tx.update(messageTemplates).set({ status: 'APPROVED', approvedBy: actor.staffId, approvedAt: now }).where(eq(messageTemplates.id, id));
    await completeActionItemsByDedupeKey(tx, `reminders.templateMissing:${t.kind}:${t.language}`);
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'template.approve', entityType: 'message_template', entityId: id, after: { kind: t.kind, language: t.language, version: t.version }, ip: actor.ip });
  });
}

/** templates.approve: take a draft or the live version out of use (reminders of that kind × language stop until another is approved). */
export async function withdrawTemplate(db: DbOrTx, actor: Actor, id: string, now = new Date()): Promise<void> {
  assertCan(actor, 'templates.approve');
  await db.transaction(async (tx) => {
    const [row] = await tx.update(messageTemplates).set({ status: 'WITHDRAWN', withdrawnBy: actor.staffId, withdrawnAt: now })
      .where(and(eq(messageTemplates.id, id), ne(messageTemplates.status, 'WITHDRAWN'))).returning({ id: messageTemplates.id });
    if (!row) throw new ConflictError('This template is already withdrawn.');
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'template.withdraw', entityType: 'message_template', entityId: id, ip: actor.ip });
  });
}

// ------------------------------------------------------------------------------------------------ holidays and stops

export async function listHolidays(db: DbOrTx, actor: Actor, from = todayIST()) {
  if (!can(actor, 'holidays.manage') && !can(actor, 'reminders.view')) throw new ForbiddenError('You cannot see the holidays.');
  return db.select().from(holidays).where(gte(holidays.date, addDays(from, -31))).orderBy(asc(holidays.date));
}

export async function addHoliday(db: DbOrTx, actor: Actor, input: unknown): Promise<void> {
  assertCan(actor, 'holidays.manage');
  const v = parseInput(z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Choose a date'), name: z.string().trim().min(1, 'Name the holiday').max(80) }).strict(), input);
  await db.transaction(async (tx) => {
    const [row] = await tx.insert(holidays).values({ date: v.date, name: v.name, createdBy: actor.staffId }).onConflictDoNothing().returning({ date: holidays.date });
    if (!row) throw new ConflictError('That date is already a holiday.');
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'holiday.add', entityType: 'holiday', entityId: v.date, after: v, ip: actor.ip });
  });
}

export async function removeHoliday(db: DbOrTx, actor: Actor, date: string): Promise<void> {
  assertCan(actor, 'holidays.manage');
  await db.transaction(async (tx) => {
    const [row] = await tx.delete(holidays).where(eq(holidays.date, date)).returning();
    if (!row) throw new NotFoundError('That holiday was not found.');
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'holiday.remove', entityType: 'holiday', entityId: date, before: { name: row.name }, ip: actor.ip });
  });
}

export async function listStops(db: DbOrTx, actor: Actor) {
  if (!can(actor, 'reminders.stop') && !can(actor, 'reminders.view')) throw new ForbiddenError('You cannot see the stop list.');
  return db.select({ s: reminderStops, name: customers.fullName, cid: customers.cid }).from(reminderStops).innerJoin(customers, eq(customers.id, reminderStops.customerId))
    .where(isNull(reminderStops.liftedAt)).orderBy(desc(reminderStops.createdAt));
}

export async function addStop(db: DbOrTx, actor: Actor, input: unknown): Promise<void> {
  assertCan(actor, 'reminders.stop');
  const v = parseInput(z.object({ cid: z.string().trim().toUpperCase().regex(/^CID\d{4,}$/, 'Enter the CID'), reason: z.enum(STOP_REASONS), note: z.string().trim().max(500).optional() }).strict(), input);
  await db.transaction(async (tx) => {
    const [c] = await tx.select({ id: customers.id }).from(customers).where(eq(customers.cid, v.cid));
    if (!c) throw new ValidationError('No customer has that CID.', { cid: 'Not found' });
    const [row] = await tx.insert(reminderStops).values({ customerId: c.id, reason: v.reason, note: v.note || null, createdBy: actor.staffId }).onConflictDoNothing().returning({ id: reminderStops.id });
    if (!row) throw new ConflictError('This customer is already on the stop list for that reason.');
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'reminders.stop', entityType: 'customer', entityId: c.id, after: { reason: v.reason }, ip: actor.ip });
  });
}

export async function liftStop(db: DbOrTx, actor: Actor, id: string, now = new Date()): Promise<void> {
  assertCan(actor, 'reminders.stop');
  await db.transaction(async (tx) => {
    const [row] = await tx.update(reminderStops).set({ liftedBy: actor.staffId, liftedAt: now }).where(and(eq(reminderStops.id, id), isNull(reminderStops.liftedAt)))
      .returning({ customerId: reminderStops.customerId, reason: reminderStops.reason });
    if (!row) throw new NotFoundError('That stop was not found or is already lifted.');
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'reminders.stopLifted', entityType: 'customer', entityId: row.customerId, after: { reason: row.reason }, ip: actor.ip });
  });
}

// ------------------------------------------------------------------------------------------------ the morning build

interface Pending { customerId: string; branchId: string; language: string; kinds: Set<ReminderKind>; loans: { id: string; subHead: string; asOf: string; date: string }[]; carriedFrom: string | null }

export interface BuildResult { queued: number; callInstead: number; templateMissing: number; noPhone: number; stopped: number; unreadable: number }

/** Worker (after reminders.schedule.buildAt): queue today's reminders. Safe to run again (one per customer per day). */
export async function buildReminders(db: DbOrTx, now = new Date()): Promise<BuildResult> {
  const today = todayIST(now);
  const [s, vpa] = await Promise.all([getSetting(db, 'reminders.schedule'), getSetting(db, 'payments.upiVpa')]);
  const hol = new Set((await db.select({ d: holidays.date }).from(holidays).where(and(gte(holidays.date, addDays(today, -1)), lte(holidays.date, addDays(today, 120))))).map((h) => h.d));
  const res: BuildResult = { queued: 0, callInstead: 0, templateMissing: 0, noPhone: 0, stopped: 0, unreadable: 0 };

  const stops = await db.select({ c: reminderStops.customerId, r: reminderStops.reason }).from(reminderStops).where(isNull(reminderStops.liftedAt));
  const stopped = new Set(stops.filter((x) => x.r !== 'WHATSAPP_OPT_OUT').map((x) => x.c));
  // Stage 8 · F: a borrower whose death the OH has confirmed gets no reminders (DV 8.305).
  for (const d of (await db.execute(sql`SELECT customer_id FROM customer_deaths WHERE confirmed_by IS NOT NULL`)).rows as { customer_id: string }[]) stopped.add(d.customer_id);
  const optedOut = new Set(stops.filter((x) => x.r === 'WHATSAPP_OPT_OUT').map((x) => x.c));
  // DV 6.065: an open promise pauses overdue reminders until its date; its day gets a PROMISE_DAY reminder.
  const open = await db.select({ c: promises.customerId, dueAt: promises.dueAt, loanIds: promises.loanIds }).from(promises).where(eq(promises.status, 'OPEN'));
  const paused = new Set(open.filter((p) => todayIST(p.dueAt) >= today).map((p) => p.c));
  const promiseToday = new Map(open.filter((p) => todayIST(p.dueAt) === today).map((p) => [p.c, p.loanIds]));
  const already = new Set((await db.select({ c: reminders.customerId }).from(reminders).where(eq(reminders.businessDate, today))).map((r) => r.c));

  const live = await db.select({ id: loans.id, subHead: loans.subHead, customerId: loans.customerId, branchId: customers.branchId, language: customers.preferredLanguage })
    .from(loans).innerJoin(customers, eq(customers.id, loans.customerId)).where(ne(loans.status, 'CLOSED')).orderBy(asc(loans.id));
  const byCustomer = new Map<string, Pending>();
  const pend = (l: (typeof live)[number], carriedFrom: string | null = null) => {
    const p = byCustomer.get(l.customerId) ?? { customerId: l.customerId, branchId: l.branchId, language: l.language, kinds: new Set<ReminderKind>(), loans: [], carriedFrom };
    byCustomer.set(l.customerId, p);
    return p;
  };
  const horizon = addDays(today, s.beforeDueDays + 10);
  for (const l of live) {
    if (stopped.has(l.customerId) || already.has(l.customerId)) continue;
    let kinds: ReminderKind[];
    let date = today;
    try {
      const [u, f] = await Promise.all([upcomingDueDates(db, l.id, today, horizon), collectionFacts(db, l.id, today)]);
      kinds = reminderKindsOn(today, { dueDates: u.dueDates, oldestUnpaid: f.oldestUnpaidDueDate, maturity: u.maturity }, s, hol);
      if (paused.has(l.customerId)) kinds = kinds.filter((k) => k !== 'OVERDUE');
      const next = u.dueDates.find((d) => d >= today);
      if ((kinds.includes('BEFORE_DUE') || kinds.includes('ON_DUE')) && next) date = next;
      else if (kinds.includes('MATURITY') && u.maturity) date = u.maturity;
      else if (f.oldestUnpaidDueDate) date = f.oldestUnpaidDueDate;
    } catch {
      res.unreadable++;
      continue;
    }
    if (promiseToday.get(l.customerId)?.includes(l.id)) kinds.push('PROMISE_DAY');
    if (kinds.length === 0) continue;
    const p = pend(l);
    kinds.forEach((k) => p.kinds.add(k));
    // The amount is worked out to the due date for a before-due / on-due reminder (DV 6.048 / 6.049), else today.
    p.loans.push({ id: l.id, subHead: l.subHead, asOf: date > today && !kinds.includes('OVERDUE') ? date : today, date });
  }
  // DV 6.063: yesterday's carried reminders come back (recomputed today).
  const carried = await db.select({ c: reminders.customerId, kinds: reminders.kinds, loanIds: reminders.loanIds, d: reminders.businessDate }).from(reminders)
    .where(and(eq(reminders.businessDate, addDays(today, -1)), eq(reminders.status, 'CARRIED')));
  for (const c of carried) {
    if (stopped.has(c.c) || already.has(c.c)) continue;
    for (const l of live.filter((x) => c.loanIds.includes(x.id))) {
      const p = pend(l, c.d);
      p.carriedFrom = c.d;
      c.kinds.forEach((k) => p.kinds.add(k as ReminderKind));
      if (!p.loans.some((x) => x.id === l.id)) p.loans.push({ id: l.id, subHead: l.subHead, asOf: today, date: today });
    }
  }
  res.stopped = new Set(live.filter((l) => stopped.has(l.customerId)).map((l) => l.customerId)).size;
  if (byCustomer.size === 0) return res;

  const ids = [...byCustomer.keys()];
  const phones = new Map((await db.select({ c: customerPhones.customerId, wa: customerPhones.whatsapp }).from(customerPhones)
    .where(and(inArray(customerPhones.customerId, ids), eq(customerPhones.isPrimary, true)))).map((p) => [p.c, p.wa]));
  const approved = new Map((await db.select().from(messageTemplates).where(eq(messageTemplates.status, 'APPROVED'))).map((t) => [`${t.kind}:${t.language}`, t]));
  const collectors = await currentCollectors(db, ids);
  const names = new Map((await db.select({ id: staff.id, name: staff.name }).from(staff)).map((x) => [x.id, x.name]));

  for (const p of byCustomer.values()) {
    if (!phones.has(p.customerId)) { res.noPhone++; continue; }
    const kinds = REMINDER_KINDS.filter((k) => p.kinds.has(k));
    let amount = 0n;
    const buckets = new Map<string, bigint>();
    try {
      for (const l of p.loans) {
        for (const d of (await loanDues(db, l.id, l.asOf)).due) {
          amount += d.paise;
          buckets.set(d.bucket, (buckets.get(d.bucket) ?? 0n) + d.paise);
        }
      }
    } catch {
      res.unreadable++;
      continue;
    }
    if (amount <= 0n && !kinds.includes('MATURITY')) continue;
    const callInstead = optedOut.has(p.customerId) || phones.get(p.customerId) === false;
    const primary = kinds.find((k): k is MessageTemplateKind => (MESSAGE_TEMPLATE_KINDS as readonly string[]).includes(k));
    const template = primary ? approved.get(`${primary}:${p.language}`) : undefined;
    if (!template && !callInstead) {
      res.templateMissing++;
      if (primary) {
        await createActionItem(db, {
          kind: 'reminders.templateMissing', assigneeRole: 'MD', entityType: 'message_template', entityId: `${primary}:${p.language}`, href: '/collection/templates',
          params: { kind: primary, language: p.language }, dedupeKey: `reminders.templateMissing:${primary}:${p.language}`,
        });
      }
      continue;
    }
    const id = randomUUID();
    const collector = collectors.get(p.customerId) ?? null;
    const lang = p.language in BUCKET_WORDS ? p.language : 'en';
    const breakup = [...buckets].filter(([, v]) => v > 0n).map(([b, v]) => ({ bucket: b, paise: v.toString() }));
    const loanNos = p.loans.map((l) => l.subHead).join(', ');
    const link = vpa && amount > 0n ? upiLink({ vpa, payee: 'MMGC', amountPaise: amount, note: loanNos, ref: id.slice(0, 18) }) : null;
    const [c] = await db.select({ name: customers.fullName }).from(customers).where(eq(customers.id, p.customerId));
    const templateValues = {
      name: c!.name, loans: loanNos, amount: formatINR(amount), dueDate: dmy(p.loans.map((l) => l.date).sort()[0]!),
      breakup: breakup.map((b) => `${BUCKET_WORDS[lang]![b.bucket] ?? b.bucket.toLowerCase()} ${formatINR(BigInt(b.paise))}`).join(', '),
      upiLink: link ?? '', collector: collector ? names.get(collector) ?? NO_COLLECTOR[lang]! : NO_COLLECTOR[lang]!, grams: '',
    };
    const message = template ? renderTemplate(template.body, templateValues) : null;
    const [row] = await db.insert(reminders).values({
      id, customerId: p.customerId, businessDate: today, kinds, loanIds: p.loans.map((l) => l.id), amountPaise: amount, breakup, language: p.language as 'ta' | 'en',
      templateId: template?.id ?? null, message, templateValues: template ? templateValues : null, upiLink: link, callInstead, collectorStaffId: collector, carriedFrom: p.carriedFrom,
    }).onConflictDoNothing().returning({ id: reminders.id });
    if (row) {
      if (callInstead) res.callInstead++;
      else res.queued++;
    }
  }
  return res;
}

export async function buildRemindersIfDue(db: DbOrTx, now = new Date()): Promise<BuildResult | { skipped: true }> {
  const s = await getSetting(db, 'reminders.schedule');
  const hhmm = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: false }).format(now);
  if (hhmm < s.buildAt) return { skipped: true };
  return buildReminders(db, now);
}

/** MD / OH: build today's queue now (the job does it each morning; safe to repeat — one reminder per customer per day). */
export async function buildRemindersNow(db: DbOrTx, actor: Actor, now = new Date()): Promise<BuildResult> {
  assertCan(actor, 'collection.view.all');
  const r = await buildReminders(db, now);
  await recordAudit(db, { actorStaffId: actor.staffId, action: 'reminders.builtNow', entityType: 'reminders', entityId: todayIST(now), after: { ...r }, ip: actor.ip });
  return r;
}

/** Worker (23:55 IST, DV 6.063): today's unsent reminders carry to tomorrow; the collection head is told how many. */
export async function carryReminders(db: DbOrTx, now = new Date()): Promise<{ carried: number }> {
  const today = todayIST(now);
  const rows = await db.update(reminders).set({ status: 'CARRIED' }).where(and(eq(reminders.businessDate, today), eq(reminders.status, 'QUEUED')))
    .returning({ id: reminders.id });
  if (rows.length > 0) {
    const heads = await db.select({ id: staff.id }).from(staff).where(and(eq(staff.department, 'COLLECTION'), eq(staff.isDepartmentHead, true), eq(staff.active, true)));
    for (const h of heads) {
      await createActionItem(db, { kind: 'reminders.unsent', assigneeStaffId: h.id, href: '/collection/reminders', params: { count: rows.length, date: today }, dedupeKey: `reminders.unsent:${today}:${h.id}` });
    }
  }
  return { carried: rows.length };
}

// ------------------------------------------------------------------------------------------------ the queue

export interface QueueRow {
  id: string; customerId: string; customerName: string; customerCid: string; mobile: string | null; kinds: string[]; loans: string[]; amountPaise: bigint;
  breakup: { bucket: string; paise: string }[]; language: string; message: string | null; upiLink: string | null; callInstead: boolean;
  collectorName: string | null; carried: boolean; status: string; skipReason: string | null;
}

/** reminders.view: a collector sees their own and the pool's; MD / OH / the collection head see everyone's. */
export async function reminderQueue(db: DbOrTx, actor: Actor, q: { date?: string; tab?: 'TODO' | 'DONE' } = {}, now = new Date()): Promise<{ date: string; rows: QueueRow[]; upiMissing: boolean; counts: { todo: number; done: number } }> {
  assertCan(actor, 'reminders.view');
  const date = q.date && /^\d{4}-\d{2}-\d{2}$/.test(q.date) ? q.date : todayIST(now);
  const all = can(actor, 'collection.view.all') || (await isCollectionHead(db, actor.staffId));
  const rows = await db.select({ r: reminders, name: customers.fullName, cid: customers.cid, collector: staff.name }).from(reminders)
    .innerJoin(customers, eq(customers.id, reminders.customerId)).leftJoin(staff, eq(staff.id, reminders.collectorStaffId))
    .where(and(eq(reminders.businessDate, date), all ? undefined : sql`(${reminders.collectorStaffId} = ${actor.staffId} OR ${reminders.collectorStaffId} IS NULL)`))
    .orderBy(sql`${reminders.carriedFrom} IS NULL`, asc(customers.fullName));
  const ids = rows.map((r) => r.r.customerId);
  const phones = ids.length ? new Map((await db.select({ c: customerPhones.customerId, m: customerPhones.phone }).from(customerPhones)
    .where(and(inArray(customerPhones.customerId, ids), eq(customerPhones.isPrimary, true)))).map((p) => [p.c, p.m])) : new Map<string, string>();
  const loanNos = new Map((ids.length ? await db.select({ id: loans.id, s: loans.subHead }).from(loans).where(inArray(loans.customerId, ids)) : []).map((l) => [l.id, l.s]));
  const done = (s: string) => s === 'SENT' || s === 'SKIPPED';
  const out = rows.map(({ r, name, cid, collector }) => ({
    id: r.id, customerId: r.customerId, customerName: name, customerCid: cid, mobile: phones.get(r.customerId) ?? null, kinds: r.kinds,
    loans: r.loanIds.map((id) => loanNos.get(id) ?? '—'), amountPaise: r.amountPaise, breakup: r.breakup, language: r.language, message: r.message, upiLink: r.upiLink,
    callInstead: r.callInstead, collectorName: collector, carried: r.carriedFrom !== null, status: r.status, skipReason: r.skipReason,
  }));
  const vpa = await getSetting(db, 'payments.upiVpa');
  return {
    date, upiMissing: !vpa,
    rows: out.filter((r) => (q.tab === 'DONE' ? done(r.status) : r.status === 'QUEUED')),
    counts: { todo: out.filter((r) => r.status === 'QUEUED').length, done: out.filter((r) => done(r.status)).length },
  };
}

async function ownReminder(db: DbOrTx, actor: Actor, id: string) {
  assertCan(actor, 'reminders.send');
  const [r] = await db.select().from(reminders).where(eq(reminders.id, id));
  if (!r) throw new NotFoundError('This reminder was not found.');
  if (r.businessDate !== todayIST()) throw new ConflictError('Only today\'s reminders can be sent.');
  if (r.collectorStaffId && r.collectorStaffId !== actor.staffId && !(await isCollectionHead(db, actor.staffId))) {
    throw new ForbiddenError('This reminder is on another collector\'s list.');
  }
  return r;
}

/** reminders.send: the collector sent it on WhatsApp (or called). */
export async function markReminderSent(db: DbOrTx, actor: Actor, id: string, now = new Date()): Promise<void> {
  const r = await ownReminder(db, actor, id);
  await db.transaction(async (tx) => {
    const [row] = await tx.update(reminders).set({ status: 'SENT', doneBy: actor.staffId, doneAt: now }).where(and(eq(reminders.id, r.id), eq(reminders.status, 'QUEUED'))).returning({ id: reminders.id });
    if (!row) throw new ConflictError('This reminder is already done.');
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'reminders.sent', entityType: 'reminder', entityId: r.id, after: { customerId: r.customerId, callInstead: r.callInstead }, ip: actor.ip });
  });
}

export async function skipReminder(db: DbOrTx, actor: Actor, id: string, reason: string, now = new Date()): Promise<void> {
  const r = await ownReminder(db, actor, id);
  const why = reason.trim();
  if (!why) throw new ValidationError('Say why it is skipped.', { reason: 'Type a reason' });
  await db.transaction(async (tx) => {
    const [row] = await tx.update(reminders).set({ status: 'SKIPPED', doneBy: actor.staffId, doneAt: now, skipReason: why.slice(0, 300) })
      .where(and(eq(reminders.id, r.id), eq(reminders.status, 'QUEUED'))).returning({ id: reminders.id });
    if (!row) throw new ConflictError('This reminder is already done.');
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'reminders.skipped', entityType: 'reminder', entityId: r.id, after: { customerId: r.customerId }, ip: actor.ip });
  });
}

