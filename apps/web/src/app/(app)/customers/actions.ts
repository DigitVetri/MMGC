'use server';
import { z } from 'zod';
import { revealKycSecret, setMarketingConsent } from '@mmgc/customers';
import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import type { ActionState } from '@/lib/action-state';
import { gatedAction, runAction, str } from '@/server/action';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { loadCustomerPage, parseCustomerSort, type CustomerPageData } from './list-rows';

const searchSchema = z.object({
  text: z.string().max(100),
  page: z.number().int().min(1).max(100_000),
  sort: z.object({ id: z.string().max(20), desc: z.boolean() }).nullable(),
});

/**
 * Customers search (name / CID / S.No / phone). A server action, so the search text travels in the POST body and
 * never appears in a URL or access log (spec §2.8). Read-only: no idempotency key needed.
 */
export async function searchCustomersAction(input: { text: string; page: number; sort: { id: string; desc: boolean } | null }): Promise<ActionState<CustomerPageData>> {
  return runAction(async () => {
    const user = await requireUser({ permission: 'customers.view', forAction: true });
    const q = searchSchema.parse(input);
    const data = await loadCustomerPage(getDb(), user.actor, { text: q.text, page: q.page, sort: q.sort ? parseCustomerSort(q.sort.id, q.sort.desc) : undefined });
    return { data };
  });
}

/**
 * Compliance reveal of one vault value (reason required, audited, daily limit). Deliberately NOT idempotent: the
 * idempotency table stores each result, and a full Aadhaar / PAN / account number must never be stored there.
 * A double tap reveals twice and is audited twice (each counts toward the daily limit).
 */
export async function revealKycAction(_p: ActionState, fd: FormData): Promise<ActionState<{ secretId: string; secret: string }>> {
  return gatedAction({ permission: 'kyc.reveal', idempotency: false }, async (user) => {
    const secretId = str(fd, 'secretId');
    const r = await revealKycSecret(getDb(), user.actor, { customerId: str(fd, 'customerId'), secretId, reason: str(fd, 'reason') });
    return { data: { secretId, secret: r.secret } };
  });
}

/** Staff record the customer's WhatsApp-offers answer from the panel (opt in, or withdraw). customers.edit. */
export async function setMarketingConsentAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'customers.edit', idempotency: { form: fd, action: 'customers.marketingConsent' } }, async (user) => {
    const optIn = str(fd, 'optIn') === 'true';
    await setMarketingConsent(getDb(), user.actor, str(fd, 'customerId'), { optIn, source: 'STAFF' });
    revalidatePath('/customers', 'layout'); // the list's panel and the full 360 page
    const t = await getTranslations('customers');
    return { message: optIn ? t('marketing.savedYes') : t('marketing.savedNo') };
  });
}
