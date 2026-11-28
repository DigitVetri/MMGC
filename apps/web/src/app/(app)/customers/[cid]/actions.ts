'use server';
// Owner: T4. Customer 360 mutations (notes, nominees, referral link). Complaint actions live in /complaints/actions.ts.
import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import { addCustomerNote, linkCustomerReferral, saveNominees, setNotePinned, type NomineeInput } from '@mmgc/customers';
import { ValidationError } from '@mmgc/platform';
import type { ActionState } from '@/lib/action-state';
import { bool, gatedAction, json, str, strs } from '@/server/action';
import { getDb } from '@/server/db';
import { parseSharePercent } from './_components/share';

const refresh = () => revalidatePath('/customers', 'layout');

export async function addNoteAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'customers.view', idempotency: { form: fd, action: 'customer.addNote' } }, async (user) => {
    await addCustomerNote(getDb(), user.actor, {
      customerId: str(fd, 'customerId'), body: str(fd, 'body'), pinned: bool(fd, 'pinned'), mentionStaffIds: strs(fd, 'mentionStaffIds'),
    });
    refresh();
    return { message: (await getTranslations('customer360'))('notes.saved') };
  });
}

export async function setNotePinnedAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'customers.view', idempotency: { form: fd, action: 'customer.pinNote' } }, async (user) => {
    await setNotePinned(getDb(), user.actor, str(fd, 'noteId'), str(fd, 'pinned') === 'true');
    refresh();
  });
}

interface NomineeField { name?: unknown; relation?: unknown; phone?: unknown; dob?: unknown; address?: unknown; share?: unknown }
const s = (v: unknown) => (typeof v === 'string' ? v : '');

export async function saveNomineesAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'customers.edit', idempotency: { form: fd, action: 'customer.saveNominees' } }, async (user) => {
    const t = await getTranslations('customer360');
    const raw = json(fd, 'nominees');
    if (!Array.isArray(raw)) throw new ValidationError(t('nominees.badShare'));
    const list: NomineeInput[] = (raw as NomineeField[]).map((n) => {
      const shareBps = parseSharePercent(s(n.share));
      if (shareBps === null) throw new ValidationError(t('nominees.badShare'), { shareBps: t('nominees.badShare') });
      return { name: s(n.name), relation: s(n.relation), phone: s(n.phone) || null, dob: s(n.dob) || null, address: s(n.address), shareBps };
    });
    await saveNominees(getDb(), user.actor, str(fd, 'customerId'), list);
    refresh();
    return { message: t('nominees.saved') };
  });
}

export async function linkReferralAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'customers.edit', idempotency: { form: fd, action: 'customer.linkReferral' } }, async (user) => {
    await linkCustomerReferral(getDb(), user.actor, str(fd, 'customerId'), str(fd, 'partnerId') || null);
    refresh();
    return { message: (await getTranslations('customer360'))('referral.saved') };
  });
}
