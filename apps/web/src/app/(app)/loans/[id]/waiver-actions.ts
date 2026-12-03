'use server';
// Stage 6 · F: ask for a waiver of interest / penal on a gold loan (the service checks the limits; the chain approves).
import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import { parseRupees } from '@mmgc/domain';
import { requestWaiver } from '@mmgc/lending';
import { ValidationError } from '@mmgc/platform';
import type { ActionState } from '@/lib/action-state';
import { gatedAction, str } from '@/server/action';

export async function requestWaiverAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'waivers.request', idempotency: { form: fd, action: 'waivers.request' } }, async (u, db) => {
    const t = await getTranslations('waivers');
    const rupees = (k: string) => {
      const v = str(fd, k).trim();
      if (v === '') return '0';
      try { return parseRupees(v).toString(); } catch { throw new ValidationError(t('amountInvalid'), { [k]: t('amountInvalid') }); }
    };
    const loanId = str(fd, 'loanId');
    const r = await requestWaiver(db, u.actor, {
      loanId, interestPaise: rupees('interest'), penalPaise: rupees('penal'), reason: str(fd, 'reason'), note: str(fd, 'note').trim() || null,
    });
    revalidatePath(`/loans/${loanId}`);
    return { message: t('asked', { ref: r.ref }) };
  });
}
