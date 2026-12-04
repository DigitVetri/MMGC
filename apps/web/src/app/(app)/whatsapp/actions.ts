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

export async function inboundDoneAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'whatsapp.inbox', idempotency: { form: fd, action: 'whatsapp.done' } }, async (u, db) => {
    const { markInboundDone } = await import('@mmgc/collection');
    await markInboundDone(db, u.actor, str(fd, 'id'));
    revalidatePath('/whatsapp/inbox'); return { message: (await getTranslations('whatsapp'))('doneSaved') };
  });
}

export async function fileInboundAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'whatsapp.inbox', idempotency: { form: fd, action: 'whatsapp.file' } }, async (u, db) => {
    const { fileInboundDocument } = await import('@mmgc/collection');
    const { filesS3 } = await import('@mmgc/platform');
    await fileInboundDocument(db, await filesS3(), u.actor, { id: str(fd, 'id'), type: str(fd, 'type'), cid: str(fd, 'cid') });
    revalidatePath('/whatsapp/inbox'); return { message: (await getTranslations('whatsapp'))('filed') };
  });
}

export async function replyAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'whatsapp.reply', idempotency: { form: fd, action: 'whatsapp.reply' } }, async (u, db) => {
    const { getWhatsappSender, replyToInbound } = await import('@mmgc/collection');
    await replyToInbound(db, getWhatsappSender(), u.actor, { id: str(fd, 'id'), text: str(fd, 'text') });
    revalidatePath('/whatsapp/inbox'); return { message: (await getTranslations('whatsapp'))('replied') };
  });
}
