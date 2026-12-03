// Stage 7 · A — an IPM member's files (KYC, signed agreement, bank-account proof): stored under ipm-members/<memberId>/
// (type sniffed, photo metadata stripped), served only through the app to people with ipm.view in the member's branch.
import { randomUUID } from 'node:crypto';
import { and, eq, ipmMemberAccounts, ipmMemberStatements, ipmMembers, pledgeInterestPayments, pledgeNotices, pledgeOpenings, pledgeRenewals, pledges, type DbOrTx } from '@mmgc/db';
import { stripPhotoMetadata } from '@mmgc/lending';
import { NotFoundError, ValidationError, assertCan, can, filesBucket, putObject, sniffDocumentMime, type Actor } from '@mmgc/platform';
import { z } from 'zod';
import { IPM_FILE_KEY } from './ipm-members';
import { PLEDGE_FILE_KEY } from './pledges';

type S3Client = Parameters<typeof putObject>[0];
export const IPM_FILE_MAX_BYTES = 10 * 1024 * 1024;
const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'application/pdf': 'pdf' } as const;
const MIME = Object.fromEntries(Object.entries(EXT).map(([m, e]) => [e, m])) as Record<string, string>;
const NOT_ALLOWED = 'Upload a JPEG, PNG, WebP photo or a PDF of at most 10 MB.';

/** ipm.manage — stores one file of a member and returns its key (the form then saves it with the member). */
export async function storeIpmMemberFile(db: DbOrTx, s3: S3Client, actor: Actor, input: { memberId: string; file: { bytes: Uint8Array } }): Promise<{ fileKey: string }> {
  assertCan(actor, 'ipm.manage');
  if (!z.uuid().safeParse(input.memberId).success) throw new NotFoundError('This IPM member was not found.');
  const [m] = await db.select({ branchId: ipmMembers.branchId }).from(ipmMembers).where(eq(ipmMembers.id, input.memberId));
  if (!m || !can(actor, 'ipm.manage', { branchId: m.branchId })) throw new NotFoundError('This IPM member was not found.');
  const { bytes } = input.file;
  if (bytes.byteLength === 0 || bytes.byteLength > IPM_FILE_MAX_BYTES) throw new ValidationError(NOT_ALLOWED, { file: NOT_ALLOWED });
  const mime = sniffDocumentMime(bytes);
  if (!mime) throw new ValidationError(NOT_ALLOWED, { file: NOT_ALLOWED });
  const clean = mime === 'application/pdf' ? bytes : stripPhotoMetadata(bytes, mime);
  const fileKey = `ipm-members/${input.memberId}/${randomUUID()}.${EXT[mime]}`;
  await putObject(s3, filesBucket(), fileKey, clean, mime);
  return { fileKey };
}

export type IpmFileRef = { memberId: string; kind: 'kyc'; n: number } | { memberId: string; kind: 'agreement' } | { memberId: string; kind: 'account'; accountId: string }
  | { memberId: string; kind: 'statement'; statementId: string };

/** ipm.view — where one of a member's files is (NotFound outside the actor's branch scope). */
export async function locateIpmMemberFile(db: DbOrTx, actor: Actor, ref: IpmFileRef): Promise<{ s3Key: string; mime: string; fileName: string }> {
  assertCan(actor, 'ipm.view');
  if (!z.uuid().safeParse(ref.memberId).success) throw new NotFoundError('This file was not found.');
  const [m] = await db.select().from(ipmMembers).where(eq(ipmMembers.id, ref.memberId));
  if (!m || !can(actor, 'ipm.view', { branchId: m.branchId })) throw new NotFoundError('This file was not found.');
  let key: string | null = null;
  if (ref.kind === 'kyc') key = m.kycFileKeys[ref.n - 1] ?? null;
  else if (ref.kind === 'agreement') key = m.agreementFileKey;
  else if (ref.kind === 'statement') {
    // B2d: the member's signed copy of a statement.
    if (z.uuid().safeParse(ref.statementId).success) {
      const [st] = await db.select({ key: ipmMemberStatements.signedFileKey, memberId: ipmMemberStatements.memberId }).from(ipmMemberStatements).where(eq(ipmMemberStatements.id, ref.statementId));
      key = st?.memberId === m.id ? st.key : null;
    }
  } else if (z.uuid().safeParse(ref.accountId).success) {
    const [a] = await db.select({ key: ipmMemberAccounts.proofFileKey, memberId: ipmMemberAccounts.memberId }).from(ipmMemberAccounts).where(eq(ipmMemberAccounts.id, ref.accountId));
    key = a?.memberId === m.id ? a.key : null;
  }
  if (!key || !IPM_FILE_KEY.test(key)) throw new NotFoundError('This file was not found.');
  const ext = key.slice(key.lastIndexOf('.') + 1);
  return { s3Key: key, mime: MIME[ext] ?? 'application/octet-stream', fileName: `${m.ref}-${ref.kind}.${ext}` };
}

// ---------------------------------------------------------------- Stage 7 · B: a pledge's receipt and release slip

/** pledges.manage or pledges.money — stores a photo / PDF of a pledge (institution receipt, release slip) and returns its key. */
export async function storePledgeFile(db: DbOrTx, s3: S3Client, actor: Actor, input: { pledgeId: string; file: { bytes: Uint8Array }; opening?: boolean }): Promise<{ fileKey: string }> {
  if (!can(actor, 'pledges.manage') && !can(actor, 'pledges.money')) assertCan(actor, 'pledges.manage');
  if (!z.uuid().safeParse(input.pledgeId).success) throw new NotFoundError('This pledge was not found.');
  if (input.opening) {
    // B2b: the statement of an opening pledge not listed yet, stored under the id the listing (and the pledge) will get.
    assertCan(actor, 'pledges.manage');
    const [o] = await db.select({ id: pledgeOpenings.id }).from(pledgeOpenings).where(eq(pledgeOpenings.id, input.pledgeId));
    const [taken] = await db.select({ id: pledges.id }).from(pledges).where(eq(pledges.id, input.pledgeId));
    if (o || taken) throw new NotFoundError('This pledge was not found.');
  } else {
    const [p] = await db.select({ branchId: pledges.branchId }).from(pledges).where(eq(pledges.id, input.pledgeId));
    if (!p || !(can(actor, 'pledges.manage', { branchId: p.branchId }) || can(actor, 'pledges.money', { branchId: p.branchId }))) throw new NotFoundError('This pledge was not found.');
  }
  const { bytes } = input.file;
  if (bytes.byteLength === 0 || bytes.byteLength > IPM_FILE_MAX_BYTES) throw new ValidationError(NOT_ALLOWED, { file: NOT_ALLOWED });
  const mime = sniffDocumentMime(bytes);
  if (!mime) throw new ValidationError(NOT_ALLOWED, { file: NOT_ALLOWED });
  const clean = mime === 'application/pdf' ? bytes : stripPhotoMetadata(bytes, mime);
  const fileKey = `pledges/${input.pledgeId}/${randomUUID()}.${EXT[mime]}`;
  await putObject(s3, filesBucket(), fileKey, clean, mime);
  return { fileKey };
}

/**
 * pledges.view — where a pledge's receipt or release slip is, or (B2, with `itemId`) a renewal receipt, an interest
 * payment slip or an institution's notice of this pledge (NotFound outside the actor's branch scope).
 */
export async function locatePledgeFile(db: DbOrTx, actor: Actor, ref: { pledgeId: string; kind: 'receipt' | 'slip' | 'renewal' | 'interest' | 'notice'; itemId?: string }): Promise<{ s3Key: string; mime: string; fileName: string }> {
  assertCan(actor, 'pledges.view');
  if (!z.uuid().safeParse(ref.pledgeId).success) throw new NotFoundError('This file was not found.');
  const [p] = await db.select().from(pledges).where(eq(pledges.id, ref.pledgeId));
  if (!p || !can(actor, 'pledges.view', { branchId: p.branchId })) throw new NotFoundError('This file was not found.');
  const itemOf = async (): Promise<string | null> => {
    if (!z.uuid().safeParse(ref.itemId).success) return null;
    const id = ref.itemId!;
    const row = ref.kind === 'renewal' ? (await db.select({ k: pledgeRenewals.receiptFileKey }).from(pledgeRenewals).where(and(eq(pledgeRenewals.id, id), eq(pledgeRenewals.pledgeId, p.id))))[0]
      : ref.kind === 'interest' ? (await db.select({ k: pledgeInterestPayments.slipFileKey }).from(pledgeInterestPayments).where(and(eq(pledgeInterestPayments.id, id), eq(pledgeInterestPayments.pledgeId, p.id))))[0]
      : (await db.select({ k: pledgeNotices.photoFileKey }).from(pledgeNotices).where(and(eq(pledgeNotices.id, id), eq(pledgeNotices.pledgeId, p.id))))[0];
    return row?.k ?? null;
  };
  const key = ref.kind === 'receipt' ? p.receiptFileKey : ref.kind === 'slip' ? p.releaseSlipFileKey : await itemOf();
  if (!key || !PLEDGE_FILE_KEY.test(key)) throw new NotFoundError('This file was not found.');
  const ext = key.slice(key.lastIndexOf('.') + 1);
  return { s3Key: key, mime: MIME[ext] ?? 'application/octet-stream', fileName: `${p.ref}-${ref.kind}.${ext}` };
}

/** pledges.view — the institution's statement of an opening pledge (B2b), before and after its sign-off. */
export async function locatePledgeOpeningFile(db: DbOrTx, actor: Actor, openingId: string): Promise<{ s3Key: string; mime: string; fileName: string }> {
  assertCan(actor, 'pledges.view');
  if (!z.uuid().safeParse(openingId).success) throw new NotFoundError('This file was not found.');
  const [o] = await db.select({ key: pledgeOpenings.statementFileKey, branchId: pledgeOpenings.branchId, no: pledgeOpenings.institutionPledgeNo }).from(pledgeOpenings).where(eq(pledgeOpenings.id, openingId));
  if (!o || !can(actor, 'pledges.view', { branchId: o.branchId }) || !PLEDGE_FILE_KEY.test(o.key)) throw new NotFoundError('This file was not found.');
  const ext = o.key.slice(o.key.lastIndexOf('.') + 1);
  return { s3Key: o.key, mime: MIME[ext] ?? 'application/octet-stream', fileName: `opening-pledge-statement.${ext}` };
}
