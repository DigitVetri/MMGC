'use server';
// Owner: Stage 6 track B. Moving customers between collectors (the service checks OH / the collection head).
import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import { assignCustomers } from '@mmgc/collection';
import type { ActionState } from '@/lib/action-state';
import { gatedAction, str, strs } from '@/server/action';

export async function assignCustomersAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ idempotency: { form: fd, action: 'collection.assign' } }, async (u, db) => {
    const to = str(fd, 'collectorStaffId');
    const { moved } = await assignCustomers(db, u.actor, {
      customerIds: strs(fd, 'customerIds'), collectorStaffId: to === 'POOL' ? null : to, reason: str(fd, 'reason').trim() || undefined,
    });
    revalidatePath('/collection');
    revalidatePath('/collection/assign');
    return { message: (await getTranslations('collection'))('assign.done', { count: moved }) };
  });
}
