'use server';
import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import { placeGatewayPayment, postGatewayPayment } from '@mmgc/lending';
import type { ActionState } from '@/lib/action-state';
import { gatedAction, str } from '@/server/action';

export async function postGatewayPaymentAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'onlinePayments.post', idempotency: { form: fd, action: 'online.post' } }, async (u, db) => {
    const excess = str(fd, 'excessChoice');
    await postGatewayPayment(db, u.actor, { id: str(fd, 'id'), excessChoice: excess || null });
    revalidatePath('/payments/online'); return { message: (await getTranslations('online'))('posted') };
  });
}

export async function placeGatewayPaymentAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'onlinePayments.post', idempotency: { form: fd, action: 'online.place' } }, async (u, db) => {
    await placeGatewayPayment(db, u.actor, { id: str(fd, 'id'), subHead: str(fd, 'subHead'), reason: str(fd, 'reason') });
    revalidatePath('/payments/online'); return { message: (await getTranslations('online'))('placed') };
  });
}

export async function prepareRefundAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'onlinePayments.refund', idempotency: { form: fd, action: 'online.refund' } }, async (u, db) => {
    const { prepareRefund } = await import('@mmgc/lending');
    await prepareRefund(db, u.actor, { gatewayPaymentId: str(fd, 'id'), reason: str(fd, 'reason') });
    revalidatePath('/payments/online'); return { message: (await getTranslations('online'))('refundPrepared') };
  });
}
