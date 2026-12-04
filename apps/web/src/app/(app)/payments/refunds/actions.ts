'use server';
import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import { decideRefund, getPaymentGateway } from '@mmgc/lending';
import type { ActionState } from '@/lib/action-state';
import { gatedAction, str } from '@/server/action';

export async function decideRefundAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'onlinePayments.refundDecide', idempotency: { form: fd, action: 'online.refundDecide' } }, async (u, db) => {
    const r = await decideRefund(db, getPaymentGateway(), u.actor, { id: str(fd, 'id'), approve: str(fd, 'decision') === 'APPROVE', note: str(fd, 'note').trim() || undefined });
    const t = await getTranslations('online');
    revalidatePath('/payments/refunds'); return { message: t(`refundResult_${r.status}`) };
  });
}
