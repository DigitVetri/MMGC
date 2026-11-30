// Stage 2 final review I7 + I9 (decision 30 Nov): verify an existing customer's Aadhaar with a UIDAI-signed Secure QR,
// and keep the photo UIDAI signed as the customer's photo (registration does the same through prepareQrPhoto + storeQrPhoto).
import type { S3Client } from '@aws-sdk/client-s3';
import { z } from 'zod';
import { actionItems, and, customerEvents, customerPhones, customers, eq, inArray, isNull, kycSecrets, sql, type DbOrTx } from '@mmgc/db';
import { NAME_MATCH_THRESHOLD, nameSimilarity } from '@mmgc/domain';
import {
  ValidationError, completeActionItemsByDedupeKey, createActionItem, parseInput, recordAudit, scrubText, type Actor,
} from '@mmgc/platform';
import { DuplicateCustomerError, duplicateGateForCustomer, getCustomerRef, recordCustomerEvent, scrubPhones } from '@mmgc/customers';
import { convertAadhaarPhoto, matchAadhaarMobile, readAadhaarQr, uidaiCertificates, type AadhaarQrDecoded } from './aadhaar-qr';
import { uploadCustomerDocument } from './documents';

/** What does not match between the QR and the record. */
export type AadhaarQrMismatch = 'NAME' | 'DOB' | 'LAST4';

/**
 * Why a signed, matching QR still needs Compliance (N1): NAME_ONLY — nothing but the name could be compared (no DOB and
 * no last 4 on file) and none of the customer's saved numbers matches the QR's mobile hash; POSSIBLE_DUPLICATE — the DOB /
 * last 4 the QR would fill in match another customer (the registration duplicate check).
 */
export type AadhaarQrReviewReason = 'NAME_ONLY' | 'POSSIBLE_DUPLICATE';

export type VerifyAadhaarQrResult =
  /** photoStored is set by the web action: the QR photo was converted and is stored right after the commit (N3). */
  | { status: 'VERIFIED'; photoStored?: boolean }
  /** Nothing changed on the record except "scanned, unverified"; Compliance has an item to confirm (with a reason) or close. */
  | { status: 'NEEDS_REVIEW'; reason: AadhaarQrReviewReason }
  | { status: 'MISMATCH'; mismatches: AadhaarQrMismatch[] }
  /** The QR was read but its signature is not UIDAI's (BAD_SIGNATURE) or no UIDAI certificate is installed. */
  | { status: 'NOT_VERIFIED'; reason: 'BAD_SIGNATURE' | 'NO_CERTIFICATE' }
  | { status: 'UNREADABLE'; reason: 'NOT_SECURE_QR' | 'OLD_XML_QR' | 'CORRUPT' };

/** The Compliance items a QR check can raise for a customer (one open item per kind per customer). */
export const AADHAAR_QR_REVIEW_KINDS = ['customers.aadhaarQrMismatch', 'customers.aadhaarQrNameOnly', 'customers.aadhaarQrPossibleDuplicate'] as const;
export type AadhaarQrReviewKind = (typeof AADHAAR_QR_REVIEW_KINDS)[number];
const reviewKey = (kind: AadhaarQrReviewKind, customerId: string) => `${kind}:${customerId}`;
const mismatchKey = (customerId: string) => reviewKey('customers.aadhaarQrMismatch', customerId);
const REVIEW_KIND: Record<AadhaarQrReviewReason, AadhaarQrReviewKind> = {
  NAME_ONLY: 'customers.aadhaarQrNameOnly', POSSIBLE_DUPLICATE: 'customers.aadhaarQrPossibleDuplicate',
};

const reviewReasonSchema = z.object({
  reason: z.string({ message: 'Say what you checked' }).trim().min(5, 'Say what you checked').max(300, 'Keep the reason under 300 characters')
    .transform((r) => scrubPhones(scrubText(r))),
});

async function closeQrItems(tx: DbOrTx, customerId: string, doneBy: string): Promise<AadhaarQrReviewKind[]> {
  const closed: AadhaarQrReviewKind[] = [];
  for (const kind of AADHAAR_QR_REVIEW_KINDS) {
    if (await completeActionItemsByDedupeKey(tx, reviewKey(kind, customerId), doneBy)) closed.push(kind);
  }
  return closed;
}

/** The open QR-check items for a customer (for the 360's Compliance controls). */
export async function openAadhaarQrReviews(db: DbOrTx, customerId: string): Promise<AadhaarQrReviewKind[]> {
  const rows = await db.select({ kind: actionItems.kind }).from(actionItems).where(and(
    inArray(actionItems.dedupeKey, AADHAAR_QR_REVIEW_KINDS.map((k) => reviewKey(k, customerId))), isNull(actionItems.doneAt),
  ));
  return AADHAAR_QR_REVIEW_KINDS.filter((k) => rows.some((r) => r.kind === k));
}

/** A QR photo converted to JPEG / WebP, ready to store. */
export interface QrPhoto { mime: 'image/jpeg' | 'image/webp'; bytes: Uint8Array }

/**
 * I9 + N3: converts the JPEG 2000 photo of a decoded QR in the decode sandbox (which may queue). Call it BEFORE the
 * action transaction opens, never inside it. The photo is optional: no photo, or one that cannot be converted, is null.
 */
export async function prepareQrPhoto(decoded: Pick<AadhaarQrDecoded, 'photoJp2'>): Promise<QrPhoto | null> {
  if (!decoded.photoJp2) return null;
  try {
    return await convertAadhaarPhoto(decoded.photoJp2);
  } catch {
    return null;
  }
}

/**
 * N3, for "Verify with Aadhaar QR": the converted photo of a QR text, only when its signature is UIDAI's (the decoder
 * then only ever saw bytes UIDAI signed). Stored only if the verification then says VERIFIED (the same QR text).
 */
export async function prepareVerifiedQrPhoto(qrText: string): Promise<QrPhoto | null> {
  const certificates = uidaiCertificates();
  if (certificates.length === 0) return null;
  const read = readAadhaarQr(String(qrText ?? '').trim().slice(0, 20_000), { certificatesPem: certificates });
  return read.ok && read.signature === 'VALID' ? prepareQrPhoto(read.decoded) : null;
}

/**
 * I9: stores a converted photo from a VERIFIED Secure QR as the customer's PHOTO document (source QR, vault/ prefix like
 * every identity image). N3: call it AFTER the action committed, on the pool: it puts the object to S3 first and then
 * writes the document row in its own short transaction, so no lock is held while S3 is slow.
 */
export async function storeQrPhoto(db: DbOrTx, s3: S3Client, actor: Actor, customerId: string, photo: QrPhoto): Promise<void> {
  await uploadCustomerDocument(db, s3, actor, {
    customerId, type: 'PHOTO', source: 'QR',
    file: { bytes: photo.bytes, mime: photo.mime, name: `aadhaar-qr-photo.${photo.mime === 'image/jpeg' ? 'jpg' : 'webp'}` },
  });
}

/**
 * I-1 (final re-check): which identity values on the record were typed in by an edit since the record was last verified
 * from a QR (or since it was created). Such a value can be what the person at the desk just read off the card they
 * present, so it is no second factor for a name match. Edits list 'dob' and 'idLast4' on their EDITED event; the QR
 * verification's own EDITED event (qrStatus VERIFIED) marks the last verification.
 */
async function typedIdentityFields(db: DbOrTx, customerId: string): Promise<{ dob: boolean; last4: boolean }> {
  const edits = await db.select({ at: customerEvents.at, summary: customerEvents.summary }).from(customerEvents)
    .where(and(eq(customerEvents.customerId, customerId), eq(customerEvents.kind, 'EDITED')));
  const summaryOf = (e: { summary: unknown }) => (e.summary ?? {}) as { fields?: unknown; qrStatus?: unknown };
  const lastVerified = Math.max(-Infinity, ...edits.filter((e) => summaryOf(e).qrStatus === 'VERIFIED').map((e) => e.at.getTime()));
  const typed = new Set(edits
    .filter((e) => summaryOf(e).qrStatus !== 'VERIFIED' && e.at.getTime() > lastVerified)
    .flatMap((e) => (Array.isArray(summaryOf(e).fields) ? summaryOf(e).fields as unknown[] : [])));
  return { dob: typed.has('dob'), last4: typed.has('idLast4') || typed.has('aadhaarLast4') };
}

/**
 * I-1: the customer's phone numbers that came with the record — saved in the same transaction as the customer
 * (registration or import: the same created_at) and whose number was never changed since. A number added or changed
 * later could be the one on the card just presented.
 */
async function originalPhones(db: DbOrTx, customer: { id: string; createdAt: Date }): Promise<string[]> {
  const phones = await db.select({ id: customerPhones.id, phone: customerPhones.phone, createdAt: customerPhones.createdAt })
    .from(customerPhones).where(eq(customerPhones.customerId, customer.id));
  const changes = await db.select({ entityId: customerEvents.entityId, summary: customerEvents.summary }).from(customerEvents)
    .where(and(eq(customerEvents.customerId, customer.id), eq(customerEvents.kind, 'PHONE_CHANGED')));
  const renumbered = new Set(changes
    .filter((e) => { const f = (e.summary as { fields?: unknown } | null)?.fields; return Array.isArray(f) && f.includes('phone'); })
    .map((e) => e.entityId));
  return phones.filter((p) => p.createdAt.getTime() === customer.createdAt.getTime() && !renumbered.has(p.id)).map((p) => p.phone);
}

/**
 * The record against a decoded QR, with the registration rules: the name (full name or name on ID) must be similar
 * enough (NAME_MATCH_THRESHOLD, as the documents' name check); the date of birth must equal the QR's (a QR with only a
 * year needs a date in that year on file); the last 4 digits must equal the vault's Aadhaar, else the record's.
 * Empty date of birth / last 4 on file are filled from the QR (as at registration); nothing else is overwritten.
 */
function compare(
  c: { fullName: string; aadhaarName: string | null; dob: string | null; aadhaarLast4: string | null }, vaultLast4: string | null,
  d: AadhaarQrDecoded['data'],
): { mismatches: AadhaarQrMismatch[]; fill: { dob?: string; aadhaarLast4?: string } } {
  const mismatches: AadhaarQrMismatch[] = [];
  const fill: { dob?: string; aadhaarLast4?: string } = {};
  const names = [c.fullName, c.aadhaarName].filter((n): n is string => !!n?.trim());
  if (!names.some((n) => nameSimilarity(n, d.name) >= NAME_MATCH_THRESHOLD)) mismatches.push('NAME');
  if (d.dob) {
    if (c.dob === null) fill.dob = d.dob;
    else if (c.dob !== d.dob) mismatches.push('DOB');
  } else if (d.yearOfBirth === null || c.dob === null || Number(c.dob.slice(0, 4)) !== d.yearOfBirth) {
    mismatches.push('DOB');
  }
  const onFile = vaultLast4 ?? c.aadhaarLast4;
  if (onFile === null) fill.aadhaarLast4 = d.aadhaarLast4;
  else if (onFile !== d.aadhaarLast4) mismatches.push('LAST4');
  return { mismatches, fill };
}

/**
 * I7: "Verify with Aadhaar QR" for an existing customer (customers.edit for the customer's branch). The server reads
 * the QR text itself and needs a UIDAI signature; then the name, DOB and last 4 must match the record (compare).
 * - Match: aadhaar_qr_status VERIFIED (+ scanned at, name on ID, empty DOB / last 4 filled), AADHAAR_UNVERIFIED cleared,
 *   timeline EDITED + RISK_FLAGS_CHANGED, audit customer.aadhaarQrVerified, open QR items closed. The caller stores the
 *   QR photo after its commit (I9 + N3: prepareVerifiedQrPhoto before the transaction, storeQrPhoto after it).
 * - Details differ: stays unverified (status UNVERIFIED, scanned at), audit customer.aadhaarQrMismatch with the field
 *   names, and a Compliance item (closed by a later match).
 * - Not UIDAI-signed: nothing changes; a wrong signature also raises the Compliance item (possible forged QR).
 * - N1 + I-1, a name match alone never verifies: unless a DOB or last 4 that came with the record (not typed in by an edit
 *   since the last QR verification) matched, one of the record's original numbers (saved with it, never renumbered)
 *   must match the QR's mobile hash (UIDAI's rule, matchAadhaarMobile); otherwise NEEDS_REVIEW / NAME_ONLY.
 * - N1, a DOB / last 4 the QR would fill in goes through the registration duplicate check first (same DOB + last 4, or a
 *   similar name + DOB); a hit is NEEDS_REVIEW / POSSIBLE_DUPLICATE (the front desk is not told who).
 * - NEEDS_REVIEW changes nothing but "scanned, unverified" (nothing filled, no photo) and raises a Compliance item.
 *   Compliance confirms by verifying the same QR with `confirmReason` (customers.review, reason audited): name-only is
 *   then accepted, and a possible duplicate is overridden (DUPLICATE_OVERRIDDEN with the reason, as at registration).
 *   A mismatch is never confirmable. Compliance can instead close the item after review (closeAadhaarQrReview).
 * IMPORTED_UNCHECKED is not touched: Compliance clears it after review (clearImportedUnchecked).
 */
export async function verifyCustomerAadhaarQr(
  db: DbOrTx, actor: Actor, customerId: string, qrText: string, opts: { confirmReason?: string } = {},
): Promise<VerifyAadhaarQrResult> {
  const confirming = opts.confirmReason !== undefined;
  const ref = await getCustomerRef(db, actor, customerId, confirming ? 'customers.review' : 'customers.edit');
  const confirmReason = confirming ? parseInput(reviewReasonSchema, { reason: opts.confirmReason }).reason : null;
  const certificates = uidaiCertificates();
  const read = readAadhaarQr(String(qrText ?? '').trim().slice(0, 20_000), { certificatesPem: certificates });
  if (!read.ok) return { status: 'UNREADABLE', reason: read.reason };
  const raiseItem = (tx: DbOrTx) => createActionItem(tx, {
    kind: 'customers.aadhaarQrMismatch', assigneeRole: 'COMPLIANCE', branchId: ref.branchId, entityType: 'customer', entityId: ref.id,
    href: `/customers/${ref.cid}`, params: { cid: ref.cid }, dedupeKey: mismatchKey(ref.id),
  });
  if (read.signature !== 'VALID') {
    const reason = certificates.length === 0 ? 'NO_CERTIFICATE' : 'BAD_SIGNATURE';
    await db.transaction(async (tx) => {
      if (reason === 'BAD_SIGNATURE') await raiseItem(tx);
      await recordAudit(tx, {
        actorStaffId: actor.staffId, action: 'customer.aadhaarQrMismatch', entityType: 'customer', entityId: ref.id,
        after: { cid: ref.cid, signature: reason }, ip: actor.ip,
      });
    });
    return { status: 'NOT_VERIFIED', reason };
  }
  const data = read.decoded.data;
  return db.transaction(async (tx) => {
    const [c] = await tx.select().from(customers).where(eq(customers.id, ref.id)).for('update');
    if (!c) throw new ValidationError('This customer was not found.');
    if (c.aadhaarQrStatus === 'VERIFIED') throw new ValidationError("This customer's Aadhaar is already verified from its QR code.");
    const [vault] = await tx.select({ last4: kycSecrets.last4 }).from(kycSecrets)
      .where(and(eq(kycSecrets.customerId, ref.id), eq(kycSecrets.kind, 'AADHAAR'), isNull(kycSecrets.supersededAt)));
    const { mismatches, fill } = compare(c, vault?.last4 ?? null, data);
    const needsReview = async (reason: AadhaarQrReviewReason, candidateCids?: string[]) => {
      await tx.update(customers).set({ aadhaarQrStatus: 'UNVERIFIED', aadhaarQrScannedAt: sql`now()` }).where(eq(customers.id, ref.id));
      await createActionItem(tx, {
        kind: REVIEW_KIND[reason], assigneeRole: 'COMPLIANCE', branchId: ref.branchId, entityType: 'customer', entityId: ref.id,
        href: `/customers/${ref.cid}`, params: candidateCids ? { cid: ref.cid, candidates: candidateCids.join(', ') } : { cid: ref.cid },
        dedupeKey: reviewKey(REVIEW_KIND[reason], ref.id),
      });
      await recordAudit(tx, {
        actorStaffId: actor.staffId, action: 'customer.aadhaarQrNeedsReview', entityType: 'customer', entityId: ref.id,
        after: candidateCids ? { cid: ref.cid, reason, candidateCids } : { cid: ref.cid, reason }, ip: actor.ip,
      });
      return { status: 'NEEDS_REVIEW', reason } as const;
    };
    if (mismatches.length) {
      await tx.update(customers).set({ aadhaarQrStatus: 'UNVERIFIED', aadhaarQrScannedAt: sql`now()` }).where(eq(customers.id, ref.id));
      await raiseItem(tx);
      await recordAudit(tx, {
        actorStaffId: actor.staffId, action: 'customer.aadhaarQrMismatch', entityType: 'customer', entityId: ref.id,
        after: { cid: ref.cid, mismatches }, ip: actor.ip,
      });
      return { status: 'MISMATCH', mismatches } as const;
    }
    // N1 + I-1: a name match needs a second factor that came with the record: a DOB or last 4 on file that no edit typed in
    // since the last QR verification, or else one of the record's original numbers matching the QR's mobile hash.
    // Otherwise Compliance confirms (an open item then stays open: nothing here closes it).
    if (!confirming) {
      const typed = await typedIdentityFields(tx, ref.id);
      const dobFactor = c.dob !== null && !typed.dob;
      const last4Factor = (vault?.last4 ?? c.aadhaarLast4) !== null && !typed.last4;
      if (!dobFactor && !last4Factor) {
        const phones = await originalPhones(tx, c);
        if (!phones.some((phone) => matchAadhaarMobile(phone, read.decoded) === 'MATCH')) return needsReview('NAME_ONLY');
      }
    }
    // N1: what the QR fills in goes through the registration duplicate check first.
    let overridden: string[] = [];
    if (fill.dob !== undefined || fill.aadhaarLast4 !== undefined) {
      const identity = { fullName: c.fullName, dob: fill.dob ?? c.dob, aadhaarLast4: fill.aadhaarLast4 ?? vault?.last4 ?? c.aadhaarLast4 };
      let candidates: string[] = [];
      try {
        await duplicateGateForCustomer(tx, actor, ref.id, { identity }, null);
      } catch (e) {
        if (!(e instanceof DuplicateCustomerError)) throw e;
        candidates = e.candidates.map((d) => d.customerId);
        if (!confirming) return needsReview('POSSIBLE_DUPLICATE', e.candidates.map((d) => d.cid));
      }
      if (candidates.length) {
        // Compliance confirmed with a reason: the override path registration uses (flag, reason, timeline).
        overridden = (await duplicateGateForCustomer(tx, actor, ref.id, { identity }, { reason: confirmReason!, candidateIds: candidates }))
          .map((d) => d.cid);
      }
    }
    const [{ riskFlags: currentFlags } = c] = await tx.select({ riskFlags: customers.riskFlags }).from(customers).where(eq(customers.id, ref.id));
    const flags = currentFlags.filter((f) => f !== 'AADHAAR_UNVERIFIED');
    await tx.update(customers).set({
      aadhaarQrStatus: 'VERIFIED', aadhaarQrScannedAt: sql`now()`, aadhaarName: data.name, riskFlags: flags,
      ...fill, version: sql`${customers.version} + 1`,
    }).where(eq(customers.id, ref.id));
    const filled = Object.keys(fill);
    await recordCustomerEvent(tx, {
      customerId: ref.id, kind: 'EDITED', actorStaffId: actor.staffId, entityType: 'customer', entityId: ref.id,
      summary: { fields: ['aadhaarQrStatus', 'aadhaarName', ...filled], qrStatus: 'VERIFIED' },
    });
    if (flags.length !== currentFlags.length) {
      await recordCustomerEvent(tx, {
        customerId: ref.id, kind: 'RISK_FLAGS_CHANGED', actorStaffId: actor.staffId, entityType: 'customer', entityId: ref.id,
        summary: { removed: ['AADHAAR_UNVERIFIED'], reason: 'Aadhaar QR verified' },
      });
    }
    await closeQrItems(tx, ref.id, actor.staffId);
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'customer.aadhaarQrVerified', entityType: 'customer', entityId: ref.id,
      before: { qrStatus: c.aadhaarQrStatus, riskFlags: c.riskFlags },
      after: {
        cid: ref.cid, qrStatus: 'VERIFIED', idLast4: fill.aadhaarLast4 ?? vault?.last4 ?? c.aadhaarLast4, filled,
        ...(confirming ? { confirmedByCompliance: true, duplicateCids: overridden } : {}),
      },
      reason: confirmReason ?? undefined, ip: actor.ip,
    });
    return { status: 'VERIFIED' } as const;
  });
}

/**
 * m11: Compliance (customers.review) closes the open QR-check items for a customer after reviewing them, with a reason
 * (audited customer.aadhaarQrReviewClosed). The customer stays as it is (still unverified): only a verified QR clears
 * AADHAAR_UNVERIFIED. Returns how many items were closed; ValidationError when none is open.
 */
export async function closeAadhaarQrReview(db: DbOrTx, actor: Actor, customerId: string, input: { reason: string }): Promise<number> {
  const ref = await getCustomerRef(db, actor, customerId, 'customers.review');
  const { reason } = parseInput(reviewReasonSchema, input);
  return db.transaction(async (tx) => {
    const kinds = await closeQrItems(tx, ref.id, actor.staffId);
    if (kinds.length === 0) throw new ValidationError('There is no open Aadhaar QR check for this customer.');
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'customer.aadhaarQrReviewClosed', entityType: 'customer', entityId: ref.id,
      after: { cid: ref.cid, kinds }, reason, ip: actor.ip,
    });
    return kinds.length;
  });
}
