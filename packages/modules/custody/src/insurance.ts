// Owner: Stage 4 track D (insurance policies). Replace the bodies, keep the signatures.
// PDF §9.4 "insurance check": the MD enters the policies (insurer, cover, scope: lockers / counters, or gold in
// transit; validity). A policy never changes: an edit is a new row + the replaced one withdrawn in the same transaction
// (insurance_policies_guard). The policy document goes into the vault through /custody/insurance/upload and is served
// only by vaultPhotoResponse (getCustodyFile → policyFileLocation). Lock: one policy row (FOR UPDATE) — it is outside
// the custody lock chain (no lot, loan or hand-over is locked here); the audit row is last.
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  and, asc, branches, custodyLocations, desc, eq, inArray, insurancePolicies, isNull, or, sql, type DbOrTx,
} from '@mmgc/db';
import { savePolicyInputSchema, withdrawPolicyInputSchema } from '@mmgc/domain';
import { checkPhotoSize, safeFileName, stripPhotoMetadata } from '@mmgc/lending';
import {
  ConflictError, NotFoundError, ValidationError, assertCan, branchScope, deleteObjects, filesBucket, parseInput, putObject, recordAudit,
  sniffDocumentMime, type Actor,
} from '@mmgc/platform';
import type { CustodyFileLocation, PolicyRow } from './types';

type S3 = Parameters<typeof putObject>[0];

/** The policy document: a PDF or a photo of it. */
export const POLICY_FILE_EXT: Record<string, string> = { 'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const EXT_MIME: Record<string, string> = Object.fromEntries(Object.entries(POLICY_FILE_EXT).map(([m, e]) => [e, m]));
export const POLICY_FILE_MAX_BYTES = 10 * 1024 * 1024;

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const isId = (v: string) => new RegExp(`^${UUID}$`).test(v);

/** 'vault/insurance-policies/<policyId>/<fileId>.<ext>'. */
export function policyFileS3Key(policyId: string, fileId: string, mime: string): string {
  const ext = POLICY_FILE_EXT[mime];
  if (!ext || !isId(policyId) || !isId(fileId)) throw new RangeError('A policy file key is built from ids and a known type');
  return `vault/insurance-policies/${policyId}/${fileId}.${ext}`;
}

/** Exactly a key policyFileS3Key makes for this policy (never a prefix check — security m2). */
export const isPolicyFileKey = (policyId: string, key: string): boolean =>
  isId(policyId) && new RegExp(`^vault/insurance-policies/${policyId}/${UUID}\\.(pdf|jpg|png|webp)$`).test(key);

const notFound = () => new NotFoundError('This insurance policy was not found.');

/** The counters / lockers named by a LOCATIONS policy: they exist, are not institutions, and sit in the policy's branch. */
async function checkLocations(db: DbOrTx, branchId: string | null, ids: readonly string[]): Promise<void> {
  if (new Set(ids).size !== ids.length) throw new ValidationError('Choose each locker once.', { locationIds: 'Choose each locker once' });
  const rows = await db.select({ id: custodyLocations.id, branchId: custodyLocations.branchId, kind: custodyLocations.kind, active: custodyLocations.active })
    .from(custodyLocations).where(inArray(custodyLocations.id, [...ids]));
  const bad = 'Choose counters or lockers from the list.';
  if (rows.length !== ids.length || rows.some((r) => r.kind === 'INSTITUTION' || !r.active)) throw new ValidationError(bad, { locationIds: bad });
  if (branchId && rows.some((r) => r.branchId !== branchId)) {
    throw new ValidationError('Every locker must be in the branch the policy is for.', { locationIds: 'Choose lockers of that branch' });
  }
}

/** insurance.manage — a new policy (savePolicyInputSchema; an edit withdraws the replaced one in the same transaction). Audited. */
export async function savePolicy(db: DbOrTx, actor: Actor, input: unknown): Promise<{ policyId: string }> {
  assertCan(actor, 'insurance.manage');
  const v = parseInput(savePolicyInputSchema, input);
  return db.transaction(async (tx) => {
    if (v.branchId) {
      const [b] = await tx.select({ id: branches.id }).from(branches).where(eq(branches.id, v.branchId));
      if (!b) throw new ValidationError('Choose a branch from the list.', { branchId: 'Choose a branch from the list' });
    }
    if (v.scope === 'LOCATIONS') await checkLocations(tx, v.branchId, v.locationIds!);
    let replaced: { id: string; policyNo: string; fileKey: string | null } | null = null;
    if (v.replacesPolicyId) {
      const [p] = await tx.select({ id: insurancePolicies.id, status: insurancePolicies.status, policyNo: insurancePolicies.policyNo, fileKey: insurancePolicies.fileKey })
        .from(insurancePolicies).where(eq(insurancePolicies.id, v.replacesPolicyId)).for('update');
      if (!p) throw notFound();
      if (p.status !== 'ACTIVE') throw new ConflictError('This policy was already withdrawn or replaced. Reload the page.');
      replaced = p;
    }
    // The document comes through the upload route; an edit may only keep the replaced policy's own document.
    if (v.fileKey !== null && v.fileKey !== replaced?.fileKey) {
      throw new ValidationError('Upload the policy document after saving the policy.', { fileKey: 'Upload the document again' });
    }
    const [row] = await tx.insert(insurancePolicies).values({
      insurer: v.insurer, policyNo: v.policyNo, coverPaise: BigInt(v.coverPaise), scope: v.scope, branchId: v.branchId,
      locationIds: v.scope === 'LOCATIONS' ? [...v.locationIds!] : null, validFrom: v.validFrom, validTo: v.validTo, fileKey: v.fileKey,
      replacesPolicyId: replaced?.id ?? null, createdBy: actor.staffId,
    }).returning({ id: insurancePolicies.id });
    if (replaced) {
      await tx.update(insurancePolicies).set({
        status: 'WITHDRAWN', withdrawnBy: actor.staffId, withdrawnAt: sql`now()`, withdrawReason: `Replaced by a corrected policy ${v.policyNo}`,
        version: sql`${insurancePolicies.version} + 1`,
      }).where(eq(insurancePolicies.id, replaced.id));
    }
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'insurance.policy_saved', entityType: 'insurance_policy', entityId: row!.id,
      after: {
        insurer: v.insurer, policyNo: v.policyNo, coverPaise: v.coverPaise, scope: v.scope, branchId: v.branchId, locationIds: v.locationIds,
        validFrom: v.validFrom, validTo: v.validTo, replacesPolicyId: replaced?.id ?? null, hasFile: v.fileKey !== null,
      },
      ip: actor.ip,
    });
    return { policyId: row!.id };
  });
}

/** insurance.manage — withdraw with a reason (withdrawPolicyInputSchema), once. Audited. */
export async function withdrawPolicy(db: DbOrTx, actor: Actor, input: unknown): Promise<void> {
  assertCan(actor, 'insurance.manage');
  const v = parseInput(withdrawPolicyInputSchema, input);
  await db.transaction(async (tx) => {
    const [p] = await tx.select({ id: insurancePolicies.id, status: insurancePolicies.status, policyNo: insurancePolicies.policyNo })
      .from(insurancePolicies).where(eq(insurancePolicies.id, v.policyId)).for('update');
    if (!p) throw notFound();
    if (p.status !== 'ACTIVE') throw new ConflictError('This policy was already withdrawn. Reload the page.');
    await tx.update(insurancePolicies).set({
      status: 'WITHDRAWN', withdrawnBy: actor.staffId, withdrawnAt: sql`now()`, withdrawReason: v.reason, version: sql`${insurancePolicies.version} + 1`,
    }).where(eq(insurancePolicies.id, p.id));
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'insurance.policy_withdrawn', entityType: 'insurance_policy', entityId: p.id,
      before: { status: 'ACTIVE' }, after: { status: 'WITHDRAWN', policyNo: p.policyNo }, reason: v.reason, ip: actor.ip,
    });
  });
}

/** The policies a viewer may see: all-branch roles every policy; a branch-limited one the all-branch and own-branch ones. */
const policyScope = (actor: Actor) => {
  const scope = branchScope(actor, 'insurance.view');
  return scope ? or(isNull(insurancePolicies.branchId), eq(insurancePolicies.branchId, scope)) : undefined;
};

/** insurance.view — every policy, active first. */
export async function listPolicies(db: DbOrTx, actor: Actor): Promise<PolicyRow[]> {
  assertCan(actor, 'insurance.view');
  const rows = await db.select().from(insurancePolicies).where(policyScope(actor))
    .orderBy(sql`CASE WHEN ${insurancePolicies.status} = 'ACTIVE' THEN 0 ELSE 1 END`, desc(insurancePolicies.validTo), desc(insurancePolicies.createdAt), asc(insurancePolicies.id));
  return rows.map((r) => ({
    id: r.id, insurer: r.insurer, policyNo: r.policyNo, coverPaise: r.coverPaise, scope: r.scope, branchId: r.branchId, locationIds: r.locationIds,
    validFrom: r.validFrom, validTo: r.validTo, status: r.status, hasFile: r.fileKey !== null,
  }));
}

/** insurance.manage — route /custody/insurance/upload: the policy document (PDF / image, ≤ 10 MB, sniffed) into the vault. */
export async function uploadPolicyFile(
  db: DbOrTx, s3: S3, actor: Actor, input: { policyId: string; file: { bytes: Uint8Array; mime: string } },
): Promise<{ key: string }> {
  assertCan(actor, 'insurance.manage');
  if (!z.uuid().safeParse(input.policyId).success) throw notFound();
  const allowed = 'Upload the policy as a PDF, or a JPEG, PNG or WebP photo.';
  if (input.file.bytes.byteLength === 0 || input.file.bytes.byteLength > POLICY_FILE_MAX_BYTES) {
    throw new ValidationError('The policy document must be at most 10 MB.', { file: 'At most 10 MB' });
  }
  const mime = sniffDocumentMime(input.file.bytes);
  if (!mime || !POLICY_FILE_EXT[mime]) throw new ValidationError(allowed, { file: allowed });
  if (mime !== 'application/pdf' && checkPhotoSize(input.file.bytes, mime) !== 'ok') {
    throw new ValidationError('This photo cannot be used (unreadable or too large). Take it again or upload the PDF.', { file: 'Take it again' });
  }
  const [p] = await db.select({ id: insurancePolicies.id, status: insurancePolicies.status, fileKey: insurancePolicies.fileKey })
    .from(insurancePolicies).where(eq(insurancePolicies.id, input.policyId));
  if (!p) throw notFound();
  const once = 'This policy already has its document. To change it, withdraw the policy and save a new one.';
  if (p.status !== 'ACTIVE') throw new ConflictError('This policy was withdrawn. Upload the document to the policy that replaced it.');
  if (p.fileKey !== null) throw new ConflictError(once);
  const key = policyFileS3Key(p.id, randomUUID(), mime);
  // Storage first (I6), before any row lock or audit row; a photo keeps no camera metadata (a PDF is kept as uploaded).
  await putObject(s3, filesBucket(), key, mime === 'application/pdf' ? input.file.bytes : stripPhotoMetadata(input.file.bytes, mime), mime);
  try {
    await db.transaction(async (tx) => {
      const set = await tx.update(insurancePolicies).set({ fileKey: key, version: sql`${insurancePolicies.version} + 1` })
        .where(and(eq(insurancePolicies.id, p.id), eq(insurancePolicies.status, 'ACTIVE'), isNull(insurancePolicies.fileKey)))
        .returning({ id: insurancePolicies.id });
      if (set.length === 0) throw new ConflictError(once);
      await recordAudit(tx, {
        actorStaffId: actor.staffId, action: 'insurance.policy_file_uploaded', entityType: 'insurance_policy', entityId: p.id,
        after: { key, mime, sizeBytes: input.file.bytes.byteLength }, ip: actor.ip,
      });
    });
  } catch (e) {
    await deleteObjects(s3, filesBucket(), [key]).catch(() => {
      console.error('[insurance] orphan policy file could not be removed', { policyId: p.id });
    });
    throw e;
  }
  return { key };
}

/** How far back an edited policy's document is looked for (an edit chain longer than this is not followed). */
const MAX_EDIT_CHAIN = 100;

/**
 * Whether `key` is the document of this policy: its own exact key, or — an edit keeps the replaced policy's document
 * (savePolicy) — the exact key of an ancestor reached through replaces_policy_id whose row holds that same key. One
 * policy row at a time (never Promise.all: `db` may be a transaction).
 */
async function ownsPolicyFile(db: DbOrTx, p: { id: string; replacesPolicyId: string | null }, key: string): Promise<boolean> {
  if (isPolicyFileKey(p.id, key)) return true;
  let next = p.replacesPolicyId;
  for (let i = 0; next && i < MAX_EDIT_CHAIN; i++) {
    const [a] = await db.select({ id: insurancePolicies.id, fileKey: insurancePolicies.fileKey, replacesPolicyId: insurancePolicies.replacesPolicyId })
      .from(insurancePolicies).where(eq(insurancePolicies.id, next));
    if (!a || a.fileKey !== key) return false; // every link of the chain kept the same document
    if (isPolicyFileKey(a.id, key)) return true;
    next = a.replacesPolicyId;
  }
  return false;
}

/** insurance.view — where a policy's file is (A's getCustodyFile delegates here). NotFound when it has none. */
export async function policyFileLocation(db: DbOrTx, actor: Actor, policyId: string): Promise<CustodyFileLocation> {
  assertCan(actor, 'insurance.view');
  if (!z.uuid().safeParse(policyId).success) throw notFound();
  const [p] = await db.select({
    id: insurancePolicies.id, policyNo: insurancePolicies.policyNo, fileKey: insurancePolicies.fileKey, replacesPolicyId: insurancePolicies.replacesPolicyId,
  }).from(insurancePolicies).where(and(eq(insurancePolicies.id, policyId), policyScope(actor)));
  if (!p || !p.fileKey || !(await ownsPolicyFile(db, p, p.fileKey))) throw notFound();
  const ext = p.fileKey.slice(p.fileKey.lastIndexOf('.') + 1);
  return { s3Key: p.fileKey, mime: EXT_MIME[ext]!, fileName: safeFileName(`insurance-policy-${p.policyNo}.${ext}`, `insurance-policy.${ext}`) };
}
