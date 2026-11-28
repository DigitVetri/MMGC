'use server';
import { revalidatePath } from 'next/cache';
import { findDuplicateCandidates, registerCustomer, type DedupeInput, type DuplicateCandidate } from '@mmgc/customers';
import { normalizeMobile, type MobileMatchResult } from '@mmgc/domain';
import { ValidationError } from '@mmgc/platform';
import type { ActionState } from '@/lib/action-state';
import { gatedAction, json, runAction, str } from '@/server/action';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { mobileMatch, qrOutcome, readQr, type QrReadFailure } from './qr';
import type { QrSummary } from './wizard-model';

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
 * Step 5: save. `payload` is the wizard's JSON (toRegisterPayload); `qrText` (optional) is re-read here so the QR
 * status, Aadhaar last 4 / name and each phone's Aadhaar match come from the server, not from the form.
 */
export async function registerCustomerAction(_p: ActionState, fd: FormData): Promise<ActionState<{ customerId: string; cid: string }>> {
  return gatedAction({ permission: 'customers.create', idempotency: { form: fd, action: 'customers.register' } }, async (user) => {
    const payload = json(fd, 'payload');
    if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
      throw new ValidationError('The form could not be read. Reload the page and try again.');
    }
    const input = { ...(payload as Record<string, unknown>) };
    delete input.aadhaarQr;
    const qrText = str(fd, 'qrText').trim();
    if (qrText) {
      const read = readQr(qrText);
      const outcome = qrOutcome(read);
      if (read.ok && outcome) {
        input.aadhaarQr = outcome;
        input.aadhaarLast4 = read.summary.aadhaarLast4;
        input.aadhaarName = read.summary.name;
        if (Array.isArray(input.phones)) {
          input.phones = input.phones.map((p: unknown) => {
            const phone = typeof p === 'object' && p !== null ? (p as Record<string, unknown>) : {};
            const m = normalizeMobile(String(phone.phone ?? ''));
            return { ...phone, aadhaarMatch: m ? (read.summary.hasMobileHash ? mobileMatch(read, m) : 'NOT_IN_QR') : 'UNCHECKED' };
          });
        }
      }
    } else if (Array.isArray(input.phones)) {
      input.phones = input.phones.map((p: unknown) => ({ ...(p as object), aadhaarMatch: 'UNCHECKED' }));
    }
    const r = await registerCustomer(getDb(), user.actor, input);
    revalidatePath('/customers');
    return { data: r };
  });
}
