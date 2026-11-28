'use server';
// Owner: T4. Complaints register mutations (also used from the Customer 360 overview).
import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import { getCustomerRef, openComplaint, updateComplaint } from '@mmgc/customers';
import { COMPLAINT_STATUSES, type ComplaintCategory, type ComplaintStatus } from '@mmgc/domain';
import { ValidationError } from '@mmgc/platform';
import type { ActionState } from '@/lib/action-state';
import { gatedAction, int, str } from '@/server/action';
import { getDb } from '@/server/db';

const GATE = { permission: 'complaints.manage' } as const;
const refresh = () => {
  revalidatePath('/complaints');
  revalidatePath('/customers', 'layout');
};

export async function openComplaintAction(_p: ActionState, fd: FormData): Promise<ActionState<{ complaintId: string }>> {
  return gatedAction({ ...GATE, idempotency: { form: fd, action: 'complaint.open' } }, async (user) => {
    const db = getDb();
    // From the register the customer is typed as a CID (form body, never the URL); from the 360 it is the id.
    let customerId = str(fd, 'customerId');
    if (!customerId) {
      const cid = str(fd, 'cid').trim();
      const t = await getTranslations('relationships');
      if (!cid) throw new ValidationError(t('complaints.cidHint'), { cid: t('complaints.cidHint') });
      customerId = (await getCustomerRef(db, user.actor, cid, 'complaints.manage')).id;
    }
    const r = await openComplaint(db, user.actor, {
      customerId, category: str(fd, 'category') as ComplaintCategory, description: str(fd, 'description'),
      ownerStaffId: str(fd, 'ownerStaffId') || null, dueDate: str(fd, 'dueDate'),
    });
    refresh();
    return { message: (await getTranslations('relationships'))('complaints.saved'), data: { complaintId: r.id } };
  });
}

export async function updateComplaintAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ ...GATE, idempotency: { form: fd, action: 'complaint.update' } }, async (user) => {
    const resolution = str(fd, 'resolution');
    const status = str(fd, 'status') as ComplaintStatus;
    try {
      await updateComplaint(getDb(), user.actor, str(fd, 'complaintId'), {
        status, ownerStaffId: str(fd, 'ownerStaffId') || null, dueDate: str(fd, 'dueDate'),
        resolution: resolution.trim() ? resolution : undefined,
      }, int(fd, 'version') ?? 0);
    } catch (e) {
      // A refused status move: say it with the screen's own words for the statuses.
      const from = str(fd, 'currentStatus');
      if (e instanceof ValidationError && e.fieldErrors.status && (COMPLAINT_STATUSES as readonly string[]).includes(from)
        && (COMPLAINT_STATUSES as readonly string[]).includes(status)) {
        const t = await getTranslations('relationships.complaints');
        const msg = t('badStatusMove', { from: t(`statusWords.${from}`), to: t(`statusWords.${status}`) });
        throw new ValidationError(msg, { status: msg });
      }
      throw e;
    }
    refresh();
    return { message: (await getTranslations('relationships'))('complaints.updated') };
  });
}
