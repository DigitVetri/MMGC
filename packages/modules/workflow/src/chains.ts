// Owner: 3a track C (Workflow engine). Replace the bodies, keep the signatures.
import { and, approvalChainVersions, desc, eq, isUniqueViolation, requestTypes, staff, type Db, type DbOrTx } from '@mmgc/db';
import { chainDefinitionSchema, type ChainDefinition } from '@mmgc/domain';
import { ConflictError, NotFoundError, StaleEditError, assertCan, parseInput, recordAudit, type Actor } from '@mmgc/platform';
import type { ChainVersionRow } from './types';

const columns = {
  requestType: approvalChainVersions.requestType,
  version: approvalChainVersions.version,
  definition: approvalChainVersions.definition,
  note: approvalChainVersions.note,
  createdByName: staff.name,
  createdAt: approvalChainVersions.createdAt,
};

// Stored definitions were validated when written; older versions may predate today's rules (version 1 has no
// APPRAISER_OF_RECORD), so reads take them as stored instead of re-validating.
const toRow = (r: { requestType: string; version: number; definition: unknown; note: string | null; createdByName: string | null; createdAt: Date }): ChainVersionRow => ({
  ...r,
  definition: r.definition as ChainDefinition,
});

/** The current (highest) chain version of a request type, or a given version. NotFoundError when missing. */
export async function getChain(db: DbOrTx, requestType: string, version?: number): Promise<ChainVersionRow> {
  const [row] = await db
    .select(columns)
    .from(approvalChainVersions)
    .leftJoin(staff, eq(staff.id, approvalChainVersions.createdBy))
    .where(and(eq(approvalChainVersions.requestType, requestType), version === undefined ? undefined : eq(approvalChainVersions.version, version)))
    .orderBy(desc(approvalChainVersions.version))
    .limit(1);
  if (!row) throw new NotFoundError('There is no approval chain for this type of request.');
  return toRow(row);
}

/** Every version, newest first (workflow.manage). */
export async function listChainVersions(db: DbOrTx, actor: Actor, requestType: string): Promise<ChainVersionRow[]> {
  assertCan(actor, 'workflow.manage');
  const rows = await db
    .select(columns)
    .from(approvalChainVersions)
    .leftJoin(staff, eq(staff.id, approvalChainVersions.createdBy))
    .where(eq(approvalChainVersions.requestType, requestType))
    .orderBy(desc(approvalChainVersions.version));
  return rows.map(toRow);
}

/**
 * Appends a chain version (workflow.manage, MD). `definition` is validated with chainDefinitionSchema; StaleEditError
 * when `expectedVersion` is not current. Audit 'workflow.chain_version_added' with before/after. Open requests keep
 * the version they were raised under.
 */
export async function addChainVersion(
  db: Db,
  actor: Actor,
  requestType: string,
  definition: unknown,
  expectedVersion: number,
  note?: string,
): Promise<{ version: number }> {
  assertCan(actor, 'workflow.manage');
  const parsed = parseInput(chainDefinitionSchema, definition);
  const cleanNote = note?.trim().slice(0, 500) || null;
  try {
    return await db.transaction(async (tx) => {
      const [type] = await tx.select({ code: requestTypes.code }).from(requestTypes).where(eq(requestTypes.code, requestType));
      if (!type) throw new NotFoundError('There is no such type of request.');
      const [cur] = await tx
        .select({ version: approvalChainVersions.version, definition: approvalChainVersions.definition })
        .from(approvalChainVersions)
        .where(eq(approvalChainVersions.requestType, requestType))
        .orderBy(desc(approvalChainVersions.version))
        .limit(1);
      if ((cur?.version ?? 0) !== expectedVersion) throw new StaleEditError();
      const version = (cur?.version ?? 0) + 1;
      await tx.insert(approvalChainVersions).values({ requestType, version, definition: parsed, note: cleanNote, createdBy: actor.staffId });
      await recordAudit(tx, {
        actorStaffId: actor.staffId,
        action: 'workflow.chain_version_added',
        entityType: 'approval_chain',
        entityId: requestType,
        before: cur ? { version: cur.version, definition: cur.definition } : null,
        after: { version, definition: parsed },
        reason: cleanNote,
        ip: actor.ip,
      });
      return { version };
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw new ConflictError('Someone else just saved a new version of this chain. Reload and try again.');
    throw e;
  }
}
