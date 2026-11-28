// Owner: T3 (Documents & checklist). Templates: setting 'documents.checklists'.
import type { Db, DbOrTx } from '@mmgc/db';
import type { ChecklistStatus, DocumentType } from '@mmgc/domain';
import type { Actor } from '@mmgc/platform';
import { notImplemented } from './not-implemented';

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

export async function getCustomerChecklist(_db: DbOrTx, _actor: Actor, _customerId: string, _requestType: string): Promise<ChecklistView> {
  return notImplemented('T3', 'getCustomerChecklist');
}

/** documents.upload; CHECKLIST_MARKED event. */
export async function markChecklistItem(
  _db: Db, _actor: Actor, _input: { customerId: string; requestType: string; itemCode: string; status: ChecklistStatus; note?: string | null },
): Promise<void> {
  return notImplemented('T3', 'markChecklistItem');
}

/** wa.me link with a prefilled request for the missing items, in the customer's language. Pure. */
export function missingItemsWhatsAppLink(_phone: string, _missingLabels: string[], _language: 'ta' | 'en'): string {
  return notImplemented('T3', 'missingItemsWhatsAppLink');
}
