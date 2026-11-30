import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { actionItems, and, auditLog, customerEvents, customers, desc, eq, noteMentions, sql } from '@mmgc/db';
import { ForbiddenError, NotFoundError, StaleEditError, ValidationError, completeActionItem, listMyActionItems } from '@mmgc/platform';
import { makeStaff, type TestStaff } from '@mmgc/platform/testing';
import { recordCustomerEvent } from './events';
import {
  addCustomerNote, createReferralPartner, listComplaintOwners, linkCustomerReferral, listComplaints, listCustomerEvents, listCustomerNotes, listNominees,
  listReferralPartners, listStaffForCustomer, openComplaint, getComplaint, markCustomerMentionsSeen, raiseOverdueComplaintItems, saveNominees, setNotePinned, updateComplaint,
  updateReferralPartner,
} from './relationships';
import { insertCustomer, makeStaffIn, seedBranchRow } from './test-fixtures';

let t: TestDb;
let ops: TestStaff;
let ops2: TestStaff;
let opsB2: TestStaff;
let appraiser: TestStaff;
let md: TestStaff;
let oh: TestStaff;
let marketing: TestStaff;
let custId: string;
let custCid: string;
let b2CustId: string;
let b2Id: string;

beforeAll(async () => {
  t = await createTestDb();
  ops = await makeStaff(t.db, { roles: ['OPERATIONS'], name: 'Arun' });
  ops2 = await makeStaff(t.db, { roles: ['OPERATIONS'], name: 'Bhavani' });
  appraiser = await makeStaff(t.db, { roles: ['APPRAISER'], name: 'Chitra' });
  md = await makeStaff(t.db, { roles: ['MD'], name: 'Meena' });
  oh = await makeStaff(t.db, { roles: ['OH'], name: 'Olga' });
  marketing = await makeStaff(t.db, { roles: ['MARKETING'], name: 'Mani' });
  const b2 = await seedBranchRow(t.db, 'B2');
  b2Id = b2.id;
  opsB2 = await makeStaffIn(t.db, ['OPERATIONS'], b2.id, 'Bala');
  const c = await insertCustomer(t.db, { branchId: ops.actor.branchId, name: 'Kumar' });
  custId = c.id;
  custCid = c.cid;
  b2CustId = (await insertCustomer(t.db, { branchId: b2.id, name: 'Selvi' })).id;
});
afterAll(async () => { await t.drop(); });

const lastAudit = async (action: string) =>
  (await t.db.select({ before: auditLog.before, after: auditLog.after, reason: auditLog.reason }).from(auditLog)
    .where(eq(auditLog.action, action)).orderBy(desc(auditLog.seq)).limit(1))[0];

describe('timeline', () => {
  it('lists newest first with actor names, pages by `before` without losing events that share a time', async () => {
    const c = await insertCustomer(t.db, { branchId: ops.actor.branchId });
    const at = (iso: string) => new Date(iso);
    // Three events share one time (as in one transaction); two are later.
    await t.db.insert(customerEvents).values([
      { customerId: c.id, kind: 'EDITED', actorStaffId: ops.id, at: at('2026-11-01T10:00:00.123Z'), summary: { i: 1 } },
      { customerId: c.id, kind: 'EDITED', actorStaffId: ops.id, at: at('2026-11-01T10:00:00.123Z'), summary: { i: 2 } },
      { customerId: c.id, kind: 'EDITED', actorStaffId: ops.id, at: at('2026-11-01T10:00:00.123Z'), summary: { i: 3 } },
      { customerId: c.id, kind: 'NOTE_ADDED', actorStaffId: null, at: at('2026-11-02T10:00:00Z'), summary: { i: 4 } },
    ]);
    await recordCustomerEvent(t.db, { customerId: c.id, kind: 'KYC_REVEALED', actorStaffId: md.id, summary: { i: 5 } });
    const all = await listCustomerEvents(t.db, ops.actor, c.id);
    expect(all).toHaveLength(5);
    expect(all.slice(0, 2).map((e) => e.summary.i)).toEqual([5, 4]);
    expect(all[0]).toMatchObject({ kind: 'KYC_REVEALED', actorName: 'Meena' });
    expect(all[1]!.actorName).toBeNull();
    expect(new Set(all.slice(2).map((e) => e.summary.i))).toEqual(new Set([1, 2, 3]));

    const p1 = await listCustomerEvents(t.db, ops.actor, c.id, { limit: 2 });
    expect(p1.map((e) => e.summary.i)).toEqual([5, 4]);
    // The next page starts in a 3-event tie: it is extended to the whole tie instead of cutting it.
    const p2 = await listCustomerEvents(t.db, ops.actor, c.id, { limit: 2, before: p1.at(-1)!.at });
    expect(new Set(p2.map((e) => e.summary.i))).toEqual(new Set([1, 2, 3]));
    expect(await listCustomerEvents(t.db, ops.actor, c.id, { limit: 2, before: p2.at(-1)!.at })).toEqual([]);
  });
  it('is branch-scoped', async () => {
    await expect(listCustomerEvents(t.db, ops.actor, b2CustId)).rejects.toThrow(NotFoundError);
  });
});

describe('notes and @mentions', () => {
  it('adds a note, records mentions, raises a My-actions item per mentioned colleague (not the author), logs the timeline', async () => {
    const { noteId } = await addCustomerNote(t.db, ops.actor, { customerId: custId, body: '  Asked for PAN copy  ', mentionStaffIds: [ops2.id, ops.id, ops2.id] });
    const mentions = await t.db.select().from(noteMentions).where(eq(noteMentions.noteId, noteId));
    expect(mentions.map((m) => m.staffId).sort()).toEqual([ops.id, ops2.id].sort());
    const items = await listMyActionItems(t.db, ops2.actor);
    expect(items).toEqual([expect.objectContaining({ kind: 'customer360.mention', href: `/customers/${custCid}?tab=notes`, params: { by: 'Arun', cid: custCid } })]);
    expect((await listMyActionItems(t.db, ops.actor)).filter((i) => i.kind === 'customer360.mention')).toEqual([]);
    const [ev] = await t.db.select().from(customerEvents).where(and(eq(customerEvents.customerId, custId), eq(customerEvents.kind, 'NOTE_ADDED')));
    expect(ev!.entityId).toBe(noteId);
    expect(JSON.stringify(ev!.summary)).not.toContain('PAN copy');
  });
  it('refuses mentions of staff who cannot see the customer, inactive staff and bad bodies', async () => {
    await expect(addCustomerNote(t.db, ops.actor, { customerId: custId, body: 'x', mentionStaffIds: [opsB2.id] })).rejects.toThrow(ValidationError);
    const gone = await makeStaff(t.db, { roles: ['OPERATIONS'], active: false });
    await expect(addCustomerNote(t.db, ops.actor, { customerId: custId, body: 'x', mentionStaffIds: [gone.id] })).rejects.toThrow(ValidationError);
    await expect(addCustomerNote(t.db, ops.actor, { customerId: custId, body: '   ' })).rejects.toThrow(ValidationError);
    await expect(addCustomerNote(t.db, ops.actor, { customerId: custId, body: 'a'.repeat(4001) })).rejects.toThrow(ValidationError);
    await expect(addCustomerNote(t.db, ops.actor, { customerId: b2CustId, body: 'hi' })).rejects.toThrow(NotFoundError);
  });
  it('lists pinned first then newest, with mention names; pin and unpin', async () => {
    const a = await addCustomerNote(t.db, appraiser.actor, { customerId: custId, body: 'older pinned', pinned: true });
    await addCustomerNote(t.db, ops.actor, { customerId: custId, body: 'newest' });
    let notes = await listCustomerNotes(t.db, ops.actor, custId);
    expect(notes[0]).toMatchObject({ body: 'older pinned', pinned: true, authorName: 'Chitra' });
    expect(notes[1]!.body).toBe('newest');
    expect(notes.find((n) => n.body === 'Asked for PAN copy')!.mentions.map((m) => m.name).sort()).toEqual(['Arun', 'Bhavani']);
    await setNotePinned(t.db, ops.actor, a.noteId, false);
    notes = await listCustomerNotes(t.db, ops.actor, custId);
    expect(notes[0]!.body).toBe('newest');
    await expect(setNotePinned(t.db, opsB2.actor, a.noteId, true)).rejects.toThrow(NotFoundError);
  });
  it('closes the mention items when the mentioned colleague opens the customer\'s notes', async () => {
    expect((await listMyActionItems(t.db, ops2.actor)).filter((i) => i.kind === 'customer360.mention')).toHaveLength(1);
    expect(await markCustomerMentionsSeen(t.db, ops.actor, custId)).toBe(0);
    expect(await markCustomerMentionsSeen(t.db, ops2.actor, custId)).toBe(1);
    expect((await listMyActionItems(t.db, ops2.actor)).filter((i) => i.kind === 'customer360.mention')).toEqual([]);
    await expect(markCustomerMentionsSeen(t.db, opsB2.actor, custId)).rejects.toThrow(NotFoundError);
  });
  it('lists staff who can see the customer (for the mention and owner pickers)', async () => {
    const names = (await listStaffForCustomer(t.db, ops.actor, custId, 'customers.view')).map((s) => s.name);
    expect(names).toEqual(expect.arrayContaining(['Arun', 'Bhavani', 'Chitra', 'Meena', 'Olga']));
    expect(names).not.toContain('Bala');
    expect(names).not.toContain('Mani');
    const owners = (await listStaffForCustomer(t.db, ops.actor, custId, 'complaints.manage')).map((s) => s.name);
    expect(owners).not.toContain('Chitra');
    const forNew = (await listComplaintOwners(t.db, ops.actor)).map((s) => s.name);
    expect(forNew).toEqual(expect.arrayContaining(['Arun', 'Bhavani', 'Meena', 'Olga']));
    expect(forNew).not.toContain('Bala');
    expect((await listComplaintOwners(t.db, md.actor)).map((s) => s.name)).toContain('Bala');
  });
});

describe('nominees', () => {
  it('replaces the list, keeps the total share at or under 100%, audits without the phone, logs the timeline', async () => {
    await saveNominees(t.db, ops.actor, custId, [
      { name: 'Lakshmi', relation: 'Wife', phone: '98765 43210', dob: '1980-02-03', address: 'Coimbatore', shareBps: 6000 },
      { name: 'Ravi', relation: 'Son', shareBps: 4000 },
    ]);
    let rows = await listNominees(t.db, ops.actor, custId);
    expect(rows.map((r) => [r.name, r.shareBps, r.phone])).toEqual([['Lakshmi', 6000, '9876543210'], ['Ravi', 4000, null]]);
    const audit = await lastAudit('customer.nomineesSaved');
    expect(JSON.stringify(audit)).not.toContain('9876543210');
    await saveNominees(t.db, ops.actor, custId, [{ name: 'Ravi', relation: 'Son', shareBps: 10000 }]);
    rows = await listNominees(t.db, ops.actor, custId);
    expect(rows.map((r) => r.name)).toEqual(['Ravi']);
    const evs = await t.db.select().from(customerEvents).where(and(eq(customerEvents.customerId, custId), eq(customerEvents.kind, 'NOMINEE_CHANGED')));
    expect(evs).toHaveLength(2);
  });
  it('refuses a total over 100%, bad phones and shares, and needs customers.edit', async () => {
    await expect(saveNominees(t.db, ops.actor, custId, [{ name: 'A', relation: 'B', shareBps: 6000 }, { name: 'C', relation: 'D', shareBps: 5000 }])).rejects.toThrow(/100%/);
    await expect(saveNominees(t.db, ops.actor, custId, [{ name: 'A', relation: 'B', shareBps: 0 }])).rejects.toThrow(ValidationError);
    await expect(saveNominees(t.db, ops.actor, custId, [{ name: 'A', relation: 'B', phone: '12345', shareBps: 100 }])).rejects.toThrow(ValidationError);
    await expect(saveNominees(t.db, appraiser.actor, custId, [])).rejects.toThrow(ForbiddenError);
    await expect(saveNominees(t.db, ops.actor, b2CustId, [])).rejects.toThrow(NotFoundError);
    expect((await listNominees(t.db, ops.actor, custId)).map((r) => r.name)).toEqual(['Ravi']);
  });
});

describe('nominees under concurrent saves', () => {
  it('two saves at once never leave more than 100% (the customer row is locked; the total is re-checked)', async () => {
    const c = await insertCustomer(t.db, { branchId: ops.actor.branchId });
    const results = await Promise.allSettled([
      saveNominees(t.db, ops.actor, c.id, [{ name: 'A', relation: 'Wife', shareBps: 6000 }]),
      saveNominees(t.db, ops2.actor, c.id, [{ name: 'B', relation: 'Son', shareBps: 6000 }]),
      saveNominees(t.db, ops.actor, c.id, [{ name: 'C', relation: 'Daughter', shareBps: 7000 }]),
    ]);
    expect(results.every((r) => r.status === 'fulfilled')).toBe(true);
    const rows = await listNominees(t.db, ops.actor, c.id);
    expect(rows).toHaveLength(1);
    expect(rows.reduce((sum, r) => sum + r.shareBps, 0)).toBeLessThanOrEqual(10000);
  });
});

describe('referral partners', () => {
  let partnerId: string;
  it('creates, updates and lists partners with customer counts (referrals.manage)', async () => {
    partnerId = (await createReferralPartner(t.db, marketing.actor, { name: ' Sri Jewellers ', phone: '9876500000', type: 'JEWELLER', notes: 'Town hall' })).id;
    const created = await lastAudit('referralPartner.created');
    expect(JSON.stringify(created)).not.toContain('9876500000');
    expect(JSON.stringify(created)).not.toContain('Town hall');
    expect(created!.after).toMatchObject({ hasNotes: true, hasPhone: true });
    await expect(createReferralPartner(t.db, ops.actor, { name: 'X', type: 'AGENT' })).rejects.toThrow(ForbiddenError);
    await expect(createReferralPartner(t.db, md.actor, { name: '', type: 'AGENT' })).rejects.toThrow(ValidationError);
    await expect(createReferralPartner(t.db, md.actor, { name: 'X', type: 'AGENT', phone: '123' })).rejects.toThrow(ValidationError);
    const old = (await createReferralPartner(t.db, md.actor, { name: 'Old agent', type: 'AGENT' })).id;
    await updateReferralPartner(t.db, md.actor, old, { name: 'Old agent', type: 'AGENT', active: false });
    expect((await listReferralPartners(t.db, md.actor)).map((p) => p.name)).toEqual(['Sri Jewellers']);
    expect((await listReferralPartners(t.db, md.actor, { includeInactive: true })).map((p) => p.name)).toEqual(['Old agent', 'Sri Jewellers']);

  });
  it('links and unlinks a customer (customers.edit), counted on the partner, logged on the timeline', async () => {
    await linkCustomerReferral(t.db, ops.actor, custId, partnerId);
    expect((await t.db.select({ p: customers.referralPartnerId }).from(customers).where(eq(customers.id, custId)))[0]!.p).toBe(partnerId);
    // Staff who may edit customers can read the list to pick a partner.
    expect((await listReferralPartners(t.db, ops.actor)).find((p) => p.id === partnerId)!.customerCount).toBe(1);
    await expect(linkCustomerReferral(t.db, appraiser.actor, custId, partnerId)).rejects.toThrow(ForbiddenError);
    await expect(listReferralPartners(t.db, appraiser.actor)).rejects.toThrow(ForbiddenError);
    const inactive = (await listReferralPartners(t.db, md.actor, { includeInactive: true })).find((p) => !p.active)!;
    await expect(linkCustomerReferral(t.db, ops.actor, custId, inactive.id)).rejects.toThrow(ValidationError);
    // A customer already linked to a partner that later went inactive can be saved again without change.
    const other = await insertCustomer(t.db, { branchId: ops.actor.branchId });
    const later = (await createReferralPartner(t.db, md.actor, { name: 'Later inactive', type: 'AGENT' })).id;
    await linkCustomerReferral(t.db, ops.actor, other.id, later);
    await updateReferralPartner(t.db, md.actor, later, { name: 'Later inactive', type: 'AGENT', active: false });
    await linkCustomerReferral(t.db, ops.actor, other.id, later);
    await linkCustomerReferral(t.db, ops.actor, custId, null);
    expect((await listReferralPartners(t.db, md.actor)).find((p) => p.id === partnerId)!.customerCount).toBe(0);
    const evs = await t.db.select().from(customerEvents).where(and(eq(customerEvents.customerId, custId), eq(customerEvents.kind, 'REFERRAL_LINKED')));
    expect(evs).toHaveLength(2);
  });
});

describe('complaints', () => {
  let cId: string;
  it('opens a complaint with an owner who can manage complaints for the branch', async () => {
    cId = (await openComplaint(t.db, ops.actor, { customerId: custId, category: 'SERVICE', description: 'Waited 2 hours', ownerStaffId: ops2.id, dueDate: '2026-11-20' })).id;
    await expect(openComplaint(t.db, ops.actor, { customerId: custId, category: 'SERVICE', description: 'x', ownerStaffId: appraiser.id, dueDate: '2026-11-20' })).rejects.toThrow(ValidationError);
    await expect(openComplaint(t.db, ops.actor, { customerId: custId, category: 'SERVICE', description: 'x', ownerStaffId: opsB2.id, dueDate: '2026-11-20' })).rejects.toThrow(ValidationError);
    await expect(openComplaint(t.db, ops.actor, { customerId: custId, category: 'NOPE' as never, description: 'x', dueDate: '2026-11-20' })).rejects.toThrow(ValidationError);
    await expect(openComplaint(t.db, ops.actor, { customerId: custId, category: 'SERVICE', description: 'x', dueDate: '20-11-2026' })).rejects.toThrow(ValidationError);
    await expect(openComplaint(t.db, appraiser.actor, { customerId: custId, category: 'SERVICE', description: 'x', dueDate: '2026-11-20' })).rejects.toThrow(ForbiddenError);
    await expect(openComplaint(t.db, ops.actor, { customerId: b2CustId, category: 'SERVICE', description: 'x', dueDate: '2026-11-20' })).rejects.toThrow(NotFoundError);
    const [ev] = await t.db.select().from(customerEvents).where(and(eq(customerEvents.customerId, custId), eq(customerEvents.kind, 'COMPLAINT_RAISED')));
    expect(ev!.entityId).toBe(cId);
  });
  it('lists branch-scoped with filters, overdue flag, paging and sorting', async () => {
    await openComplaint(t.db, opsB2.actor, { customerId: b2CustId, category: 'GOLD', description: 'B2 issue', dueDate: '2026-12-30' });
    await openComplaint(t.db, ops.actor, { customerId: custId, category: 'INTEREST', description: 'Later', dueDate: '2099-01-01' });
    const mine = await listComplaints(t.db, ops.actor, {});
    expect(mine.total).toBe(2);
    expect(mine.rows.map((r) => r.description)).not.toContain('B2 issue');
    const all = await listComplaints(t.db, md.actor, { sort: { id: 'dueDate', desc: false } });
    expect(all.rows.map((r) => r.dueDate)).toEqual(['2026-11-20', '2026-12-30', '2099-01-01']);
    const first = all.rows[0]!;
    expect(first).toMatchObject({ cid: custCid, customerName: 'Kumar', ownerName: 'Bhavani', status: 'OPEN', overdue: true, version: 1 });
    expect(all.rows[2]!.overdue).toBe(false);
    expect((await listComplaints(t.db, md.actor, { overdueOnly: true })).rows.map((r) => r.id)).toContain(cId);
    expect((await listComplaints(t.db, md.actor, { overdueOnly: true })).rows.every((r) => r.overdue)).toBe(true);
    expect((await listComplaints(t.db, md.actor, { ownerStaffId: ops2.id })).total).toBe(1);
    expect((await listComplaints(t.db, md.actor, { customerId: b2CustId })).total).toBe(1);
    const page2 = await listComplaints(t.db, md.actor, { page: 2, pageSize: 2, sort: { id: 'dueDate', desc: false } });
    expect(page2).toMatchObject({ total: 3, page: 2, pageSize: 2 });
    expect(page2.rows.map((r) => r.dueDate)).toEqual(['2099-01-01']);
    expect((await listComplaints(t.db, md.actor, { status: ['CLOSED'] })).total).toBe(0);
  });
  it('raises an overdue item to the owner and the OH once per complaint and deadline', async () => {
    const today = '2026-11-28';
    // Earlier tests may leave other overdue complaints; count only this one's items.
    await raiseOverdueComplaintItems(t.db, today);
    const forOwner = (await listMyActionItems(t.db, ops2.actor)).filter((i) => i.kind === 'customer360.complaintOverdue' && i.entityId === cId);
    expect(forOwner).toHaveLength(1);
    expect(forOwner[0]!.href).toBe(`/complaints?open=${cId}`);
    const forOh = (await listMyActionItems(t.db, oh.actor)).filter((i) => i.kind === 'customer360.complaintOverdue' && i.entityId === cId);
    expect(forOh).toHaveLength(1);
    expect(await raiseOverdueComplaintItems(t.db, today)).toBe(0);
    // Marked done by the owner but still overdue: not raised again for the same deadline.
    await completeActionItem(t.db, ops2.actor, forOwner[0]!.id);
    expect(await raiseOverdueComplaintItems(t.db, today)).toBe(0);
  });
  it('moves through the status flow with optimistic versions; resolving needs a resolution and closes the overdue items', async () => {
    await updateComplaint(t.db, ops.actor, cId, { status: 'IN_PROGRESS', dueDate: '2026-11-25' }, 1);
    await expect(updateComplaint(t.db, ops.actor, cId, { status: 'RESOLVED', resolution: 'x' }, 1)).rejects.toThrow(StaleEditError);
    // New deadline, overdue again -> one new item for the owner and the OH.
    expect(await raiseOverdueComplaintItems(t.db, '2026-11-28')).toBe(2);
    await expect(updateComplaint(t.db, ops.actor, cId, { status: 'RESOLVED' }, 2)).rejects.toThrow(ValidationError);
    await updateComplaint(t.db, ops.actor, cId, { status: 'RESOLVED', resolution: 'Apologised, token system explained' }, 2);
    const open = await t.db.select().from(actionItems).where(and(eq(actionItems.entityId, cId), sql`${actionItems.doneAt} IS NULL`));
    expect(open).toEqual([]);
    const [row] = (await listComplaints(t.db, md.actor, { customerId: custId, status: ['RESOLVED'] })).rows;
    expect(row).toMatchObject({ id: cId, status: 'RESOLVED', resolution: 'Apologised, token system explained', overdue: false, version: 3 });
    await updateComplaint(t.db, ops.actor, cId, { status: 'CLOSED' }, 3);
    await expect(updateComplaint(t.db, ops.actor, cId, { status: 'IN_PROGRESS' }, 4)).rejects.toThrow(/closed/i);
    await expect(updateComplaint(t.db, opsB2.actor, cId, { status: 'OPEN' }, 4)).rejects.toThrow(NotFoundError);
    const evs = await t.db.select({ kind: customerEvents.kind, summary: customerEvents.summary }).from(customerEvents)
      .where(and(eq(customerEvents.customerId, custId), eq(customerEvents.entityId, cId)));
    expect(evs.map((e) => [e.kind, (e.summary as { status?: string }).status ?? null])).toEqual(expect.arrayContaining([
      ['COMPLAINT_RAISED', null], ['COMPLAINT_UPDATED', 'IN_PROGRESS'], ['COMPLAINT_RESOLVED', 'RESOLVED'], ['COMPLAINT_UPDATED', 'CLOSED'],
    ]));
    expect(evs).toHaveLength(4);
    expect((await lastAudit('complaint.updated'))!.after).toMatchObject({ status: 'CLOSED' });
  });
  it('reads one complaint by id within scope; explains a refused status move in plain words', async () => {
    const id = (await openComplaint(t.db, ops.actor, { customerId: custId, category: 'GOLD', description: 'Scratch', dueDate: '2099-01-01' })).id;
    expect(await getComplaint(t.db, ops.actor, id)).toMatchObject({ id, cid: custCid, status: 'OPEN', version: 1 });
    await expect(getComplaint(t.db, opsB2.actor, id)).rejects.toThrow(NotFoundError);
    await expect(getComplaint(t.db, ops.actor, 'nope')).rejects.toThrow(NotFoundError);
    const err = await updateComplaint(t.db, ops.actor, id, { status: 'CLOSED', resolution: 'x' }, 1).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ValidationError);
    expect((err as Error).message).toBe('A complaint that is open cannot be moved to closed. Pick another status.');
  });
  it('reopening an overdue complaint alerts the owner and the OH again at once', async () => {
    const id = (await openComplaint(t.db, ops.actor, { customerId: custId, category: 'SERVICE', description: 'Reopen me', ownerStaffId: ops2.id, dueDate: '2026-01-05' })).id;
    await raiseOverdueComplaintItems(t.db, '2026-11-28');
    await updateComplaint(t.db, ops.actor, id, { status: 'RESOLVED', resolution: 'Done' }, 1);
    const openItems = async () => t.db.select().from(actionItems).where(and(eq(actionItems.entityId, id), sql`${actionItems.doneAt} IS NULL`));
    expect(await openItems()).toEqual([]);
    await updateComplaint(t.db, ops.actor, id, { status: 'IN_PROGRESS' }, 2);
    expect((await openItems()).map((i) => i.assigneeRole ?? 'owner').sort()).toEqual(['OH', 'owner']);
    // The job does not add a second pair.
    await raiseOverdueComplaintItems(t.db, '2026-11-28');
    expect(await openItems()).toHaveLength(2);
  });
  it('the overdue job without an owner raises only the OH item', async () => {
    const lone = (await openComplaint(t.db, md.actor, { customerId: b2CustId, category: 'OTHER', description: 'No owner', dueDate: '2026-01-01' })).id;
    await raiseOverdueComplaintItems(t.db, '2026-11-28');
    const items = await t.db.select().from(actionItems).where(eq(actionItems.entityId, lone));
    expect(items.map((i) => [i.assigneeRole, i.assigneeStaffId, i.branchId])).toEqual([['OH', null, b2Id]]);
  });
});
