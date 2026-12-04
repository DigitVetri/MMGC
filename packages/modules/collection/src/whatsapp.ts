// Stage 11 · C — WhatsApp sending. Today's reminders (Stage 6) become messages; the send run sends each by the Cloud API
// only when every rule allows it — an approved Meta template for its kind and language, the customer's primary number
// marked WhatsApp, inside the hours, under the daily cap, consent per whatsapp.consent, no stop (deceased, dispute, …).
// Anything else is FALLBACK: the reminder stays in the collector's queue to send by wa.me as before. Statuses from Meta's
// webhook only move forward; a failure goes to Collection.
import { z } from 'zod';
import {
  and, customerPhones, customers, desc, eq, gte, inArray, isNull, messageTemplates, reminderStops, reminders, sql, whatsappConsents, whatsappMessages,
  whatsappMetaTemplates, type Db, type DbOrTx,
} from '@mmgc/db';
import { consentAllows, inSendWindow, nextWhatsappStatus, templateParams, todayIST, waNumber, CUSTOMER_LANGUAGES, MESSAGE_TEMPLATE_KINDS } from '@mmgc/domain';
import { NotFoundError, assertCan, createActionItem, getSetting, parseInput, recordAudit, type Actor } from '@mmgc/platform';
import { verifyMetaSignature, WhatsappSendError, type WhatsappSender } from './whatsapp-sender';
import { storeInboundMessages } from './whatsapp-inbox';

// ---------------------------------------------------------------- consent

/** whatsapp.consent: record the customer's yes / no at the counter (append-only; the latest counts). */
export async function recordWhatsappConsent(db: DbOrTx, actor: Actor, input: unknown) {
  assertCan(actor, 'whatsapp.consent');
  const v = parseInput(z.object({ cid: z.string().trim().toUpperCase().regex(/^CID\d+$/, 'Enter the customer id, like CID0901.'), given: z.boolean(), note: z.string().trim().max(200).optional() }).strict(), input);
  const [c] = await db.select({ id: customers.id }).from(customers).where(eq(customers.cid, v.cid));
  if (!c) throw new NotFoundError('No customer has that id.');
  await db.insert(whatsappConsents).values({ customerId: c.id, given: v.given, source: 'COUNTER', note: v.note || null, recordedBy: actor.staffId });
  await recordAudit(db, { actorStaffId: actor.staffId, ip: actor.ip ?? null, action: 'whatsapp.consent', entityType: 'customer', entityId: c.id, after: { given: v.given } });
}

/** The customer's latest choice (null = never asked). */
export async function latestConsent(db: DbOrTx, customerId: string): Promise<boolean | null> {
  const [r] = await db.select({ given: whatsappConsents.given }).from(whatsappConsents).where(eq(whatsappConsents.customerId, customerId)).orderBy(desc(whatsappConsents.createdAt)).limit(1);
  return r ? r.given : null;
}

// ---------------------------------------------------------------- Meta templates

/** whatsapp.templates (IT): name the Meta template that carries an approved Stage 6 template kind + language. */
export async function setMetaTemplate(db: DbOrTx, actor: Actor, input: unknown) {
  assertCan(actor, 'whatsapp.templates');
  const v = parseInput(z.object({ templateKind: z.enum(MESSAGE_TEMPLATE_KINDS), language: z.enum(CUSTOMER_LANGUAGES), metaName: z.string().trim().regex(/^[a-z0-9_]{1,512}$/, 'Use the Meta template name: small letters, digits and _.') }).strict(), input);
  await db.insert(whatsappMetaTemplates).values({ ...v, metaStatus: 'PENDING', updatedBy: actor.staffId })
    .onConflictDoUpdate({ target: [whatsappMetaTemplates.templateKind, whatsappMetaTemplates.language], set: { metaName: v.metaName, metaStatus: 'PENDING', updatedBy: actor.staffId, updatedAt: new Date(), syncedAt: null } });
  await recordAudit(db, { actorStaffId: actor.staffId, ip: actor.ip ?? null, action: 'whatsapp.metaTemplate', entityType: 'whatsapp_meta_template', entityId: null, after: v });
}

export async function listMetaTemplates(db: DbOrTx, actor: Actor) {
  assertCan(actor, 'whatsapp.view');
  const approved = await db.select({ kind: messageTemplates.kind, language: messageTemplates.language, body: messageTemplates.body, version: messageTemplates.version })
    .from(messageTemplates).where(eq(messageTemplates.status, 'APPROVED'));
  const meta = await db.select().from(whatsappMetaTemplates);
  return MESSAGE_TEMPLATE_KINDS.flatMap((kind) => CUSTOMER_LANGUAGES.map((language) => ({
    kind, language, approved: approved.find((a) => a.kind === kind && a.language === language) ?? null, meta: meta.find((m) => m.templateKind === kind && m.language === language) ?? null,
  })));
}

/** Worker (hourly): Meta's status for each named template; a rejected or paused one goes to IT (its messages fall back). */
export async function syncMetaTemplates(db: DbOrTx, sender: WhatsappSender | null) {
  if (!sender) return { synced: 0 };
  const remote = await sender.listTemplates();
  const mine = await db.select().from(whatsappMetaTemplates);
  for (const m of mine) {
    const r = remote.find((x) => x.name === m.metaName && x.language.startsWith(m.language));
    const status = r ? r.status.toUpperCase() : 'UNKNOWN';
    if (status === m.metaStatus) continue;
    await db.update(whatsappMetaTemplates).set({ metaStatus: status, syncedAt: new Date() }).where(and(eq(whatsappMetaTemplates.templateKind, m.templateKind), eq(whatsappMetaTemplates.language, m.language)));
    if (['REJECTED', 'PAUSED', 'DISABLED'].includes(status)) {
      await createActionItem(db, { kind: 'whatsapp.templateRejected', assigneeRole: 'IT_ADMIN', entityType: 'whatsapp_meta_template', entityId: `${m.templateKind}:${m.language}`,
        href: '/whatsapp/templates', params: { name: m.metaName, status }, dedupeKey: `whatsapp.templateRejected:${m.templateKind}:${m.language}:${status}` });
    }
  }
  return { synced: mine.length };
}

// ---------------------------------------------------------------- the send run

/** Worker (every 5 minutes): today's reminders → messages; each QUEUED message sent by the API or handed to staff. */
export async function runWhatsappSend(db: Db, sender: WhatsappSender | null, now = new Date()) {
  const today = todayIST(now);
  // 1. Today's reminders with a message (not "call instead") that have no WhatsApp message yet.
  const due = await db.select({ id: reminders.id, customerId: reminders.customerId, language: reminders.language, message: reminders.message, values: reminders.templateValues, kind: messageTemplates.kind, body: messageTemplates.body })
    .from(reminders).innerJoin(messageTemplates, eq(messageTemplates.id, reminders.templateId))
    .leftJoin(whatsappMessages, eq(whatsappMessages.reminderId, reminders.id))
    .where(and(eq(reminders.businessDate, today), eq(reminders.status, 'QUEUED'), eq(reminders.callInstead, false), isNull(whatsappMessages.id)));
  for (const r of due) {
    await db.insert(whatsappMessages).values({ customerId: r.customerId, kind: 'REMINDER', templateKind: r.kind, language: r.language, reminderId: r.id, body: r.message!, params: templateParams(r.body, r.values ?? {}) }).onConflictDoNothing();
  }
  // 2. Every QUEUED message.
  const rules = (await getSetting(db, 'whatsapp.rules'))!;
  const consent = await getSetting(db, 'whatsapp.consent');
  const queued = await db.select().from(whatsappMessages).where(eq(whatsappMessages.status, 'QUEUED')).orderBy(whatsappMessages.createdAt).limit(500);
  const res = { sent: 0, fallback: 0, skipped: 0, failed: 0, waiting: 0 };
  for (const m of queued) {
    const [stop] = await db.select({ reason: reminderStops.reason }).from(reminderStops).where(and(eq(reminderStops.customerId, m.customerId), isNull(reminderStops.liftedAt))).limit(1);
    if (stop) { await finish(db, m.id, 'SKIPPED', `Stopped: ${stop.reason}`); res.skipped++; continue; }
    if (!inSendWindow(now, m.kind, rules)) { res.waiting++; continue; }
    const [ph] = await db.select({ phone: customerPhones.phone, whatsapp: customerPhones.whatsapp }).from(customerPhones).where(and(eq(customerPhones.customerId, m.customerId), eq(customerPhones.isPrimary, true)));
    const to = ph?.whatsapp ? waNumber(ph.phone) : null;
    const [meta] = await db.select().from(whatsappMetaTemplates).where(and(eq(whatsappMetaTemplates.templateKind, m.templateKind), eq(whatsappMetaTemplates.language, m.language)));
    const [{ c: today_ } = { c: 0 }] = await db.select({ c: sql<number>`count(*)::int` }).from(whatsappMessages)
      .where(and(eq(whatsappMessages.customerId, m.customerId), inArray(whatsappMessages.status, ['SENT', 'DELIVERED', 'READ']), gte(whatsappMessages.sentAt, sql`(${today}::date AT TIME ZONE 'Asia/Kolkata')`), sql`${whatsappMessages.kind} <> 'RECEIPT'`));
    const latest = await latestConsent(db, m.customerId);
    const why = !sender ? 'WhatsApp API not set up' : !to ? 'No WhatsApp on the primary number' : meta?.metaStatus !== 'APPROVED' ? 'No approved Meta template'
      : latest === false ? 'The customer said no to WhatsApp messages' : !consentAllows(consent, latest) ? 'No consent recorded' : m.kind !== 'RECEIPT' && today_ >= rules.perDay ? 'Daily limit reached' : null;
    if (why) { await finish(db, m.id, 'FALLBACK', why); res.fallback++; continue; }
    try {
      const s = await sender!.sendTemplate({ to: to!, metaName: meta!.metaName, language: m.language, params: m.params });
      await db.transaction(async (tx) => {
        await tx.update(whatsappMessages).set({ status: 'SENT', phone: to, metaTemplate: meta!.metaName, providerMessageId: s.id, sentAt: now }).where(and(eq(whatsappMessages.id, m.id), eq(whatsappMessages.status, 'QUEUED')));
        if (m.reminderId) await tx.update(reminders).set({ status: 'SENT', doneAt: now }).where(and(eq(reminders.id, m.reminderId), eq(reminders.status, 'QUEUED')));
      });
      res.sent++;
    } catch (e) {
      if (!(e instanceof WhatsappSendError)) throw e;
      await db.update(whatsappMessages).set({ status: 'FAILED', reason: e.message, phone: to, failedAt: now }).where(eq(whatsappMessages.id, m.id));
      await failedItem(db, m.id, m.customerId);
      res.failed++;
    }
  }
  return res;
}

async function finish(db: DbOrTx, id: string, status: 'FALLBACK' | 'SKIPPED', reason: string) {
  await db.update(whatsappMessages).set({ status, reason }).where(and(eq(whatsappMessages.id, id), eq(whatsappMessages.status, 'QUEUED')));
}

async function failedItem(db: DbOrTx, messageId: string, customerId: string) {
  const [c] = await db.select({ cid: customers.cid, branchId: customers.branchId }).from(customers).where(eq(customers.id, customerId));
  await createActionItem(db, { kind: 'whatsapp.failed', assigneeRole: 'COLLECTION', branchId: c!.branchId, entityType: 'whatsapp_message', entityId: messageId,
    href: `/whatsapp/outbox?status=FAILED#wa-${messageId}`, params: { cid: c!.cid }, dedupeKey: `whatsapp.failed:${messageId}` });
}

// ---------------------------------------------------------------- webhook (statuses; inbound messages are track D)

/** Meta's webhook: signed by the app secret; statuses move messages forward only. Returns the inbound messages for D. */
export async function receiveWhatsappWebhook(db: DbOrTx, input: { rawBody: string; signature: string | null }, secret = process.env.WHATSAPP_APP_SECRET) {
  if (!verifyMetaSignature(input.rawBody, input.signature, secret)) return { accepted: false as const, inbound: 0 };
  let body: { entry?: { changes?: { value?: { statuses?: { id: string; status: string; errors?: { title?: string }[] }[]; messages?: unknown[]; contacts?: unknown[] } }[] }[] };
  try { body = JSON.parse(input.rawBody); } catch { return { accepted: false as const, inbound: 0 }; }
  const inbound: { message: unknown; contacts: unknown[] }[] = [];
  for (const e of body.entry ?? []) for (const ch of e.changes ?? []) {
    for (const s of ch.value?.statuses ?? []) {
      if (!['sent', 'delivered', 'read', 'failed'].includes(s.status)) continue;
      const [m] = await db.select({ id: whatsappMessages.id, status: whatsappMessages.status, customerId: whatsappMessages.customerId }).from(whatsappMessages).where(eq(whatsappMessages.providerMessageId, s.id));
      if (!m) continue;
      const next = nextWhatsappStatus(m.status, s.status as 'sent' | 'delivered' | 'read' | 'failed');
      if (!next) continue;
      const at = new Date();
      await db.update(whatsappMessages).set({
        status: next, ...(next === 'DELIVERED' ? { deliveredAt: at } : next === 'READ' ? { readAt: at } : next === 'FAILED' ? { failedAt: at, reason: s.errors?.[0]?.title ?? 'Not delivered' } : {}),
      }).where(and(eq(whatsappMessages.id, m.id), eq(whatsappMessages.status, m.status)));
      if (next === 'FAILED') await failedItem(db, m.id, m.customerId);
    }
    for (const msg of ch.value?.messages ?? []) inbound.push({ message: msg, contacts: ch.value?.contacts ?? [] });
  }
  const { stored } = await storeInboundMessages(db, inbound);
  return { accepted: true as const, inbound: stored };
}

// ---------------------------------------------------------------- outbox

export async function whatsappOutbox(db: DbOrTx, actor: Actor, status?: string) {
  assertCan(actor, 'whatsapp.view');
  return db.select({
    id: whatsappMessages.id, cid: customers.cid, name: customers.fullName, kind: whatsappMessages.kind, language: whatsappMessages.language, body: whatsappMessages.body,
    status: whatsappMessages.status, reason: whatsappMessages.reason, createdAt: whatsappMessages.createdAt, sentAt: whatsappMessages.sentAt, readAt: whatsappMessages.readAt,
  }).from(whatsappMessages).innerJoin(customers, eq(customers.id, whatsappMessages.customerId))
    .where(status ? eq(whatsappMessages.status, status) : undefined).orderBy(desc(whatsappMessages.createdAt)).limit(300);
}
