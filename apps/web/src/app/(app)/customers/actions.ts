'use server';
import { z } from 'zod';
import { clearImportedUnchecked, revealKycSecret, setMarketingConsent } from '@mmgc/customers';
import { closeAadhaarQrReview, prepareVerifiedQrPhoto, verifyCustomerAadhaarQr, type QrPhoto, type VerifyAadhaarQrResult } from '@mmgc/kyc';
import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import type { ActionState } from '@/lib/action-state';
import { gatedAction, runAction, str } from '@/server/action';
import { getDb } from '@/server/db';
import { qrPhotoTask } from '@/server/qr-photo';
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
  return gatedAction({ permission: 'kyc.reveal', idempotency: false }, async (user, db) => {
    const secretId = str(fd, 'secretId');
    const r = await revealKycSecret(db, user.actor, { customerId: str(fd, 'customerId'), secretId, reason: str(fd, 'reason') });
    return { data: { secretId, secret: r.secret } };
  });
}

/** Staff record the customer's WhatsApp-offers answer from the panel (opt in, or withdraw). customers.edit. */
export async function setMarketingConsentAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'customers.edit', idempotency: { form: fd, action: 'customers.marketingConsent' } }, async (user, db) => {
    const optIn = str(fd, 'optIn') === 'true';
    await setMarketingConsent(db, user.actor, str(fd, 'customerId'), { optIn, source: 'STAFF' });
    revalidatePath('/customers', 'layout'); // the list's panel and the full 360 page
    const t = await getTranslations('customers');
    return { message: optIn ? t('marketing.savedYes') : t('marketing.savedNo') };
  });
}

/**
 * I7: "Verify with Aadhaar QR" for an existing customer (customers.edit). The QR text from the scanner is read again on
 * the server (UIDAI signature, then name + DOB + last 4 against the record). The result holds no personal data.
 */
export async function verifyAadhaarQrAction(_p: ActionState<VerifyAadhaarQrResult>, fd: FormData): Promise<ActionState<VerifyAadhaarQrResult>> {
  return verifyQr(fd, 'customers.edit', 'customers.verifyAadhaarQr');
}

/**
 * Both QR verifications. N3: the QR photo is converted (decode sandbox) before the action transaction opens and stored
 * after it commits — only when this QR verified the customer (I9) — so no lock is held during sandbox or S3 work.
 */
function verifyQr(fd: FormData, permission: 'customers.edit' | 'customers.review', action: string, confirmReason?: string) {
  return gatedAction<VerifyAadhaarQrResult, QrPhoto | null>({
    permission, idempotency: { form: fd, action }, prepare: () => prepareVerifiedQrPhoto(str(fd, 'qrText')),
  }, async (user, db, { prepared: photo, afterCommit }) => {
    const customerId = str(fd, 'customerId');
    const r = await verifyCustomerAadhaarQr(db, user.actor, customerId, str(fd, 'qrText'), confirmReason === undefined ? {} : { confirmReason });
    revalidatePath('/customers', 'layout');
    if (r.status !== 'VERIFIED' || !photo) return { data: r };
    // m-c: if storing fails after the commit, the person is told it was not stored (they also get a task to upload it).
    afterCommit({ ...qrPhotoTask(user.actor, customerId, photo), failedResult: (res) => ({ ...res, data: { status: 'VERIFIED', photoStored: false } }) });
    return { data: { ...r, photoStored: true } };
  });
}

/**
 * N1: Compliance confirms a QR that waits for them (matches by name only, or another customer's details) by verifying the
 * same QR again with what they checked (customers.review). The reason is audited; the result holds no personal data.
 */
export async function confirmAadhaarQrAction(_p: ActionState<VerifyAadhaarQrResult>, fd: FormData): Promise<ActionState<VerifyAadhaarQrResult>> {
  return verifyQr(fd, 'customers.review', 'customers.confirmAadhaarQr', str(fd, 'reason'));
}

/** m11: Compliance closes the open QR checks for a customer after review (customers.review, reason audited). */
export async function closeAadhaarQrReviewAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'customers.review', idempotency: { form: fd, action: 'customers.closeAadhaarQrReview' } }, async (user, db) => {
    await closeAadhaarQrReview(db, user.actor, str(fd, 'customerId'), { reason: str(fd, 'reason') });
    revalidatePath('/customers', 'layout');
    return { message: (await getTranslations('customers'))('qrReview.closed') };
  });
}

/** I7: Compliance clears "imported, not checked" after reviewing the customer (customers.review, reason required). */
export async function clearImportedUncheckedAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'customers.review', idempotency: { form: fd, action: 'customers.clearImportedUnchecked' } }, async (user, db) => {
    await clearImportedUnchecked(db, user.actor, str(fd, 'customerId'), { reason: str(fd, 'reason') });
    revalidatePath('/customers', 'layout');
    return { message: (await getTranslations('customers'))('review.cleared') };
  });
}
