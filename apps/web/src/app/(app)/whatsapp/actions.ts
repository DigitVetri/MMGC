'use server';
import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import { recordWhatsappConsent, setMetaTemplate } from '@mmgc/collection';
import type { ActionState } from '@/lib/action-state';
import { gatedAction, str } from '@/server/action';

export async function consentAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'whatsapp.consent', idempotency: { form: fd, action: 'whatsapp.consent' } }, async (u, db) => {
    await recordWhatsappConsent(db, u.actor, { cid: str(fd, 'cid'), given: str(fd, 'given') === 'YES', note: str(fd, 'note').trim() || undefined });
    revalidatePath('/whatsapp/outbox'); return { message: (await getTranslations('whatsapp'))('consentSaved') };
  });
}

export async function metaTemplateAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'whatsapp.templates', idempotency: { form: fd, action: 'whatsapp.metaTemplate' } }, async (u, db) => {
    await setMetaTemplate(db, u.actor, { templateKind: str(fd, 'kind'), language: str(fd, 'language'), metaName: str(fd, 'metaName') });
    revalidatePath('/whatsapp/templates'); return { message: (await getTranslations('whatsapp'))('metaSaved') };
  });
}
