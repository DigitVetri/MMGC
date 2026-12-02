'use server';
import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import { parseRupees } from '@mmgc/domain';
import { decideGoldRate, proposeGoldRate } from '@mmgc/lending';
import { ValidationError } from '@mmgc/platform';
import type { ActionState } from '@/lib/action-state';
import { gatedAction, str } from '@/server/action';

export async function proposeRateAction(_p: ActionState, fd: FormData): Promise<ActionState<{ changeBps: number | null }>> {
  return gatedAction({ permission: 'goldRate.propose', idempotency: { form: fd, action: 'goldRate.propose' } }, async (u, db) => {
    let paise: bigint;
    try {
      paise = parseRupees(str(fd, 'rate'));
    } catch (e) {
      throw new ValidationError((e as Error).message, { ratePaisePerGram: (e as Error).message });
    }
    const r = await proposeGoldRate(db, u.actor, {
      rateDate: str(fd, 'rateDate'), purity: str(fd, 'purity'), ratePaisePerGram: paise.toString(), note: str(fd, 'note') || undefined,
    });
    revalidatePath('/admin/gold-rates');
    revalidatePath('/');
    // An MD's rate is live at once (product owner 3 Dec); anyone else's waits for an MD.
    return { message: (await getTranslations('goldRates'))(r.status === 'APPROVED' ? 'set' : 'proposed'), data: { changeBps: r.changeBps } };
  });
}

export async function decideRateAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'goldRate.approve', idempotency: { form: fd, action: 'goldRate.decide' } }, async (u, db) => {
    await decideGoldRate(db, u.actor, str(fd, 'id'), { decision: str(fd, 'decision'), note: str(fd, 'note') || undefined });
    revalidatePath('/admin/gold-rates');
    revalidatePath('/');
  });
}
