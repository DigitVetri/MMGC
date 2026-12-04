'use server';
import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import { getAiProvider } from '@mmgc/ai';
import { buildMorningBrief } from '@mmgc/collection';
import type { ActionState } from '@/lib/action-state';
import { gatedAction } from '@/server/action';

export async function buildBriefAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'brief.build', idempotency: { form: fd, action: 'brief.build' } }, async (_u, db) => {
    const r = await buildMorningBrief(db, getAiProvider(db));
    const t = await getTranslations('ai.brief');
    revalidatePath('/brief'); return { message: r.built ? t('built') : t('already') };
  });
}
