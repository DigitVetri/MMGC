'use server';
// Owner: Stage 6 track D. Reminders queue (sent / skipped), message templates (draft, MD approve, withdraw), holidays and the
// stop list. Every rule is checked in the service.
import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import {
  addHoliday, addStop, approveTemplate, buildRemindersNow, liftStop, markReminderSent, removeHoliday, saveTemplateDraft, skipReminder, withdrawTemplate,
} from '@mmgc/collection';
import type { ActionState } from '@/lib/action-state';
import { gatedAction, str } from '@/server/action';

const done = async (path: string, key: string) => {
  revalidatePath(path);
  return { message: (await getTranslations('reminders'))(`done.${key}` as never) };
};

export async function markSentAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'reminders.send', idempotency: { form: fd, action: 'reminders.sent' } }, async (u, db) => {
    await markReminderSent(db, u.actor, str(fd, 'id'));
    return done('/collection/reminders', 'sent');
  });
}

export async function skipAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'reminders.send', idempotency: { form: fd, action: 'reminders.skip' } }, async (u, db) => {
    await skipReminder(db, u.actor, str(fd, 'id'), str(fd, 'reason'));
    return done('/collection/reminders', 'skipped');
  });
}

export async function saveDraftAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'templates.edit', idempotency: { form: fd, action: 'templates.draft' } }, async (u, db) => {
    await saveTemplateDraft(db, u.actor, { kind: str(fd, 'kind'), language: str(fd, 'language'), body: str(fd, 'body') });
    return done('/collection/templates', 'draft');
  });
}

export async function approveTemplateAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'templates.approve', idempotency: { form: fd, action: 'templates.approve' } }, async (u, db) => {
    await approveTemplate(db, u.actor, str(fd, 'id'));
    return done('/collection/templates', 'approved');
  });
}

export async function withdrawTemplateAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'templates.approve', idempotency: { form: fd, action: 'templates.withdraw' } }, async (u, db) => {
    await withdrawTemplate(db, u.actor, str(fd, 'id'));
    return done('/collection/templates', 'withdrawn');
  });
}

export async function addHolidayAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'holidays.manage', idempotency: { form: fd, action: 'holidays.add' } }, async (u, db) => {
    await addHoliday(db, u.actor, { date: str(fd, 'date'), name: str(fd, 'name') });
    return done('/collection/holidays', 'holidayAdded');
  });
}

export async function removeHolidayAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'holidays.manage', idempotency: { form: fd, action: 'holidays.remove' } }, async (u, db) => {
    await removeHoliday(db, u.actor, str(fd, 'date'));
    return done('/collection/holidays', 'holidayRemoved');
  });
}

export async function addStopAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'reminders.stop', idempotency: { form: fd, action: 'reminders.stop' } }, async (u, db) => {
    await addStop(db, u.actor, { cid: str(fd, 'cid'), reason: str(fd, 'reason'), note: str(fd, 'note').trim() || undefined });
    return done('/collection/holidays', 'stopAdded');
  });
}

export async function liftStopAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'reminders.stop', idempotency: { form: fd, action: 'reminders.lift' } }, async (u, db) => {
    await liftStop(db, u.actor, str(fd, 'id'));
    return done('/collection/holidays', 'stopLifted');
  });
}

export async function buildNowAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'collection.view.all', idempotency: { form: fd, action: 'reminders.buildNow' } }, async (u, db) => {
    const r = await buildRemindersNow(db, u.actor);
    revalidatePath('/collection/reminders');
    return { message: (await getTranslations('reminders'))('done.built', { queued: r.queued, call: r.callInstead, missing: r.templateMissing }) };
  });
}
