'use server';
// Owner: Stage 6 track F. A collector's monthly target (the service checks collection.targets).
import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import { setTarget } from '@mmgc/collection';
import { parseRupees } from '@mmgc/domain';
import { ValidationError } from '@mmgc/platform';
import type { ActionState } from '@/lib/action-state';
import { gatedAction, str } from '@/server/action';

export async function setTargetAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'collection.targets', idempotency: { form: fd, action: 'collection.target' } }, async (u, db) => {
    const t = await getTranslations('collection.reports.target');
    let paise: bigint;
    try { paise = parseRupees(str(fd, 'amount')); } catch { throw new ValidationError(t('amountInvalid'), { amountPaise: t('amountInvalid') }); }
    await setTarget(db, u.actor, { collectorStaffId: str(fd, 'collectorStaffId'), month: str(fd, 'month'), amountPaise: paise.toString() });
    revalidatePath('/collection/reports');
    return { message: t('saved') };
  });
}
