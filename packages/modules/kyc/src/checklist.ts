// Owner: T3 (Documents & checklist). Templates: setting 'documents.checklists'.
import {
  and, asc, customerChecklistItems, customerPhones, customers, desc, documents, eq, isNull, ne, sql, staff, type DbOrTx,
} from '@mmgc/db';
import {
  CHECKLIST_STATUSES, normalizeMobile, type AadhaarQrStatus, type ChecklistStatus, type CustomerLanguage, type DocumentType,
} from '@mmgc/domain';
import { NotFoundError, ValidationError, assertCan, getSetting, parseInput, recordAudit, type Actor } from '@mmgc/platform';
import { getCustomerRef, recordCustomerEvent } from '@mmgc/customers';
import { z } from 'zod';

export interface ChecklistItemView {
  code: string;
  label: string;
  documentType: DocumentType | null;
  required: boolean;
  status: ChecklistStatus;
  /** A current document of documentType exists. */
  hasDocument: boolean;
  markedByName: string | null;
  markedAt: Date | null;
  note: string | null;
}

export interface ChecklistView {
  requestType: string;
  label: string;
  items: ChecklistItemView[];
}

/** A cancelled cheque satisfies the "passbook or cheque" item. */
export function documentSatisfies(itemType: DocumentType | null, docType: DocumentType): boolean {
  if (itemType === null) return false;
  return itemType === docType || (itemType === 'PASSBOOK' && docType === 'CHEQUE');
}

async function currentDocumentTypes(db: DbOrTx, customerId: string): Promise<DocumentType[]> {
  const rows = await db
    .select({ type: documents.type })
    .from(documents)
    // A rejected document does not satisfy an item: it has to be brought again.
    .where(and(
      eq(documents.customerId, customerId), isNull(documents.supersededAt), isNull(documents.loanId), ne(documents.verificationStatus, 'REJECTED'),
    ));
  return rows.map((r) => r.type);
}

async function template(db: DbOrTx, requestType: string) {
  const templates = await getSetting(db, 'documents.checklists');
  return templates.find((x) => x.requestType === requestType) ?? null;
}

/** Every configured checklist (request type + label), for choosing which to show. */
export async function listChecklistTemplates(db: DbOrTx): Promise<{ requestType: string; label: string }[]> {
  return (await getSetting(db, 'documents.checklists')).map((x) => ({ requestType: x.requestType, label: x.label }));
}

export async function getCustomerChecklist(db: DbOrTx, actor: Actor, customerId: string, requestType: string): Promise<ChecklistView> {
  const ref = await getCustomerRef(db, actor, customerId, 'customers.view');
  const tpl = await template(db, requestType);
  if (!tpl) throw new NotFoundError('This checklist is not set up. Ask the MD to add it in settings.');
  const [rows, docTypes] = await Promise.all([
    db
      .select({
        itemCode: customerChecklistItems.itemCode, status: customerChecklistItems.status, note: customerChecklistItems.note,
        markedAt: customerChecklistItems.markedAt, markedByName: staff.name,
      })
      .from(customerChecklistItems)
      .leftJoin(staff, eq(staff.id, customerChecklistItems.markedBy))
      .where(and(
        eq(customerChecklistItems.customerId, ref.id), eq(customerChecklistItems.requestType, requestType), isNull(customerChecklistItems.loanId),
      )),
    currentDocumentTypes(db, ref.id),
  ]);
  const byCode = new Map(rows.map((r) => [r.itemCode, r]));
  return {
    requestType: tpl.requestType,
    label: tpl.label,
    items: tpl.items.map((i) => {
      const r = byCode.get(i.code);
      return {
        code: i.code,
        label: i.label,
        documentType: i.documentType,
        required: i.required,
        status: r?.status ?? 'NOT_MARKED',
        hasDocument: docTypes.some((d) => documentSatisfies(i.documentType, d)),
        markedByName: r?.markedByName ?? null,
        markedAt: r?.markedAt ?? null,
        note: r?.note ?? null,
      };
    }),
  };
}

/**
 * System check (no actor; the caller has already scoped the customer): the required items of a request type's checklist
 * still missing for a customer — not marked "with us" and no current document. null = the checklist is not set up.
 * Stage 5: no TAKEOVER / TAKEOVER_FUNDING checklist, or an item missing, and the lender is not paid (SL 5#6).
 */
export async function missingChecklistItemsFor(db: DbOrTx, customerId: string, requestType: string): Promise<string[] | null> {
  const tpl = await template(db, requestType);
  if (!tpl) return null;
  const [marked, docTypes] = await Promise.all([
    db.select({ itemCode: customerChecklistItems.itemCode, status: customerChecklistItems.status }).from(customerChecklistItems)
      .where(and(eq(customerChecklistItems.customerId, customerId), eq(customerChecklistItems.requestType, requestType), isNull(customerChecklistItems.loanId))),
    currentDocumentTypes(db, customerId),
  ]);
  const withUs = new Set(marked.filter((m) => m.status === 'WITH_US').map((m) => m.itemCode));
  return tpl.items.filter((i) => i.required && !withUs.has(i.code) && !docTypes.some((d) => documentSatisfies(i.documentType, d))).map((i) => i.label);
}

/**
 * Items still missing: not marked "with us" and no current document for them. Required items only unless
 * includeOptional. Used for the WhatsApp request and the 360 overview. Pure.
 */
export function missingChecklistLabels(view: ChecklistView, opts: { includeOptional?: boolean } = {}): string[] {
  return view.items
    .filter((i) => (i.required || opts.includeOptional) && i.status !== 'WITH_US' && !i.hasDocument)
    .map((i) => i.label);
}

/**
 * Required REGISTRATION items still missing for a customer (the Customer 360 overview tile), by the same rule as the
 * documents tab. customers.view + branch scope (NotFoundError outside it). No REGISTRATION template → nothing missing.
 */
export async function missingRegistrationDocuments(db: DbOrTx, actor: Actor, customerId: string): Promise<string[]> {
  if (!(await template(db, 'REGISTRATION'))) {
    await getCustomerRef(db, actor, customerId, 'customers.view');
    return [];
  }
  return missingChecklistLabels(await getCustomerChecklist(db, actor, customerId, 'REGISTRATION'));
}

const markSchema = z.object({
  customerId: z.string().min(1),
  requestType: z.string().min(1).max(40),
  itemCode: z.string().min(1).max(40),
  status: z.enum(CHECKLIST_STATUSES, { message: 'Choose with us, with customer or not marked.' }),
  note: z.string().trim().max(300, 'Keep the note under 300 characters.').nullish(),
});

/** documents.upload; CHECKLIST_MARKED event. */
export async function markChecklistItem(
  db: DbOrTx, actor: Actor, input: { customerId: string; requestType: string; itemCode: string; status: ChecklistStatus; note?: string | null },
): Promise<void> {
  assertCan(actor, 'documents.upload');
  const p = parseInput(markSchema, input);
  const ref = await getCustomerRef(db, actor, p.customerId, 'documents.upload');
  const tpl = await template(db, p.requestType);
  if (!tpl || !tpl.items.some((i) => i.code === p.itemCode)) {
    throw new ValidationError('This checklist item is not set up. Reload the page.', { itemCode: 'Unknown item' });
  }
  await db.transaction(async (tx) => {
    const [before] = await tx
      .select({ status: customerChecklistItems.status, note: customerChecklistItems.note })
      .from(customerChecklistItems)
      .where(and(
        eq(customerChecklistItems.customerId, ref.id), eq(customerChecklistItems.requestType, p.requestType),
        eq(customerChecklistItems.itemCode, p.itemCode), isNull(customerChecklistItems.loanId),
      ))
      .for('update');
    const values = { status: p.status, note: p.note || null, markedBy: actor.staffId, markedAt: sql`now()` };
    await tx
      .insert(customerChecklistItems)
      .values({ customerId: ref.id, requestType: p.requestType, itemCode: p.itemCode, ...values })
      .onConflictDoUpdate({
        target: [customerChecklistItems.customerId, customerChecklistItems.requestType, customerChecklistItems.itemCode, customerChecklistItems.loanId],
        set: values,
      });
    const after = { requestType: p.requestType, itemCode: p.itemCode, status: p.status, note: p.note || null };
    await recordCustomerEvent(tx, {
      customerId: ref.id, kind: 'CHECKLIST_MARKED', actorStaffId: actor.staffId, entityType: 'checklist', entityId: `${p.requestType}:${p.itemCode}`,
      summary: { requestType: p.requestType, itemCode: p.itemCode, status: p.status },
    });
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'checklist.marked', entityType: 'customer', entityId: ref.id,
      before: before ?? { status: 'NOT_MARKED', note: null }, after, ip: actor.ip,
    });
  });
}

/**
 * After an upload: items satisfied by the new document's type that are still NOT_MARKED become "with us" (marked by the
 * uploader), in every configured checklist, each with a CHECKLIST_UPDATED event (byUpload). Manual marks are never
 * overridden. Run inside the upload transaction.
 */
export async function markChecklistForUpload(tx: DbOrTx, actor: Actor, customerId: string, type: DocumentType): Promise<number> {
  const templates = await getSetting(tx, 'documents.checklists');
  let marked = 0;
  for (const tpl of templates) {
    for (const item of tpl.items.filter((i) => documentSatisfies(i.documentType, type))) {
      const values = { status: 'WITH_US' as const, markedBy: actor.staffId, markedAt: sql`now()` };
      // Only an item nobody has marked yet: a manual "with us" or "with customer" stays as the person set it.
      const changed = await tx
        .insert(customerChecklistItems)
        .values({ customerId, requestType: tpl.requestType, itemCode: item.code, ...values })
        .onConflictDoUpdate({
          target: [customerChecklistItems.customerId, customerChecklistItems.requestType, customerChecklistItems.itemCode, customerChecklistItems.loanId],
          set: values,
          setWhere: eq(customerChecklistItems.status, 'NOT_MARKED'),
        })
        .returning({ id: customerChecklistItems.id });
      if (changed.length === 0) continue;
      await recordCustomerEvent(tx, {
        customerId, kind: 'CHECKLIST_UPDATED', actorStaffId: actor.staffId, entityType: 'checklist', entityId: `${tpl.requestType}:${item.code}`,
        summary: { requestType: tpl.requestType, itemCode: item.code, status: 'WITH_US', byUpload: true },
      });
      marked += 1;
    }
  }
  return marked;
}

export interface DocumentContact {
  customerId: string;
  cid: string;
  fullName: string;
  preferredLanguage: CustomerLanguage;
  /** A WhatsApp-capable number (primary first), else the primary number; null when none. */
  whatsappPhone: string | null;
  /** VERIFIED = the Aadhaar was read from its signed QR (the printed card is then never sent to AI). */
  aadhaarQrStatus: AadhaarQrStatus;
}

/** What the documents tab needs about the customer (name, language, WhatsApp number). customers.view, branch-scoped. */
export async function getDocumentContact(db: DbOrTx, actor: Actor, customerId: string): Promise<DocumentContact> {
  const ref = await getCustomerRef(db, actor, customerId, 'customers.view');
  const [c] = await db
    .select({ fullName: customers.fullName, preferredLanguage: customers.preferredLanguage, aadhaarQrStatus: customers.aadhaarQrStatus })
    .from(customers)
    .where(eq(customers.id, ref.id));
  const phones = await db
    .select({ phone: customerPhones.phone, whatsapp: customerPhones.whatsapp, isPrimary: customerPhones.isPrimary })
    .from(customerPhones)
    .where(eq(customerPhones.customerId, ref.id))
    .orderBy(desc(customerPhones.whatsapp), desc(customerPhones.isPrimary), asc(customerPhones.phone));
  const pick = phones.find((p) => p.whatsapp) ?? phones.find((p) => p.isPrimary) ?? null;
  return {
    customerId: ref.id, cid: ref.cid, fullName: c!.fullName, preferredLanguage: c!.preferredLanguage, whatsappPhone: pick?.phone ?? null,
    aadhaarQrStatus: c!.aadhaarQrStatus,
  };
}

const requestSchema = z.object({
  customerId: z.string().min(1),
  requestType: z.string().min(1).max(40),
  items: z.array(z.string().trim().min(1).max(80)).min(1, 'Nothing is missing, so there is nothing to request.').max(30),
  channel: z.enum(['WHATSAPP']),
});

/**
 * documents.upload: records that the customer was asked for the missing items (DOCUMENTS_REQUESTED event + audit
 * 'documents.requested'). Item labels only — never the phone number or the message text.
 */
export async function recordDocumentsRequested(
  db: DbOrTx, actor: Actor, input: { customerId: string; requestType: string; items: string[]; channel: 'WHATSAPP' },
): Promise<void> {
  assertCan(actor, 'documents.upload');
  const p = parseInput(requestSchema, input);
  const ref = await getCustomerRef(db, actor, p.customerId, 'documents.upload');
  const summary = { requestType: p.requestType, items: p.items, channel: p.channel };
  await db.transaction(async (tx) => {
    await recordCustomerEvent(tx, {
      customerId: ref.id, kind: 'DOCUMENTS_REQUESTED', actorStaffId: actor.staffId, entityType: 'checklist', entityId: p.requestType, summary,
    });
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'documents.requested', entityType: 'customer', entityId: ref.id, after: summary, ip: actor.ip });
  });
}

const REQUEST_TEXT: Record<'ta' | 'en', (items: string) => string> = {
  en: (items) =>
    `Dear customer, to complete your records with us we still need: ${items}. Please bring or send them at your convenience. Thank you.`,
  ta: (items) =>
    `வணக்கம். உங்கள் பதிவை முடிக்க பின்வரும் ஆவணங்கள் இன்னும் தேவை: ${items}. உங்களுக்கு வசதியான நேரத்தில் கொண்டு வரவும் அல்லது அனுப்பவும். நன்றி.`,
};

/** wa.me link with the given prefilled text (the web builds the text from its i18n messages). Pure. */
export function whatsAppLink(phone: string, text: string): string {
  const mobile = normalizeMobile(phone);
  if (!mobile) throw new ValidationError('This customer has no valid mobile number for WhatsApp.');
  if (!text.trim()) throw new ValidationError('Nothing is missing, so there is nothing to request.');
  return `https://wa.me/91${mobile}?text=${encodeURIComponent(text)}`;
}

/**
 * wa.me link with a prefilled request for the missing items, in the customer's language. Pure. Built-in fallback text;
 * the documents view uses whatsAppLink with the text from messages (documents.whatsappText.en / .ta).
 */
export function missingItemsWhatsAppLink(phone: string, missingLabels: string[], language: 'ta' | 'en'): string {
  const items = missingLabels.map((l) => l.trim()).filter(Boolean);
  if (items.length === 0) throw new ValidationError('Nothing is missing, so there is nothing to request.');
  return whatsAppLink(phone, (REQUEST_TEXT[language] ?? REQUEST_TEXT.en)(items.join(', ')));
}
