'use server';
// Owner: Stage 6 track B. Moving customers between collectors (the service checks OH / the collection head).
import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import { assignCustomers, logFollowUp } from '@mmgc/collection';
import { parseRupees } from '@mmgc/domain';
import { ValidationError } from '@mmgc/platform';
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

/** Owner: Stage 6 track C. Log a call / visit (the service checks every rule). */
export async function logFollowUpAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'collection.log', idempotency: { form: fd, action: 'collection.log' } }, async (u, db) => {
    const t = await getTranslations('collection.log');
    const outcome = str(fd, 'outcome');
    const promised = outcome === 'PROMISED';
    let amountPaise = '';
    if (promised) {
      try { amountPaise = parseRupees(str(fd, 'promiseAmount')).toString(); } catch { throw new ValidationError(t('amountInvalid'), { promiseAmount: t('amountInvalid') }); }
    }
    const next = str(fd, 'nextFollowUpAt').trim();
    const lat = str(fd, 'geoLat').trim();
    await logFollowUp(db, u.actor, {
      customerId: str(fd, 'customerId'), loanIds: strs(fd, 'loanIds'), channel: str(fd, 'channel'), outcome,
      note: str(fd, 'note').trim() || undefined,
      nextFollowUpAt: next ? new Date(`${next}:00+05:30`).toISOString() : undefined,
      promise: promised ? { date: str(fd, 'promiseDate'), time: str(fd, 'promiseTime').trim() || undefined, amountPaise } : undefined,
      geo: lat ? { lat: Number(lat), lng: Number(str(fd, 'geoLng')), accuracyM: Math.round(Number(str(fd, 'geoAccuracy')) || 0) } : undefined,
    });
    revalidatePath('/collection');
    return { message: t('saved') };
  });
}
