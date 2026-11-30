// Owner: T4 (Customer 360 & relationships).
import { z } from 'zod';
import {
  actionItems, and, asc, complaints, count, customerEvents, customerNotes, customers, desc, eq, inArray, isNull, lt, noteMentions, nominees,
  referralPartners, sql, staff, staffRoles, type DbOrTx,
} from '@mmgc/db';
import {
  COMPLAINT_CATEGORIES, COMPLAINT_STATUSES, REFERRAL_PARTNER_TYPES, isIsoDate, isUuid, normalizeMobile, todayIST,
  type ComplaintStatus, type Role,
} from '@mmgc/domain';
import {
  ConflictError, ForbiddenError, NotFoundError, StaleEditError, ValidationError, assertCan, branchScope, can, completeActionItemsByDedupeKey,
  createActionItem, parseInput, recordAudit, scrubText, type Actor, type Permission,
} from '@mmgc/platform';
import { getCustomerRef } from './access';
import { recordCustomerEvent } from './events';
import type {
  AddNoteInput, ComplaintListQuery, ComplaintRow, CustomerEventRow, NomineeInput, NomineeRow, NoteRow, OpenComplaintInput, Page,
  ReferralPartnerInput, ReferralPartnerRow, UpdateComplaintInput,
} from './types';

// ---------- shared helpers ----------

const uuid = (msg = 'Pick from the list') => z.string().refine(isUuid, msg);
const isoDate = (msg = 'Enter a date as YYYY-MM-DD') => z.string().refine(isIsoDate, msg);
const optionalMobile = z
  .string()
  .nullish()
  .transform((v, ctx) => {
    if (v == null || v.trim() === '') return null;
    const m = normalizeMobile(v);
    if (!m) ctx.addIssue({ code: 'custom', message: 'Enter a 10-digit mobile number' });
    return m;
  });

export interface StaffOption {
  id: string;
  name: string;
}

interface StaffWithRoles {
  id: string;
  name: string;
  active: boolean;
  branchId: string;
  roles: Role[];
}

async function staffWithRoles(db: DbOrTx, ids?: readonly string[]): Promise<StaffWithRoles[]> {
  if (ids && ids.length === 0) return [];
  const rows = await db
    .select({ id: staff.id, name: staff.name, active: staff.active, branchId: staff.branchId, role: staffRoles.role })
    .from(staff)
    .innerJoin(staffRoles, eq(staffRoles.staffId, staff.id))
    .where(ids ? inArray(staff.id, [...ids]) : undefined);
  const byId = new Map<string, StaffWithRoles>();
  for (const r of rows) {
    const s = byId.get(r.id) ?? { id: r.id, name: r.name, active: r.active, branchId: r.branchId, roles: [] };
    s.roles.push(r.role);
    byId.set(r.id, s);
  }
  return [...byId.values()];
}

/** Can this staff member use `p` on a record of `branchId` (role + D1 branch scope)? */
const reaches = (s: StaffWithRoles, p: Permission, branchId: string) =>
  s.active && can({ staffId: s.id, roles: s.roles, branchId: s.branchId, ip: null }, p, { branchId });

/** Active staff who may use `p` on this customer (mention picker: customers.view; complaint owners: complaints.manage). */
export async function listStaffForCustomer(
  db: DbOrTx, actor: Actor, customerId: string, p: 'customers.view' | 'complaints.manage',
): Promise<StaffOption[]> {
  const ref = await getCustomerRef(db, actor, customerId, 'customers.view');
  return (await staffWithRoles(db))
    .filter((s) => reaches(s, p, ref.branchId))
    .map((s) => ({ id: s.id, name: s.name }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Possible complaint owners for a new complaint before the customer is known: active staff with complaints.manage who
 * can work in the actor's scope (all-branch roles, or the actor's branch). The service still checks the customer's branch.
 */
export async function listComplaintOwners(db: DbOrTx, actor: Actor): Promise<StaffOption[]> {
  assertCan(actor, 'complaints.manage');
  const scope = branchScope(actor, 'complaints.manage');
  return (await staffWithRoles(db))
    .filter((s) => s.active && can({ staffId: s.id, roles: s.roles, branchId: s.branchId, ip: null }, 'complaints.manage', scope ? { branchId: scope } : {}))
    .map((s) => ({ id: s.id, name: s.name }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

// ---------- timeline ----------

const eventMs = sql`date_trunc('milliseconds', ${customerEvents.at})`;

/**
 * Timeline, newest first; `before` pages by `at`. customers.view (branch-scoped).
 * Times are compared to the millisecond (a JS Date's precision), and a page never ends inside a group of events that
 * share one time (e.g. written in one transaction): the page is extended to the whole group, so `before = last.at`
 * never skips one.
 */
export async function listCustomerEvents(
  db: DbOrTx, actor: Actor, customerId: string, opts: { before?: Date; limit?: number } = {},
): Promise<CustomerEventRow[]> {
  const ref = await getCustomerRef(db, actor, customerId, 'customers.view');
  const limit = Math.min(Math.max(Math.trunc(opts.limit ?? 50), 1), 200);
  const select = () =>
    db
      .select({
        id: customerEvents.id, kind: customerEvents.kind, at: customerEvents.at, actorName: staff.name,
        entityType: customerEvents.entityType, entityId: customerEvents.entityId, summary: customerEvents.summary,
      })
      .from(customerEvents)
      .leftJoin(staff, eq(staff.id, customerEvents.actorStaffId));
  const rows = await select()
    .where(and(eq(customerEvents.customerId, ref.id), opts.before ? sql`${eventMs} < ${opts.before.toISOString()}::timestamptz` : undefined))
    .orderBy(desc(customerEvents.at), desc(customerEvents.id))
    .limit(limit);
  if (rows.length === limit) {
    const last = rows.at(-1)!;
    const rest = await select()
      .where(and(
        eq(customerEvents.customerId, ref.id),
        sql`${eventMs} = ${last.at.toISOString()}::timestamptz`,
        sql`${customerEvents.id} NOT IN (${sql.join(rows.map((r) => sql`${r.id}::uuid`), sql`, `)})`,
      ))
      .orderBy(desc(customerEvents.at), desc(customerEvents.id));
    rows.push(...rest);
  }
  return rows.map((r) => ({ ...r, summary: (r.summary ?? {}) as Record<string, unknown> }));
}

// ---------- notes ----------

const noteSchema = z.object({
  customerId: uuid('This customer was not found.'),
  // Minor 2: an Aadhaar or PAN typed into free text is never stored (scrubText); the vault is the only place for them.
  body: z.string().trim().min(1, 'Write the note').max(4000, 'Keep the note under 4,000 characters').transform(scrubText),
  mentionStaffIds: z.array(uuid()).max(20, 'Mention at most 20 colleagues').optional(),
  pinned: z.boolean().optional(),
});

/** Adds a note (customers.view), raises 'customer360.mention' action items, NOTE_ADDED event. */
export async function addCustomerNote(db: DbOrTx, actor: Actor, input: AddNoteInput): Promise<{ noteId: string }> {
  const v = parseInput(noteSchema, input);
  const ref = await getCustomerRef(db, actor, v.customerId, 'customers.view');
  const mentionIds = [...new Set(v.mentionStaffIds ?? [])];
  const mentioned = await staffWithRoles(db, mentionIds);
  const blocked = mentionIds.filter((id) => {
    const s = mentioned.find((m) => m.id === id);
    return !s || !reaches(s, 'customers.view', ref.branchId);
  });
  if (blocked.length) {
    const names = mentioned.filter((m) => blocked.includes(m.id)).map((m) => m.name);
    throw new ValidationError(
      names.length
        ? `${names.join(', ')} cannot see this customer, so they cannot be mentioned. Remove them and save again.`
        : 'A mentioned colleague was not found. Remove them and save again.',
      { mentionStaffIds: 'Remove colleagues who cannot see this customer' },
    );
  }
  const [author] = await db.select({ name: staff.name }).from(staff).where(eq(staff.id, actor.staffId));
  return db.transaction(async (tx) => {
    const [note] = await tx
      .insert(customerNotes)
      .values({ customerId: ref.id, body: v.body, pinned: v.pinned ?? false, authorStaffId: actor.staffId })
      .returning({ id: customerNotes.id });
    const noteId = note!.id;
    if (mentionIds.length) await tx.insert(noteMentions).values(mentionIds.map((staffId) => ({ noteId, staffId })));
    for (const staffId of mentionIds) {
      if (staffId === actor.staffId) continue;
      await createActionItem(tx, {
        kind: 'customer360.mention', assigneeStaffId: staffId, entityType: 'customer_note', entityId: noteId,
        href: `/customers/${ref.cid}?tab=notes`, params: { by: author?.name ?? '', cid: ref.cid }, dedupeKey: `customer360.mention:${noteId}:${staffId}`,
      });
    }
    await recordCustomerEvent(tx, {
      customerId: ref.id, kind: 'NOTE_ADDED', actorStaffId: actor.staffId, entityType: 'customer_note', entityId: noteId,
      summary: { pinned: v.pinned ?? false, mentions: mentionIds.length },
    });
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'customer.noteAdded', entityType: 'customer', entityId: ref.id,
      after: { noteId, pinned: v.pinned ?? false, mentions: mentionIds.length }, ip: actor.ip,
    });
    return { noteId };
  });
}

/**
 * The mentioned colleague has opened this customer's notes: close their open 'customer360.mention' items for it.
 * customers.view (branch-scoped). Returns how many were closed.
 */
export async function markCustomerMentionsSeen(db: DbOrTx, actor: Actor, customerId: string): Promise<number> {
  const ref = await getCustomerRef(db, actor, customerId, 'customers.view');
  const open = await db
    .select({ key: actionItems.dedupeKey })
    .from(actionItems)
    .innerJoin(customerNotes, sql`${customerNotes.id}::text = ${actionItems.entityId}`)
    .where(and(
      eq(actionItems.kind, 'customer360.mention'), eq(actionItems.assigneeStaffId, actor.staffId), eq(actionItems.entityType, 'customer_note'),
      eq(customerNotes.customerId, ref.id), isNull(actionItems.doneAt),
    ));
  let closed = 0;
  for (const { key } of open) if (key) closed += await completeActionItemsByDedupeKey(db, key, actor.staffId);
  return closed;
}

export async function setNotePinned(db: DbOrTx, actor: Actor, noteId: string, pinned: boolean): Promise<void> {
  if (!isUuid(noteId)) throw new NotFoundError('This note was not found.');
  const [note] = await db.select({ customerId: customerNotes.customerId }).from(customerNotes).where(eq(customerNotes.id, noteId));
  if (!note) throw new NotFoundError('This note was not found.');
  const ref = await getCustomerRef(db, actor, note.customerId, 'customers.view');
  await db.transaction(async (tx) => {
    await tx.update(customerNotes).set({ pinned }).where(eq(customerNotes.id, noteId));
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'customer.notePinned', entityType: 'customer', entityId: ref.id, after: { noteId, pinned }, ip: actor.ip,
    });
  });
}

/** Pinned first, then newest. */
export async function listCustomerNotes(db: DbOrTx, actor: Actor, customerId: string): Promise<NoteRow[]> {
  const ref = await getCustomerRef(db, actor, customerId, 'customers.view');
  const rows = await db
    .select({
      id: customerNotes.id, body: customerNotes.body, pinned: customerNotes.pinned, authorStaffId: customerNotes.authorStaffId,
      authorName: staff.name, createdAt: customerNotes.createdAt,
    })
    .from(customerNotes)
    .innerJoin(staff, eq(staff.id, customerNotes.authorStaffId))
    .where(eq(customerNotes.customerId, ref.id))
    .orderBy(desc(customerNotes.pinned), desc(customerNotes.createdAt), desc(customerNotes.id));
  if (rows.length === 0) return [];
  const mentions = await db
    .select({ noteId: noteMentions.noteId, staffId: noteMentions.staffId, name: staff.name })
    .from(noteMentions)
    .innerJoin(staff, eq(staff.id, noteMentions.staffId))
    .where(inArray(noteMentions.noteId, rows.map((r) => r.id)))
    .orderBy(asc(staff.name));
  return rows.map((r) => ({
    ...r,
    mentions: mentions.filter((m) => m.noteId === r.id).map((m) => ({ staffId: m.staffId, name: m.name })),
  }));
}

// ---------- nominees ----------

const nomineeSchema = z.object({
  name: z.string().trim().min(1, 'Enter the nominee\'s name').max(120),
  relation: z.string().trim().min(1, 'Enter the relation, e.g. Wife or Son').max(60),
  phone: optionalMobile,
  dob: isoDate().nullish().transform((v) => v ?? null),
  address: z.string().trim().max(500).optional().transform((v) => v ?? ''),
  shareBps: z.number().int('Enter the share as a percentage').min(1, 'Each share must be more than 0%').max(10000, 'A share cannot be more than 100%'),
});
const nomineesSchema = z.array(nomineeSchema).max(10, 'Add at most 10 nominees');

export async function listNominees(db: DbOrTx, actor: Actor, customerId: string): Promise<NomineeRow[]> {
  const ref = await getCustomerRef(db, actor, customerId, 'customers.view');
  return db
    .select({
      id: nominees.id, name: nominees.name, relation: nominees.relation, phone: nominees.phone, dob: nominees.dob,
      address: nominees.address, shareBps: nominees.shareBps,
    })
    .from(nominees)
    .where(eq(nominees.customerId, ref.id))
    .orderBy(desc(nominees.shareBps), asc(nominees.name));
}

/** Audit/timeline view of nominees: no phone, DOB or address. */
const nomineeAudit = (n: { name: string; relation: string; shareBps: number; phone: string | null }) => ({
  name: n.name, relation: n.relation, shareBps: n.shareBps, hasPhone: n.phone !== null,
});

/** Replaces the customer's nominee list (customers.edit), NOMINEE_CHANGED event, audited. */
export async function saveNominees(db: DbOrTx, actor: Actor, customerId: string, nomineeList: NomineeInput[]): Promise<void> {
  const ref = await getCustomerRef(db, actor, customerId, 'customers.edit');
  const list = parseInput(nomineesSchema, nomineeList);
  const total = list.reduce((s, n) => s + n.shareBps, 0);
  if (total > 10000) {
    throw new ValidationError('The nominees\' shares add up to more than 100%. Lower them so the total is 100% or less.', { shareBps: 'Total over 100%' });
  }
  await db.transaction(async (tx) => {
    // Serialise saves for one customer: without the lock two saves could each delete, then both insert.
    await tx.select({ id: customers.id }).from(customers).where(eq(customers.id, ref.id)).for('update');
    const before = await tx.select().from(nominees).where(eq(nominees.customerId, ref.id));
    await tx.delete(nominees).where(eq(nominees.customerId, ref.id));
    if (list.length) {
      await tx.insert(nominees).values(list.map((n) => ({
        customerId: ref.id, name: n.name, relation: n.relation, phone: n.phone, dob: n.dob ?? null, address: n.address ?? '',
        shareBps: n.shareBps, createdBy: actor.staffId,
      })));
    }
    const [sum] = await tx.select({ bps: sql<number>`coalesce(sum(${nominees.shareBps}), 0)::int` }).from(nominees).where(eq(nominees.customerId, ref.id));
    if ((sum?.bps ?? 0) > 10000) {
      throw new ValidationError('The nominees\' shares add up to more than 100%. Lower them so the total is 100% or less.', { shareBps: 'Total over 100%' });
    }
    await recordCustomerEvent(tx, {
      customerId: ref.id, kind: 'NOMINEE_CHANGED', actorStaffId: actor.staffId, summary: { nominees: list.length, totalShareBps: total },
    });
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'customer.nomineesSaved', entityType: 'customer', entityId: ref.id,
      before: before.map(nomineeAudit), after: list.map(nomineeAudit), ip: actor.ip,
    });
  });
}

// ---------- referral partners ----------

const partnerSchema = z.object({
  name: z.string().trim().min(1, 'Enter the partner\'s name').max(120),
  phone: optionalMobile,
  type: z.enum(REFERRAL_PARTNER_TYPES, 'Pick a type'),
  commissionRule: z.unknown().optional(),
  notes: z.string().trim().max(1000).optional().transform((v) => v ?? ''),
  active: z.boolean().optional().transform((v) => v ?? true),
});

const partnerAudit = (p: { name: string; type: string; active: boolean; phone: string | null; notes: string }) => ({
  // Free-text notes can hold personal details: the audit records only whether there are any.
  name: p.name, type: p.type, active: p.active, hasPhone: p.phone !== null, hasNotes: p.notes.trim() !== '',
});

export async function listReferralPartners(db: DbOrTx, actor: Actor, opts: { includeInactive?: boolean } = {}): Promise<ReferralPartnerRow[]> {
  // Managers see the register; staff who edit customers need the list to link a customer to its referrer.
  if (!can(actor, 'referrals.manage') && !can(actor, 'customers.edit')) throw new ForbiddenError();
  const linked = db
    .select({ partnerId: customers.referralPartnerId, n: count().as('n') })
    .from(customers)
    .groupBy(customers.referralPartnerId)
    .as('linked');
  const rows = await db
    .select({
      id: referralPartners.id, name: referralPartners.name, phone: referralPartners.phone, type: referralPartners.type,
      notes: referralPartners.notes, active: referralPartners.active, customerCount: sql<number>`coalesce(${linked.n}, 0)::int`,
    })
    .from(referralPartners)
    .leftJoin(linked, eq(linked.partnerId, referralPartners.id))
    .where(opts.includeInactive ? undefined : eq(referralPartners.active, true))
    .orderBy(asc(referralPartners.name));
  return rows;
}

export async function createReferralPartner(db: DbOrTx, actor: Actor, input: ReferralPartnerInput): Promise<{ id: string }> {
  assertCan(actor, 'referrals.manage');
  const v = parseInput(partnerSchema, input);
  return db.transaction(async (tx) => {
    const [row] = await tx
      .insert(referralPartners)
      .values({ name: v.name, phone: v.phone, type: v.type, commissionRule: v.commissionRule ?? null, notes: v.notes, active: v.active, createdBy: actor.staffId })
      .returning({ id: referralPartners.id });
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'referralPartner.created', entityType: 'referral_partner', entityId: row!.id, after: partnerAudit(v), ip: actor.ip,
    });
    return { id: row!.id };
  });
}

export async function updateReferralPartner(db: DbOrTx, actor: Actor, id: string, input: ReferralPartnerInput): Promise<void> {
  assertCan(actor, 'referrals.manage');
  const v = parseInput(partnerSchema, input);
  if (!isUuid(id)) throw new NotFoundError('This referral partner was not found.');
  await db.transaction(async (tx) => {
    const [before] = await tx.select().from(referralPartners).where(eq(referralPartners.id, id)).for('update');
    if (!before) throw new NotFoundError('This referral partner was not found.');
    await tx
      .update(referralPartners)
      .set({ name: v.name, phone: v.phone, type: v.type, notes: v.notes, active: v.active, ...(v.commissionRule !== undefined ? { commissionRule: v.commissionRule } : {}) })
      .where(eq(referralPartners.id, id));
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'referralPartner.updated', entityType: 'referral_partner', entityId: id,
      before: partnerAudit(before), after: partnerAudit(v), ip: actor.ip,
    });
  });
}

/** customers.edit; REFERRAL_LINKED event. null unlinks. */
export async function linkCustomerReferral(db: DbOrTx, actor: Actor, customerId: string, partnerId: string | null): Promise<void> {
  const ref = await getCustomerRef(db, actor, customerId, 'customers.edit');
  let partnerName: string | null = null;
  const [linked] = await db.select({ partnerId: customers.referralPartnerId }).from(customers).where(eq(customers.id, ref.id));
  if (partnerId !== null && partnerId === linked?.partnerId) {
    // Unchanged (the partner may have gone inactive since): nothing to do, and no error for saving the form as it is.
    return;
  }
  if (partnerId !== null) {
    const [p] = isUuid(partnerId)
      ? await db.select({ name: referralPartners.name, active: referralPartners.active }).from(referralPartners).where(eq(referralPartners.id, partnerId))
      : [];
    if (!p?.active) throw new ValidationError('Pick an active referral partner from the list.', { partnerId: 'Pick an active referral partner' });
    partnerName = p.name;
  }
  await db.transaction(async (tx) => {
    const [before] = await tx.select({ partnerId: customers.referralPartnerId }).from(customers).where(eq(customers.id, ref.id)).for('update');
    await tx
      .update(customers)
      .set({ referralPartnerId: partnerId, version: sql`${customers.version} + 1` })
      .where(eq(customers.id, ref.id));
    await recordCustomerEvent(tx, {
      customerId: ref.id, kind: 'REFERRAL_LINKED', actorStaffId: actor.staffId, entityType: 'referral_partner', entityId: partnerId,
      summary: { partnerName },
    });
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'customer.referralLinked', entityType: 'customer', entityId: ref.id,
      before: { partnerId: before?.partnerId ?? null }, after: { partnerId }, ip: actor.ip,
    });
  });
}

// ---------- complaints ----------

const OPEN_STATUSES: ComplaintStatus[] = ['OPEN', 'IN_PROGRESS'];
const DONE_STATUSES: ComplaintStatus[] = ['RESOLVED', 'CLOSED'];
/** Allowed moves. CLOSED is final; RESOLVED can be reopened (IN_PROGRESS) or closed. */
export const COMPLAINT_TRANSITIONS: Record<ComplaintStatus, readonly ComplaintStatus[]> = {
  OPEN: ['IN_PROGRESS', 'RESOLVED'],
  IN_PROGRESS: ['OPEN', 'RESOLVED'],
  RESOLVED: ['IN_PROGRESS', 'CLOSED'],
  CLOSED: [],
};

const openComplaintSchema = z.object({
  customerId: uuid('This customer was not found.'),
  category: z.enum(COMPLAINT_CATEGORIES, 'Pick a category'),
  description: z.string().trim().min(1, 'Describe the complaint').max(2000, 'Keep the description under 2,000 characters').transform(scrubText),
  ownerStaffId: uuid().nullish().transform((v) => v ?? null),
  dueDate: isoDate('Enter the deadline as a date'),
});
const updateComplaintSchema = z.object({
  status: z.enum(COMPLAINT_STATUSES, 'Pick a status').optional(),
  ownerStaffId: uuid().nullish(),
  dueDate: isoDate('Enter the deadline as a date').optional(),
  resolution: z.string().trim().max(2000, 'Keep the resolution under 2,000 characters').transform(scrubText).nullish(),
});

const STATUS_WORDS: Record<ComplaintStatus, string> = { OPEN: 'open', IN_PROGRESS: 'in progress', RESOLVED: 'resolved', CLOSED: 'closed' };

const overdueKeys = (id: string, dueDate: string, ownerStaffId: string | null) => ({
  owner: ownerStaffId ? `customer360.complaintOverdue:${id}:${dueDate}:${ownerStaffId}` : null,
  oh: `customer360.complaintOverdue:${id}:${dueDate}:OH`,
});

async function assertOwnerCanManage(db: DbOrTx, ownerStaffId: string, branchId: string): Promise<void> {
  const [s] = await staffWithRoles(db, [ownerStaffId]);
  if (!s || !reaches(s, 'complaints.manage', branchId)) {
    throw new ValidationError('Pick an owner who can handle complaints for this customer\'s branch.', { ownerStaffId: 'Pick an owner from the list' });
  }
}

export async function openComplaint(db: DbOrTx, actor: Actor, input: OpenComplaintInput): Promise<{ id: string }> {
  const v = parseInput(openComplaintSchema, input);
  const ref = await getCustomerRef(db, actor, v.customerId, 'complaints.manage');
  if (v.ownerStaffId) await assertOwnerCanManage(db, v.ownerStaffId, ref.branchId);
  return db.transaction(async (tx) => {
    const [row] = await tx
      .insert(complaints)
      .values({ customerId: ref.id, category: v.category, description: v.description, ownerStaffId: v.ownerStaffId, dueDate: v.dueDate, createdBy: actor.staffId })
      .returning({ id: complaints.id });
    const id = row!.id;
    await recordCustomerEvent(tx, {
      customerId: ref.id, kind: 'COMPLAINT_RAISED', actorStaffId: actor.staffId, entityType: 'complaint', entityId: id,
      summary: { category: v.category, dueDate: v.dueDate },
    });
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'complaint.opened', entityType: 'complaint', entityId: id,
      after: { customerId: ref.id, category: v.category, ownerStaffId: v.ownerStaffId, dueDate: v.dueDate }, ip: actor.ip,
    });
    return { id };
  });
}

export async function updateComplaint(db: DbOrTx, actor: Actor, id: string, input: UpdateComplaintInput, expectedVersion: number): Promise<void> {
  const v = parseInput(updateComplaintSchema, input);
  if (!isUuid(id)) throw new NotFoundError('This complaint was not found.');
  const [cur] = await db.select().from(complaints).where(eq(complaints.id, id));
  if (!cur) throw new NotFoundError('This complaint was not found.');
  const ref = await getCustomerRef(db, actor, cur.customerId, 'complaints.manage');
  if (cur.status === 'CLOSED') throw new ConflictError('This complaint is closed and cannot be changed.');
  if (cur.version !== expectedVersion) throw new StaleEditError();
  const status = v.status ?? cur.status;
  if (status !== cur.status && !COMPLAINT_TRANSITIONS[cur.status].includes(status)) {
    throw new ValidationError(
      `A complaint that is ${STATUS_WORDS[cur.status]} cannot be moved to ${STATUS_WORDS[status]}. Pick another status.`,
      { status: 'Pick another status' },
    );
  }
  const ownerStaffId = v.ownerStaffId === undefined ? cur.ownerStaffId : v.ownerStaffId;
  if (ownerStaffId && ownerStaffId !== cur.ownerStaffId) await assertOwnerCanManage(db, ownerStaffId, ref.branchId);
  const dueDate = v.dueDate ?? cur.dueDate;
  const resolution = v.resolution === undefined ? cur.resolution : (v.resolution || null);
  const done = DONE_STATUSES.includes(status);
  if (done && !resolution) throw new ValidationError('Write how the complaint was resolved.', { resolution: 'Write the resolution' });
  const enteringDone = done && !DONE_STATUSES.includes(cur.status);
  const reopening = !done && DONE_STATUSES.includes(cur.status);

  await db.transaction(async (tx) => {
    const updated = await tx
      .update(complaints)
      .set({
        status, ownerStaffId, dueDate, resolution,
        ...(enteringDone ? { resolvedBy: actor.staffId, resolvedAt: new Date() } : {}),
        ...(!done ? { resolvedBy: null, resolvedAt: null } : {}),
        version: sql`${complaints.version} + 1`,
      })
      .where(and(eq(complaints.id, id), eq(complaints.version, expectedVersion)))
      .returning({ id: complaints.id });
    if (updated.length === 0) throw new StaleEditError();
    // Overdue reminders for the old deadline / owner no longer apply.
    const old = overdueKeys(id, cur.dueDate, cur.ownerStaffId);
    if (done || dueDate !== cur.dueDate) await completeActionItemsByDedupeKey(tx, old.oh, actor.staffId);
    if (old.owner && (done || dueDate !== cur.dueDate || ownerStaffId !== cur.ownerStaffId)) await completeActionItemsByDedupeKey(tx, old.owner, actor.staffId);
    await recordCustomerEvent(tx, {
      customerId: ref.id, kind: enteringDone ? 'COMPLAINT_RESOLVED' : 'COMPLAINT_UPDATED', actorStaffId: actor.staffId, entityType: 'complaint', entityId: id,
      summary: { from: cur.status, status, dueDate, ownerChanged: ownerStaffId !== cur.ownerStaffId },
    });
    // Reopened while already past its deadline: remind the owner and the OH again now (the daily job counts
    // earlier, done reminders for the same deadline and would stay silent).
    if (reopening && dueDate < todayIST()) {
      const [c] = await tx
        .select({ cid: customers.cid, branchId: customers.branchId, ownerActive: staff.active })
        .from(customers).leftJoin(staff, eq(staff.id, sql`${ownerStaffId}::uuid`)).where(eq(customers.id, ref.id));
      await raiseOverdueFor(tx, { id, dueDate, ownerStaffId, ownerActive: c?.ownerActive ?? null, cid: c!.cid, branchId: c!.branchId });
    }
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'complaint.updated', entityType: 'complaint', entityId: id,
      before: { status: cur.status, ownerStaffId: cur.ownerStaffId, dueDate: cur.dueDate },
      after: { status, ownerStaffId, dueDate, resolved: done }, ip: actor.ip,
    });
  });
}

const COMPLAINT_SORT = { dueDate: complaints.dueDate, createdAt: complaints.createdAt, status: complaints.status } as const;

const complaintSelect = (db: DbOrTx) =>
  db
    .select({
      id: complaints.id, customerId: complaints.customerId, cid: customers.cid, customerName: customers.fullName, category: complaints.category,
      description: complaints.description, ownerStaffId: complaints.ownerStaffId, ownerName: staff.name, dueDate: complaints.dueDate,
      status: complaints.status, resolution: complaints.resolution, createdAt: complaints.createdAt, version: complaints.version,
    })
    .from(complaints)
    .innerJoin(customers, eq(customers.id, complaints.customerId))
    .leftJoin(staff, eq(staff.id, complaints.ownerStaffId));

const withOverdue = <R extends { status: ComplaintStatus; dueDate: string }>(r: R, today: string) =>
  ({ ...r, overdue: OPEN_STATUSES.includes(r.status) && r.dueDate < today });

export async function listComplaints(db: DbOrTx, actor: Actor, query: ComplaintListQuery): Promise<Page<ComplaintRow>> {
  assertCan(actor, 'complaints.manage');
  const scope = branchScope(actor, 'complaints.manage');
  const today = todayIST();
  const page = Math.max(Math.trunc(query.page ?? 1), 1);
  const pageSize = Math.min(Math.max(Math.trunc(query.pageSize ?? 50), 1), 200);
  const conds: Parameters<typeof and> = [
    scope ? eq(customers.branchId, scope) : undefined,
    query.status?.length ? inArray(complaints.status, query.status) : undefined,
    query.ownerStaffId ? (isUuid(query.ownerStaffId) ? eq(complaints.ownerStaffId, query.ownerStaffId) : sql`false`) : undefined,
    query.customerId ? (isUuid(query.customerId) ? eq(complaints.customerId, query.customerId) : sql`false`) : undefined,
    query.overdueOnly ? and(inArray(complaints.status, OPEN_STATUSES), lt(complaints.dueDate, today)) : undefined,
  ];
  const where = and(...conds);
  const sortCol = COMPLAINT_SORT[query.sort?.id ?? 'dueDate'] ?? complaints.dueDate;
  const dir = query.sort?.desc ? desc : asc;
  const [[total], rows] = await Promise.all([
    db.select({ n: count() }).from(complaints).innerJoin(customers, eq(customers.id, complaints.customerId)).where(where),
    complaintSelect(db)
      .where(where)
      .orderBy(dir(sortCol), desc(complaints.createdAt), asc(complaints.id))
      .limit(pageSize)
      .offset((page - 1) * pageSize),
  ]);
  return { rows: rows.map((r) => withOverdue(r, today)), total: total?.n ?? 0, page, pageSize };
}

/** One complaint for the side panel (complaints.manage, branch-scoped via the customer; NotFound outside it). */
export async function getComplaint(db: DbOrTx, actor: Actor, id: string): Promise<ComplaintRow> {
  assertCan(actor, 'complaints.manage');
  if (!isUuid(id)) throw new NotFoundError('This complaint was not found.');
  const scope = branchScope(actor, 'complaints.manage');
  const [row] = await complaintSelect(db).where(and(eq(complaints.id, id), scope ? eq(customers.branchId, scope) : undefined));
  if (!row) throw new NotFoundError('This complaint was not found.');
  return withOverdue(row, todayIST());
}

interface OverdueCandidate {
  id: string; dueDate: string; ownerStaffId: string | null; ownerActive: boolean | null; cid: string; branchId: string;
}

/** Creates the owner (if active) and OH reminders for one overdue complaint; `skipKeys` = keys already raised once. */
async function raiseOverdueFor(db: DbOrTx, c: OverdueCandidate, skipKeys: ReadonlySet<string | null> = new Set()): Promise<number> {
  const k = overdueKeys(c.id, c.dueDate, c.ownerStaffId);
  const wanted = [
    ...(k.owner && c.ownerActive ? [{ key: k.owner, owner: true }] : []),
    { key: k.oh, owner: false },
  ];
  let raised = 0;
  for (const w of wanted) {
    if (skipKeys.has(w.key)) continue;
    const r = await createActionItem(db, {
      kind: 'customer360.complaintOverdue',
      ...(w.owner ? { assigneeStaffId: c.ownerStaffId } : { assigneeRole: 'OH' as const, branchId: c.branchId }),
      entityType: 'complaint', entityId: c.id, href: `/complaints?open=${c.id}`,
      params: { cid: c.cid, dueDate: c.dueDate }, dedupeKey: w.key,
    });
    if (r) raised++;
  }
  return raised;
}

/**
 * Worker: raises 'customer360.complaintOverdue' for the owner and for the OH (customer's branch) once per complaint
 * and deadline — not again after the item is marked done while the deadline is unchanged. Returns how many.
 */
export async function raiseOverdueComplaintItems(db: DbOrTx, today: string): Promise<number> {
  if (!isIsoDate(today)) throw new RangeError(`Not a date: ${today}`);
  const candidates = await db
    .select({ id: complaints.id })
    .from(complaints)
    .where(and(inArray(complaints.status, OPEN_STATUSES), lt(complaints.dueDate, today)));
  let raised = 0;
  for (const { id } of candidates) {
    raised += await db.transaction(async (tx) => {
      // Re-read under a row lock: a complaint resolved (or re-dated) since the scan above gets no reminder.
      const [c] = await tx
        .select({
          id: complaints.id, status: complaints.status, dueDate: complaints.dueDate, ownerStaffId: complaints.ownerStaffId,
          cid: customers.cid, branchId: customers.branchId,
        })
        .from(complaints)
        .innerJoin(customers, eq(customers.id, complaints.customerId))
        .where(eq(complaints.id, id))
        .for('update', { of: complaints });
      if (!c || !OPEN_STATUSES.includes(c.status) || !(c.dueDate < today)) return 0;
      const [owner] = c.ownerStaffId ? await tx.select({ active: staff.active }).from(staff).where(eq(staff.id, c.ownerStaffId)) : [];
      const keys = overdueKeys(c.id, c.dueDate, c.ownerStaffId);
      // Any item ever raised for the key (open or done) counts: one reminder per complaint, deadline and person.
      const existing = new Set(
        (await tx.select({ key: actionItems.dedupeKey }).from(actionItems)
          .where(inArray(actionItems.dedupeKey, [keys.oh, ...(keys.owner ? [keys.owner] : [])]))).map((r) => r.key),
      );
      return raiseOverdueFor(tx, { ...c, ownerActive: owner?.active ?? null }, existing);
    });
  }
  return raised;
}
