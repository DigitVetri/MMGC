'use server';
// Owner: T4. Referral partner register mutations.
import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import { createReferralPartner, updateReferralPartner, type ReferralPartnerInput } from '@mmgc/customers';
import type { ReferralPartnerType } from '@mmgc/domain';
import type { ActionState } from '@/lib/action-state';
import { bool, gatedAction, str } from '@/server/action';
import { getDb } from '@/server/db';

const GATE = { permission: 'referrals.manage' } as const;
const fields = (fd: FormData): ReferralPartnerInput => ({
  name: str(fd, 'name'), phone: str(fd, 'phone') || null, type: str(fd, 'type') as ReferralPartnerType, notes: str(fd, 'notes'),
  active: bool(fd, 'active'),
});

export async function createPartnerAction(_p: ActionState, fd: FormData): Promise<ActionState<{ partnerId: string }>> {
  return gatedAction({ ...GATE, idempotency: { form: fd, action: 'referralPartner.create' } }, async (user) => {
    const r = await createReferralPartner(getDb(), user.actor, fields(fd));
    revalidatePath('/referrals');
    return { message: (await getTranslations('relationships'))('referrals.created'), data: { partnerId: r.id } };
  });
}

export async function updatePartnerAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ ...GATE, idempotency: { form: fd, action: 'referralPartner.update' } }, async (user) => {
    await updateReferralPartner(getDb(), user.actor, str(fd, 'partnerId'), fields(fd));
    revalidatePath('/referrals');
    revalidatePath('/customers', 'layout');
    return { message: (await getTranslations('relationships'))('referrals.saved') };
  });
}
