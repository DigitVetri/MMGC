'use server';
import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import { DuplicateCustomerError, addCustomerPhone, updateCustomer, updateCustomerPhone } from '@mmgc/customers';
import type { ActionState } from '@/lib/action-state';
import { gatedAction } from '@/server/action';
import { toDuplicateNotice, type DuplicateNotice } from '../new/register-input';
import { detailsFromForm, phoneFromForm } from './form-data';

/** A save that found possible duplicates returns them (ids, CIDs, initials, reasons — no full names are stored). */
export interface EditResult {
  duplicates?: DuplicateNotice[];
}

async function withDuplicates(fn: () => Promise<void>): Promise<{ data?: EditResult; message?: string }> {
  try {
    await fn();
  } catch (e) {
    if (e instanceof DuplicateCustomerError) return { data: { duplicates: toDuplicateNotice(e.candidates) } };
    throw e;
  }
  revalidatePath('/customers', 'layout'); // the list's panel and the full 360 page
  return { data: {}, message: (await getTranslations('customers'))('edit.saved') };
}

/** Edit details (customers.edit, audited before/after by updateCustomer). A stale version is refused (StaleEditError). */
export async function updateCustomerDetailsAction(_p: ActionState<EditResult>, fd: FormData): Promise<ActionState<EditResult>> {
  return gatedAction<EditResult>({ permission: 'customers.edit', idempotency: { form: fd, action: 'customers.update' } }, async (user, db) => {
    const f = detailsFromForm(fd);
    return withDuplicates(() => updateCustomer(db, user.actor, f.customerId, f.patch, f.version));
  });
}

/** Add a mobile number, or change one (number, label, WhatsApp, primary). customers.edit; version-checked. */
export async function saveCustomerPhoneAction(_p: ActionState<EditResult>, fd: FormData): Promise<ActionState<EditResult>> {
  return gatedAction<EditResult>({ permission: 'customers.edit', idempotency: { form: fd, action: 'customers.phone' } }, async (user, db) => {
    const f = phoneFromForm(fd);
    return withDuplicates(async () => {
      if (f.phoneId) await updateCustomerPhone(db, user.actor, f.phoneId, f.input, f.version);
      else await addCustomerPhone(db, user.actor, f.customerId, f.input, f.version);
    });
  });
}
