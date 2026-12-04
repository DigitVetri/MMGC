'use server';
import { getAiProvider } from '@mmgc/ai';
import { askMmgc, type AskResult } from '@mmgc/collection';
import type { ActionState } from '@/lib/action-state';
import { gatedAction, str } from '@/server/action';

export async function askAction(_p: ActionState, fd: FormData): Promise<ActionState<AskResult>> {
  return gatedAction({ permission: 'ask.use' }, async (u, db) => ({ message: '', data: await askMmgc(db, getAiProvider(db), u.actor, str(fd, 'question')) }));
}
