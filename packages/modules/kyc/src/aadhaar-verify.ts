// Stage 2 final review I7 + I9 (decision 30 Nov): verify an existing customer's Aadhaar with a UIDAI-signed Secure QR,
// and keep the photo UIDAI signed as the customer's photo (registration does the same through storeVerifiedQrPhoto).
import type { S3Client } from '@aws-sdk/client-s3';
import { and, customers, eq, isNull, kycSecrets, sql, type DbOrTx } from '@mmgc/db';
import { NAME_MATCH_THRESHOLD, nameSimilarity } from '@mmgc/domain';
import { ValidationError, completeActionItemsByDedupeKey, createActionItem, recordAudit, type Actor } from '@mmgc/platform';
import { getCustomerRef, recordCustomerEvent } from '@mmgc/customers';
import { convertAadhaarPhoto, readAadhaarQr, uidaiCertificates, type AadhaarQrDecoded } from './aadhaar-qr';
import { uploadCustomerDocument } from './documents';

/** What does not match between the QR and the record. */
export type AadhaarQrMismatch = 'NAME' | 'DOB' | 'LAST4';

export type VerifyAadhaarQrResult =
  | { status: 'VERIFIED'; photoStored: boolean }
  | { status: 'MISMATCH'; mismatches: AadhaarQrMismatch[] }
  /** The QR was read but its signature is not UIDAI's (BAD_SIGNATURE) or no UIDAI certificate is installed. */
  | { status: 'NOT_VERIFIED'; reason: 'BAD_SIGNATURE' | 'NO_CERTIFICATE' }
  | { status: 'UNREADABLE'; reason: 'NOT_SECURE_QR' | 'OLD_XML_QR' | 'CORRUPT' };

const mismatchKey = (customerId: string) => `customers.aadhaarQrMismatch:${customerId}`;

/**
 * I9: stores the photo from a VERIFIED Secure QR as the customer's PHOTO document (source QR, vault/ prefix like every
 * identity image). Only call it for a QR whose signature is UIDAI's and whose details matched the record: the decoder
 * only ever sees bytes UIDAI signed. The photo is optional, so a photo that cannot be converted returns false.
 */
export async function storeVerifiedQrPhoto(
  db: DbOrTx, s3: S3Client, actor: Actor, customerId: string, decoded: Pick<AadhaarQrDecoded, 'photoJp2'>,
): Promise<boolean> {
  if (!decoded.photoJp2) return false;
  let photo: { mime: 'image/jpeg' | 'image/webp'; bytes: Uint8Array };
  try {
    photo = await convertAadhaarPhoto(decoded.photoJp2);
  } catch {
    return false;
  }
  await uploadCustomerDocument(db, s3, actor, {
    customerId, type: 'PHOTO', source: 'QR',
    file: { bytes: photo.bytes, mime: photo.mime, name: `aadhaar-qr-photo.${photo.mime === 'image/jpeg' ? 'jpg' : 'webp'}` },
  });
  return true;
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
 *   timeline EDITED + RISK_FLAGS_CHANGED, audit customer.aadhaarQrVerified, an open mismatch item closed, and the QR
 *   photo stored as the customer's photo (I9).
 * - Details differ: stays unverified (status UNVERIFIED, scanned at), audit customer.aadhaarQrMismatch with the field
 *   names, and a Compliance item (closed by a later match).
 * - Not UIDAI-signed: nothing changes; a wrong signature also raises the Compliance item (possible forged QR).
 * IMPORTED_UNCHECKED is not touched: Compliance clears it after review (clearImportedUnchecked).
 */
export async function verifyCustomerAadhaarQr(
  db: DbOrTx, s3: S3Client, actor: Actor, customerId: string, qrText: string,
): Promise<VerifyAadhaarQrResult> {
  const ref = await getCustomerRef(db, actor, customerId, 'customers.edit');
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
    if (mismatches.length) {
      await tx.update(customers).set({ aadhaarQrStatus: 'UNVERIFIED', aadhaarQrScannedAt: sql`now()` }).where(eq(customers.id, ref.id));
      await raiseItem(tx);
      await recordAudit(tx, {
        actorStaffId: actor.staffId, action: 'customer.aadhaarQrMismatch', entityType: 'customer', entityId: ref.id,
        after: { cid: ref.cid, mismatches }, ip: actor.ip,
      });
      return { status: 'MISMATCH', mismatches } as const;
    }
    const flags = c.riskFlags.filter((f) => f !== 'AADHAAR_UNVERIFIED');
    await tx.update(customers).set({
      aadhaarQrStatus: 'VERIFIED', aadhaarQrScannedAt: sql`now()`, aadhaarName: data.name, riskFlags: flags,
      ...fill, version: sql`${customers.version} + 1`,
    }).where(eq(customers.id, ref.id));
    const filled = Object.keys(fill);
    await recordCustomerEvent(tx, {
      customerId: ref.id, kind: 'EDITED', actorStaffId: actor.staffId, entityType: 'customer', entityId: ref.id,
      summary: { fields: ['aadhaarQrStatus', 'aadhaarName', ...filled], qrStatus: 'VERIFIED' },
    });
    if (flags.length !== c.riskFlags.length) {
      await recordCustomerEvent(tx, {
        customerId: ref.id, kind: 'RISK_FLAGS_CHANGED', actorStaffId: actor.staffId, entityType: 'customer', entityId: ref.id,
        summary: { removed: ['AADHAAR_UNVERIFIED'], reason: 'Aadhaar QR verified' },
      });
    }
    await completeActionItemsByDedupeKey(tx, mismatchKey(ref.id), actor.staffId);
    const photoStored = await storeVerifiedQrPhoto(tx, s3, actor, ref.id, read.decoded);
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'customer.aadhaarQrVerified', entityType: 'customer', entityId: ref.id,
      before: { qrStatus: c.aadhaarQrStatus, riskFlags: c.riskFlags },
      after: { cid: ref.cid, qrStatus: 'VERIFIED', idLast4: fill.aadhaarLast4 ?? vault?.last4 ?? c.aadhaarLast4, filled, photoStored },
      ip: actor.ip,
    });
    return { status: 'VERIFIED', photoStored } as const;
  });
}
