'use server';
import { revalidatePath } from 'next/cache';
import { DuplicateCustomerError, findDuplicateCandidates, registerCustomer, type DedupeInput, type DuplicateCandidate } from '@mmgc/customers';
import { normalizeMobile, type MobileMatchResult } from '@mmgc/domain';
import { ValidationError } from '@mmgc/platform';
import { prepareQrPhoto, type QrPhoto } from '@mmgc/kyc';
import type { ActionState } from '@/lib/action-state';
import { gatedAction, json, runAction, str } from '@/server/action';
import { getDb } from '@/server/db';
import { qrPhotoTask } from '@/server/qr-photo';
import { requireUser } from '@/server/session';
import { mobileMatch, readQr, type QrReadFailure } from './qr';
import { buildRegisterInput, toDuplicateNotice, verifiedQrForPhoto, type DuplicateNotice } from './register-input';
import type { QrSummary } from './wizard-model';

export type RegisterResult = { customerId: string; cid: string; duplicates?: undefined } | { duplicates: DuplicateNotice[]; customerId?: undefined; cid?: undefined };

export type QrStepResult = { ok: true; summary: QrSummary } | { ok: false; reason: QrReadFailure };

/** Step 1: decode + verify a Secure QR (from T1's scanner, or a handheld scanner typing the QR text). Read-only. */
export async function readAadhaarQrAction(qrText: string): Promise<ActionState<QrStepResult>> {
  return runAction(async () => {
    await requireUser({ permission: 'customers.create', forAction: true });
    const r = readQr(String(qrText).trim());
    return { data: r.ok ? { ok: true, summary: r.summary } : { ok: false, reason: r.reason } };
  });
}

/** Step 2: typed mobile vs the QR's mobile hash. Read-only; the save recomputes it. */
export async function checkMobileAction(qrText: string, phone: string): Promise<ActionState<{ result: MobileMatchResult }>> {
  return runAction(async () => {
    await requireUser({ permission: 'customers.create', forAction: true });
    const m = normalizeMobile(String(phone));
    if (!m) throw new ValidationError('Enter a 10-digit mobile number first.');
    const read = readQr(String(qrText).trim());
    if (read.ok && !read.summary.hasMobileHash) return { data: { result: 'NOT_IN_QR' } };
    return { data: { result: mobileMatch(read, m) } };
  });
}

/** Step 4: possible duplicates across all branches (names outside the user's branch come back as initials). */
export async function findDuplicatesAction(input: DedupeInput): Promise<ActionState<{ candidates: DuplicateCandidate[] }>> {
  return runAction(async () => {
    const user = await requireUser({ permission: 'customers.create', forAction: true });
    return { data: { candidates: await findDuplicateCandidates(getDb(), user.actor, input) } };
  });
}

/**
 * Step 5: save. `payload` is the wizard's JSON (toRegisterPayload); `qrText` (optional) is re-read here, and
 * buildRegisterInput derives every QR-dependent value from that server read (see register-input.ts).
 * A duplicate that appeared since step 4 comes back as `{ duplicates }` so the wizard can show it again.
 * N3: registration holds the CID counter and the audit-chain lock until commit, so the QR photo is converted (decode
 * sandbox) before the transaction and stored (S3) after the commit; a photo failure never undoes the registration.
 */
export async function registerCustomerAction(_p: ActionState, fd: FormData): Promise<ActionState<RegisterResult>> {
  return gatedAction<RegisterResult, { input: ReturnType<typeof buildRegisterInput>; photo: QrPhoto | null }>({
    permission: 'customers.create', idempotency: { form: fd, action: 'customers.register' },
    prepare: async () => {
      const qrText = str(fd, 'qrText').trim();
      const read = qrText ? readQr(qrText) : null;
      const serverQr = read?.ok ? { summary: read.summary, matchMobile: (m: string) => mobileMatch(read, m) } : null;
      const input = buildRegisterInput(json(fd, 'payload'), serverQr);
      // I9: only the photo UIDAI signed (a VERIFIED QR) becomes the customer's photo.
      const qr = verifiedQrForPhoto(input, read);
      return { input, photo: qr ? await prepareQrPhoto(qr) : null };
    },
  }, async (user, db, { prepared, afterCommit }) => {
    try {
      const r = await registerCustomer(db, user.actor, prepared.input);
      if (prepared.photo) afterCommit(qrPhotoTask(user.actor, r.customerId, prepared.photo));
      revalidatePath('/customers');
      return { data: r };
    } catch (e) {
      // Stored by idempotency: ids, CIDs, initials and reasons only (the wizard re-runs the check to show details).
      if (e instanceof DuplicateCustomerError) return { data: { duplicates: toDuplicateNotice(e.candidates) } };
      throw e;
    }
  });
}
