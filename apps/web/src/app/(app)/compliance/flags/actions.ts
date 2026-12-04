'use server';
// Stage 8 · E: Compliance decides an unusual-pattern flag.
import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import { decideComplianceFlag } from '@mmgc/ledger';
import type { ActionState } from '@/lib/action-state';
import { gatedAction, str } from '@/server/action';

export async function decideFlagAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'compliance.flags.decide', idempotency: { form: fd, action: 'compliance.flag' } }, async (u, db) => {
    await decideComplianceFlag(db, u.actor, { flagId: str(fd, 'flagId'), decision: str(fd, 'decision') as 'CLEARED', reason: str(fd, 'reason') });
    revalidatePath('/compliance/flags');
    return { message: (await getTranslations('compliance'))('decided') };
  });
}
