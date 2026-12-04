'use server';
import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import { eq, loans } from '@mmgc/db';
import { cancelPaymentLink, createPaymentLink, getPaymentGateway } from '@mmgc/lending';
import { ValidationError } from '@mmgc/platform';
import type { ActionState } from '@/lib/action-state';
import { gatedAction, str } from '@/server/action';

export async function createLinkAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'paymentLinks.create', idempotency: { form: fd, action: 'links.create' } }, async (u, db) => {
    const [l] = await db.select({ id: loans.id }).from(loans).where(eq(loans.subHead, str(fd, 'subHead').trim().toUpperCase()));
    if (!l) throw new ValidationError('No loan has that number.', { subHead: 'No loan has that number.' });
    const rupees = str(fd, 'amount').trim();
    const amountPaise = /^\d{1,11}(\.\d{1,2})?$/.test(rupees) ? String(Math.round(Number(rupees) * 100)) : null;
    const r = await createPaymentLink(db, getPaymentGateway(), u.actor, { loanId: l.id, amountPaise });
    revalidatePath('/payments/links'); return { message: (await getTranslations('online'))('linkMade', { url: r.shortUrl }) };
  });
}

export async function cancelLinkAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'paymentLinks.create', idempotency: { form: fd, action: 'links.cancel' } }, async (u, db) => {
    await cancelPaymentLink(db, getPaymentGateway(), u.actor, { id: str(fd, 'id'), reason: str(fd, 'reason') });
    revalidatePath('/payments/links'); return { message: (await getTranslations('online'))('linkCancelled') };
  });
}
