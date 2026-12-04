// Stage 11 · D — WhatsApp inbox (PDF §8.3 "a document a customer sends to MMGC's WhatsApp number is filed to their
// record"; PO 3 Dec: AI only suggests, a person confirms). Each inbound message is stored once, matched to the one customer
// with that phone (none / several → unlinked), sent to a team's inbox per whatsapp.routing (unset → the OH). STOP / YES
// change consent. Photos and PDFs are fetched by the worker (never in the webhook request) and Operations files them as the
// customer's document. Replies are free text only inside 24 hours of the customer's last message, by Operations or
// Collection, and never carry an Aadhaar, PAN or account number.
import type { S3Client } from '@aws-sdk/client-s3';
import { z } from 'zod';
import { and, customerPhones, customers, desc, eq, inArray, isNull, whatsappConsents, whatsappInbound, whatsappReplies, type DbOrTx } from '@mmgc/db';
import { CUSTOMER_UPLOAD_DOCUMENT_TYPES, classifyInbound, consentReply, inReplyWindow, waNumber, type InboxTeam } from '@mmgc/domain';
import { uploadCustomerDocument } from '@mmgc/kyc';
import {
  ConflictError, NotFoundError, ValidationError, assertCan, createActionItem, completeActionItemsByDedupeKey, filesBucket, getObjectBytes, getSetting,
  lookupHash, parseInput, putObject, recordAudit, scrubText, type Actor,
} from '@mmgc/platform';
import { WhatsappSendError, type WhatsappSender } from './whatsapp-sender';

type Raw = { from?: string; id?: string; timestamp?: string; type?: string; text?: { body?: string }; image?: { id?: string; mime_type?: string; caption?: string };
  document?: { id?: string; mime_type?: string; caption?: string; filename?: string }; audio?: { id?: string; mime_type?: string }; voice?: { id?: string; mime_type?: string } };
const MEDIA_MIMES = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf', 'audio/ogg', 'audio/mpeg', 'audio/aac', 'audio/mp4', 'audio/amr'];

/** From the webhook (after its signature check): store each message once; route it; STOP / YES change consent. */
export async function storeInboundMessages(db: DbOrTx, inbound: { message: unknown }[]) {
  let stored = 0;
  const routing = await getSetting(db, 'whatsapp.routing');
  for (const { message } of inbound) {
    const m = message as Raw;
    const phone = waNumber(m.from);
    if (!m.id || !phone) continue;
    const type = m.type === 'text' ? 'TEXT' : m.type === 'image' ? 'IMAGE' : m.type === 'document' ? 'DOCUMENT' : m.type === 'audio' || m.type === 'voice' ? 'AUDIO' : 'OTHER';
    const media = m.image ?? m.document ?? m.audio ?? m.voice;
    const text = (m.text?.body ?? m.image?.caption ?? m.document?.caption ?? null)?.slice(0, 4000) ?? null;
    const matches = await db.select({ customerId: customerPhones.customerId }).from(customerPhones).where(eq(customerPhones.phoneHash, lookupHash('PHONE', phone.slice(2))));
    const ids = [...new Set(matches.map((x) => x.customerId))];
    const customerId = ids.length === 1 ? ids[0]! : null;
    const { team, complaintWords } = classifyInbound(type, text);
    const assigneeRole = routing?.[team] ?? 'OH';
    const receivedAt = m.timestamp && /^\d+$/.test(m.timestamp) ? new Date(Number(m.timestamp) * 1000) : new Date();
    const [row] = await db.insert(whatsappInbound).values({
      providerMessageId: m.id, fromPhone: phone, customerId, type, text, mediaId: media?.id ?? null, mediaMime: media?.mime_type?.split(';')[0] ?? null,
      team, assigneeRole, complaintWords, receivedAt,
    }).onConflictDoNothing().returning({ id: whatsappInbound.id });
    if (!row) continue;
    stored++;
    const reply = type === 'TEXT' ? consentReply(text) : null;
    if (reply && customerId) {
      await db.insert(whatsappConsents).values({ customerId, given: reply === 'YES', source: reply === 'STOP' ? 'STOP' : 'REPLY', note: 'WhatsApp reply' });
      await db.update(whatsappInbound).set({ status: 'DONE', handledAt: new Date() }).where(eq(whatsappInbound.id, row.id));
      continue;
    }
    const [c] = customerId ? await db.select({ cid: customers.cid, branchId: customers.branchId }).from(customers).where(eq(customers.id, customerId)) : [];
    await createActionItem(db, { kind: 'whatsapp.inbound', assigneeRole: assigneeRole as Actor['roles'][number], ...(c ? { branchId: c.branchId } : {}), entityType: 'whatsapp_inbound', entityId: row.id,
      href: `/whatsapp/inbox#in-${row.id}`, params: { who: c?.cid ?? `…${phone.slice(-4)}`, team }, dedupeKey: `whatsapp.inbound:${row.id}` });
  }
  return { stored };
}

/** Worker: fetch photos / PDFs / voice notes to storage (10 MB; those types only). */
export async function fetchInboundMedia(db: DbOrTx, s3: S3Client, sender: WhatsappSender | null) {
  if (!sender) return { fetched: 0 };
  const due = await db.select().from(whatsappInbound).where(and(isNull(whatsappInbound.mediaKey), isNull(whatsappInbound.mediaError), inArray(whatsappInbound.type, ['IMAGE', 'DOCUMENT', 'AUDIO']))).limit(50);
  let fetched = 0;
  for (const m of due) {
    if (!m.mediaId) continue;
    try {
      const f = await sender.downloadMedia(m.mediaId);
      if (!MEDIA_MIMES.includes(f.mime) || f.bytes.byteLength === 0 || f.bytes.byteLength > 10 * 1024 * 1024) throw new WhatsappSendError('Only photos, PDFs and voice notes of up to 10 MB are kept.');
      const key = `whatsapp/inbound/${m.id}`;
      await putObject(s3, filesBucket(), key, f.bytes, f.mime);
      await db.update(whatsappInbound).set({ mediaKey: key, mediaMime: f.mime }).where(eq(whatsappInbound.id, m.id));
      fetched++;
    } catch (e) {
      if (!(e instanceof WhatsappSendError)) throw e;
      await db.update(whatsappInbound).set({ mediaError: e.message }).where(eq(whatsappInbound.id, m.id));
    }
  }
  return { fetched };
}

const ROLE_SEES = (actor: Actor) => actor.roles.includes('MD') ? null : actor.roles;

/** whatsapp.inbox: my roles' messages (MDs: all), newest first. */
export async function whatsappInbox(db: DbOrTx, actor: Actor, q: { status?: 'NEW' | 'DONE' | 'FILED'; team?: InboxTeam } = {}) {
  assertCan(actor, 'whatsapp.inbox');
  const roles = ROLE_SEES(actor);
  return db.select({
    m: whatsappInbound, cid: customers.cid, name: customers.fullName,
  }).from(whatsappInbound).leftJoin(customers, eq(customers.id, whatsappInbound.customerId))
    .where(and(eq(whatsappInbound.status, q.status ?? 'NEW'), q.team ? eq(whatsappInbound.team, q.team) : undefined, roles ? inArray(whatsappInbound.assigneeRole, roles) : undefined))
    .orderBy(desc(whatsappInbound.receivedAt)).limit(300);
}

async function ownInbound(db: DbOrTx, actor: Actor, id: string) {
  const [m] = await db.select().from(whatsappInbound).where(eq(whatsappInbound.id, id));
  if (!m) throw new NotFoundError('That message was not found.');
  const roles = ROLE_SEES(actor);
  if (roles && !roles.includes(m.assigneeRole as Actor['roles'][number])) throw new NotFoundError('That message was not found.');
  return m;
}

/** whatsapp.inbox: handled (no document to file). */
export async function markInboundDone(db: DbOrTx, actor: Actor, id: string) {
  assertCan(actor, 'whatsapp.inbox');
  const m = await ownInbound(db, actor, id);
  if (m.status !== 'NEW') throw new ConflictError('This message is already handled.');
  await db.update(whatsappInbound).set({ status: 'DONE', handledBy: actor.staffId, handledAt: new Date() }).where(and(eq(whatsappInbound.id, id), eq(whatsappInbound.status, 'NEW')));
  await completeActionItemsByDedupeKey(db, `whatsapp.inbound:${id}`);
}

/** documents.upload: file a received photo / PDF as the customer's document (the person picks the type and customer). */
export async function fileInboundDocument(db: DbOrTx, s3: S3Client, actor: Actor, input: unknown) {
  assertCan(actor, 'whatsapp.inbox');
  const v = parseInput(z.object({ id: z.uuid(), type: z.enum(CUSTOMER_UPLOAD_DOCUMENT_TYPES, 'Choose the document type.'), cid: z.string().trim().toUpperCase().regex(/^CID\d+$/, 'Enter the customer id, like CID0901.') }).strict(), input);
  const m = await ownInbound(db, actor, v.id);
  if (m.status === 'FILED') throw new ConflictError('This document is already filed.');
  if (!m.mediaKey || !m.mediaMime || m.type === 'AUDIO') throw new ConflictError('There is no photo or PDF to file (yet).');
  const [c] = await db.select({ id: customers.id }).from(customers).where(eq(customers.cid, v.cid));
  if (!c) throw new ValidationError('No customer has that id.', { cid: 'No customer has that id.' });
  const bytes = await getObjectBytes(s3, filesBucket(), m.mediaKey);
  const doc = await uploadCustomerDocument(db, s3, actor, { customerId: c.id, type: v.type, file: { bytes, mime: m.mediaMime, name: `whatsapp-${m.providerMessageId.slice(-8)}` } });
  await db.update(whatsappInbound).set({ status: 'FILED', documentId: doc.documentId, customerId: m.customerId ?? c.id, handledBy: actor.staffId, handledAt: new Date() }).where(eq(whatsappInbound.id, m.id));
  await completeActionItemsByDedupeKey(db, `whatsapp.inbound:${m.id}`);
  await recordAudit(db, { actorStaffId: actor.staffId, ip: actor.ip ?? null, action: 'whatsapp.fileDocument', entityType: 'whatsapp_inbound', entityId: m.id, after: { documentId: doc.documentId, type: v.type } });
  return doc;
}

const ACCOUNT_LIKE = /(?<!\d)\d{11,18}(?!\d)/;
/** whatsapp.reply: free text inside 24 hours of the customer's last message; never an identity or account number. */
export async function replyToInbound(db: DbOrTx, sender: WhatsappSender | null, actor: Actor, input: unknown, now = new Date()) {
  assertCan(actor, 'whatsapp.reply');
  const v = parseInput(z.object({ id: z.uuid(), text: z.string().trim().min(1, 'Write the reply.').max(1000) }).strict(), input);
  if (scrubText(v.text) !== v.text || ACCOUNT_LIKE.test(v.text)) throw new ValidationError('A reply may not carry an Aadhaar, PAN or account number.', { text: 'Remove the number.' });
  const m = await ownInbound(db, actor, v.id);
  const [last] = await db.select({ at: whatsappInbound.receivedAt }).from(whatsappInbound).where(eq(whatsappInbound.fromPhone, m.fromPhone)).orderBy(desc(whatsappInbound.receivedAt)).limit(1);
  if (!inReplyWindow(last!.at, now)) throw new ConflictError('More than 24 hours have passed since the customer last wrote. WhatsApp allows only an approved template now.');
  if (!sender) throw new ValidationError('The WhatsApp API is not set up yet.');
  let sent: { id: string };
  try { sent = await sender.sendText({ to: m.fromPhone, text: v.text }); } catch (e) { if (e instanceof WhatsappSendError) throw new ConflictError(e.message); throw e; }
  await db.insert(whatsappReplies).values({ inboundId: m.id, text: v.text, providerMessageId: sent.id, sentBy: actor.staffId });
  return { sent: true };
}

export async function inboundReplies(db: DbOrTx, inboundIds: string[]) {
  if (!inboundIds.length) return [];
  return db.select().from(whatsappReplies).where(inArray(whatsappReplies.inboundId, inboundIds)).orderBy(whatsappReplies.createdAt);
}
