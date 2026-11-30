'use server';
// Owner: T3. Server actions of the documents view (verify, AI read, confirm fields, checklist marks).
import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import { getAiProvider, type ExtractedField } from '@mmgc/ai';
import { CHECKLIST_STATUSES, type ChecklistStatus } from '@mmgc/domain';
import { confirmDocumentFields, markChecklistItem, readDocumentWithAi, recordDocumentsRequested, revealDocument, verifyDocument } from '@mmgc/kyc';
import { ValidationError, updateSetting } from '@mmgc/platform';
import { DuplicateCustomerError } from '@mmgc/customers';
import { toDuplicateNotice, type DuplicateNotice } from '@/app/(app)/customers/new/register-input';
import { overrideFromForm } from '@/app/(app)/customers/edit/form-data';
import type { ActionState } from '@/lib/action-state';
import { gatedAction, int, json, str } from '@/server/action';
import { getFilesS3 } from '@/server/documents';

/** The documents view is mounted under /customers/[cid] (full page and the 360 tab); refresh all of them. */
const refresh = () => revalidatePath('/customers/[cid]', 'layout');

export async function verifyDocumentAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'documents.verify', idempotency: { form: fd, action: 'documents.verify' } }, async (user, db) => {
    const t = await getTranslations('documents.verify');
    const decision = str(fd, 'decision') === 'REJECTED' ? 'REJECTED' : 'VERIFIED';
    await verifyDocument(db, user.actor, str(fd, 'documentId'), { decision, reason: str(fd, 'reason') });
    refresh();
    return { message: t(decision === 'VERIFIED' ? 'verified' : 'rejected') };
  });
}

export interface AiReadResult {
  documentId: string;
  fields: Record<string, ExtractedField>;
  /** Changes on every read so the form shows the new values. */
  readAt: number;
}

/**
 * I-3: no idempotency storage (`idempotency: false`) — the result holds AI-read personal data, which must never sit in
 * idempotency_keys. A double-click reads twice; nothing is saved except the document's confidence map.
 * C1: the service also requires customers.create/edit for the customer's branch, limits reads per hour and audits each.
 */
export async function readWithAiAction(_p: ActionState<AiReadResult>, fd: FormData): Promise<ActionState<AiReadResult>> {
  return gatedAction<AiReadResult>({ permission: 'documents.upload', idempotency: false }, async (user, db) => {
    const t = await getTranslations('documents.read');
    const ai = getAiProvider(db);
    if (!ai) throw new ValidationError(t('aiOffAction'));
    const documentId = str(fd, 'documentId');
    const { fields } = await readDocumentWithAi(db, await getFilesS3(), ai, user.actor, documentId, { qrUnreadable: fd.get('qrUnreadable') === 'on' });
    return { message: t('aiDone'), data: { documentId, fields, readAt: Date.now() } };
  });
}

export interface RevealDocumentResult {
  documentId: string;
  /** When the reveal ends (ms since epoch); the page hides the image then. */
  until: number;
}

/**
 * C1: Compliance opens a restricted image (identity, bank or OTHER document), with a typed reason (audited, counted in the daily reveal
 * limit). Like the number reveal, no idempotency storage (`idempotency: false`; gatedAction refuses it for kyc.reveal):
 * a double tap is two audited reveals. The result only says until when the file links work; it holds no personal data.
 */
export async function revealDocumentAction(_p: ActionState<RevealDocumentResult>, fd: FormData): Promise<ActionState<RevealDocumentResult>> {
  return gatedAction<RevealDocumentResult>({ permission: 'kyc.reveal', idempotency: false }, async (user, db) => {
    const documentId = str(fd, 'documentId');
    // D1: purpose VERIFY (the verify flow, a pending document) needs no typed reason and is not counted; the server checks.
    const { until } = str(fd, 'purpose') === 'VERIFY'
      ? await revealDocument(db, user.actor, documentId, { purpose: 'VERIFY' })
      : await revealDocument(db, user.actor, documentId, { reason: str(fd, 'reason') });
    return { data: { documentId, until: until.getTime() } };
  });
}

/** A confirmation that met a PAN / account number on file for other customers returns them (I2), never full names. */
export interface ConfirmFieldsResult {
  duplicates?: DuplicateNotice[];
}

export async function confirmFieldsAction(_p: ActionState<ConfirmFieldsResult>, fd: FormData): Promise<ActionState<ConfirmFieldsResult>> {
  return gatedAction<ConfirmFieldsResult>({ permission: 'documents.upload', idempotency: { form: fd, action: 'documents.confirmFields' } }, async (user, db) => {
    const t = await getTranslations('documents.read');
    const fields = json(fd, 'fields');
    if (typeof fields !== 'object' || fields === null || Array.isArray(fields)) throw new ValidationError(t('noFields'));
    try {
      await confirmDocumentFields(db, user.actor, str(fd, 'documentId'), fields as Record<string, string | null>, {
        duplicateOverride: overrideFromForm(fd) ?? null,
      });
    } catch (e) {
      // Stored by idempotency: ids, CIDs, initials and reasons only (as the registration and edit forms).
      if (e instanceof DuplicateCustomerError) return { data: { duplicates: toDuplicateNotice(e.candidates) } };
      throw e;
    }
    refresh();
    return { message: t('confirmed') };
  });
}

export async function markChecklistAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'documents.upload', idempotency: { form: fd, action: 'documents.markChecklist' } }, async (user, db) => {
    const t = await getTranslations('documents.checklist');
    const status = str(fd, 'status');
    await markChecklistItem(db, user.actor, {
      customerId: str(fd, 'customerId'),
      requestType: str(fd, 'requestType'),
      itemCode: str(fd, 'itemCode'),
      status: ((CHECKLIST_STATUSES as readonly string[]).includes(status) ? status : 'INVALID') as ChecklistStatus,
    });
    refresh();
    return { message: t('saved') };
  });
}

/** Saves the 'documents.checklists' setting (versioned + audited by updateSetting). settings.manage. */
export async function saveChecklistsAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'settings.manage', idempotency: { form: fd, action: 'settings.update' } }, async (user, db) => {
    const t = await getTranslations('settings');
    await updateSetting(db, user.actor, 'documents.checklists', json(fd, 'value'), str(fd, 'reason'), int(fd, 'expectedVersion'));
    revalidatePath('/admin/document-checklists');
    refresh();
    return { message: t('saved') };
  });
}

/**
 * Called when staff open the WhatsApp request link: records DOCUMENTS_REQUESTED (item labels only). Not a form
 * submit, so no idempotency storage (`idempotency: false`): a second click is a second request and is recorded as one.
 */
export async function recordDocumentsRequestedAction(fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'documents.upload', idempotency: false }, async (user, db) => {
    await recordDocumentsRequested(db, user.actor, {
      customerId: str(fd, 'customerId'), requestType: str(fd, 'requestType'), items: fd.getAll('item').map(String), channel: 'WHATSAPP',
    });
    refresh();
  });
}
