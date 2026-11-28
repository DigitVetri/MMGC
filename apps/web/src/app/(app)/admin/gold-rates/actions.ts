'use server';
import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import { parseRupees } from '@mmgc/domain';
import { decideGoldRate, proposeGoldRate } from '@mmgc/lending';
import { ValidationError } from '@mmgc/platform';
import type { ActionState } from '@/lib/action-state';
import { gatedAction, str } from '@/server/action';
import { getDb } from '@/server/db';

export async function proposeRateAction(_p: ActionState, fd: FormData): Promise<ActionState<{ changeBps: number | null }>> {
  return gatedAction({ permission: 'goldRate.propose', idempotency: { form: fd, action: 'goldRate.propose' } }, async (u) => {
    let paise: bigint;
    try {
      paise = parseRupees(str(fd, 'rate'));
    } catch (e) {
      throw new ValidationError((e as Error).message, { ratePaisePerGram: (e as Error).message });
    }
    const r = await proposeGoldRate(getDb(), u.actor, {
      rateDate: str(fd, 'rateDate'), purity: str(fd, 'purity'), ratePaisePerGram: paise.toString(), note: str(fd, 'note') || undefined,
    });
    revalidatePath('/admin/gold-rates');
    revalidatePath('/');
    return { message: (await getTranslations('goldRates'))('proposed'), data: { changeBps: r.changeBps } };
  });
}

export async function decideRateAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'goldRate.approve', idempotency: { form: fd, action: 'goldRate.decide' } }, async (u) => {
    await decideGoldRate(getDb(), u.actor, str(fd, 'id'), { decision: str(fd, 'decision'), note: str(fd, 'note') || undefined });
    revalidatePath('/admin/gold-rates');
    revalidatePath('/');
  });
}
