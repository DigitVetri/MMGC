'use server';
// Stage 10 · B: dismiss a risk signal with a reason; an MD runs the scan now.
import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import { dismissRiskSignal, scanRiskSignals } from '@mmgc/collection';
import type { ActionState } from '@/lib/action-state';
import { gatedAction, str } from '@/server/action';

export async function dismissSignalAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'signals.view', idempotency: { form: fd, action: 'signals.dismiss' } }, async (u, db) => {
    await dismissRiskSignal(db, u.actor, { id: str(fd, 'id'), reason: str(fd, 'reason') });
    revalidatePath('/signals'); return { message: (await getTranslations('ai.signals'))('dismissed') };
  });
}

export async function scanSignalsAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'signals.scan', idempotency: { form: fd, action: 'signals.scan' } }, async (_u, db) => {
    const r = await scanRiskSignals(db);
    const t = await getTranslations('ai.signals');
    revalidatePath('/signals'); return { message: r.enabled ? t('scanned', { count: r.added }) : t('off') };
  });
}
