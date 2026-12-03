'use server';
// Owner: 3b track C. Part release: the live quote (read-only, not keyed), raising / resubmitting the request and the
// completion at the counter (keyed, I6: payment + lot change + jewels + event + slip outbox commit with the key).
import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import { completePartRelease, quotePartRelease, requestPartRelease } from '@mmgc/lending';
import type { ActionState } from '@/lib/action-state';
import { toQuoteWire, type QuoteWire } from './quote-wire';
import { gatedAction, int, json, str, strs } from '@/server/action';

export async function quotePartReleaseAction(_p: ActionState<QuoteWire>, fd: FormData): Promise<ActionState<QuoteWire>> {
  return gatedAction<QuoteWire>({ permission: 'partRelease.request', idempotency: false }, async (u, db) => {
    const q = await quotePartRelease(db, u.actor, { loanId: str(fd, 'loanId'), jewelIds: strs(fd, 'jewelIds') });
    return { data: toQuoteWire(q) };
  });
}

export async function requestPartReleaseAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'partRelease.request', idempotency: { form: fd, action: 'partRelease.request' } }, async (u, db) => {
    const loanId = str(fd, 'loanId');
    const requestId = str(fd, 'requestId');
    const r = await requestPartRelease(db, u.actor, {
      loanId, jewelIds: strs(fd, 'jewelIds'), expectedRequiredPaise: str(fd, 'expectedRequiredPaise'),
      ...(requestId ? { requestId, expectedVersion: int(fd, 'expectedVersion') } : {}),
    });
    revalidatePath(`/loans/${loanId}/part-release`);
    return { message: (await getTranslations('partRelease.request'))('sent', { ref: r.ref }) };
  });
}

export async function completePartReleaseAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'partRelease.request', idempotency: { form: fd, action: 'partRelease.complete' } }, async (u, db) => {
    const loanId = str(fd, 'loanId');
    await completePartRelease(db, u.actor, json(fd, 'input'));
    revalidatePath(`/loans/${loanId}`);
    revalidatePath(`/loans/${loanId}/part-release`);
    return { message: (await getTranslations('partRelease.complete'))('done') };
  });
}
