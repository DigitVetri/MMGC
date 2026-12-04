'use server';
// Stage 10 · E: your spoken update (text from the phone's own speech recognition — no audio leaves the phone) → a written
// note with amounts, dates and next steps. A suggestion: the person edits it and checks each amount and date before saving.
import { getTranslations } from 'next-intl/server';
import { getAiProvider, type StructureNoteResult } from '@mmgc/ai';
import { todayIST } from '@mmgc/domain';
import { ValidationError } from '@mmgc/platform';
import type { ActionState } from '@/lib/action-state';
import { gatedAction, str } from '@/server/action';

export async function structureNoteAction(_p: ActionState, fd: FormData): Promise<ActionState<StructureNoteResult>> {
  return gatedAction({ permission: 'ai.notes' }, async (u, db) => {
    const t = await getTranslations('ai.voice');
    const text = str(fd, 'text').trim();
    if (text.length < 5 || text.length > 4000) throw new ValidationError(t('tooShort'));
    const ai = getAiProvider(db);
    if (!ai) throw new ValidationError(t('aiOff'));
    const data = await ai.structureNote({ text, today: todayIST() }, { actorStaffId: u.actor.staffId, entityType: null, entityId: null });
    return { message: t('ready'), data };
  });
}
