// Owner: T4 (Customer 360 & relationships).
import type { Db, DbOrTx } from '@mmgc/db';
import type { Actor } from '@mmgc/platform';
import { notImplemented } from './not-implemented';
import type {
  AddNoteInput, ComplaintListQuery, ComplaintRow, CustomerEventRow, NomineeInput, NomineeRow, NoteRow, OpenComplaintInput, Page,
  ReferralPartnerInput, ReferralPartnerRow, UpdateComplaintInput,
} from './types';

/** Timeline, newest first; `before` pages by `at`. customers.view (branch-scoped). */
export async function listCustomerEvents(
  _db: DbOrTx, _actor: Actor, _customerId: string, _opts?: { before?: Date; limit?: number },
): Promise<CustomerEventRow[]> {
  return notImplemented('T4', 'listCustomerEvents');
}

/** Adds a note (customers.view), raises 'customer360.mention' action items, NOTE_ADDED event. */
export async function addCustomerNote(_db: Db, _actor: Actor, _input: AddNoteInput): Promise<{ noteId: string }> {
  return notImplemented('T4', 'addCustomerNote');
}
export async function setNotePinned(_db: Db, _actor: Actor, _noteId: string, _pinned: boolean): Promise<void> {
  return notImplemented('T4', 'setNotePinned');
}
/** Pinned first, then newest. */
export async function listCustomerNotes(_db: DbOrTx, _actor: Actor, _customerId: string): Promise<NoteRow[]> {
  return notImplemented('T4', 'listCustomerNotes');
}

export async function listNominees(_db: DbOrTx, _actor: Actor, _customerId: string): Promise<NomineeRow[]> {
  return notImplemented('T4', 'listNominees');
}
/** Replaces the customer's nominee list (customers.edit), NOMINEE_CHANGED event, audited. */
export async function saveNominees(_db: Db, _actor: Actor, _customerId: string, _nominees: NomineeInput[]): Promise<void> {
  return notImplemented('T4', 'saveNominees');
}

export async function listReferralPartners(_db: DbOrTx, _actor: Actor, _opts?: { includeInactive?: boolean }): Promise<ReferralPartnerRow[]> {
  return notImplemented('T4', 'listReferralPartners');
}
export async function createReferralPartner(_db: Db, _actor: Actor, _input: ReferralPartnerInput): Promise<{ id: string }> {
  return notImplemented('T4', 'createReferralPartner');
}
export async function updateReferralPartner(_db: Db, _actor: Actor, _id: string, _input: ReferralPartnerInput): Promise<void> {
  return notImplemented('T4', 'updateReferralPartner');
}
/** customers.edit; REFERRAL_LINKED event. null unlinks. */
export async function linkCustomerReferral(_db: Db, _actor: Actor, _customerId: string, _partnerId: string | null): Promise<void> {
  return notImplemented('T4', 'linkCustomerReferral');
}

export async function openComplaint(_db: Db, _actor: Actor, _input: OpenComplaintInput): Promise<{ id: string }> {
  return notImplemented('T4', 'openComplaint');
}
export async function updateComplaint(_db: Db, _actor: Actor, _id: string, _input: UpdateComplaintInput, _expectedVersion: number): Promise<void> {
  return notImplemented('T4', 'updateComplaint');
}
export async function listComplaints(_db: DbOrTx, _actor: Actor, _query: ComplaintListQuery): Promise<Page<ComplaintRow>> {
  return notImplemented('T4', 'listComplaints');
}
/** Worker: raises 'customer360.complaintOverdue' for the owner (or OH) once per complaint (dedupe key). Returns how many. */
export async function raiseOverdueComplaintItems(_db: DbOrTx, _today: string): Promise<number> {
  return notImplemented('T4', 'raiseOverdueComplaintItems');
}
