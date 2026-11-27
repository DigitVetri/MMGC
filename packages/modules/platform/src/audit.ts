import { and, auditLog, desc, eq, ilike, lt, sql, staff, type DbOrTx } from '@mmgc/db';

export interface AuditEntryInput {
  actorStaffId: string | null;
  action: string;
  entityType: string;
  entityId?: string | null;
  before?: unknown;
  after?: unknown;
  reason?: string | null;
  ip?: string | null;
}

/** JSON-safe copy: bigint -> string, undefined -> null. */
export function toAuditJson(value: unknown): unknown {
  if (value === undefined) return null;
  return JSON.parse(JSON.stringify(value, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)));
}

export async function recordAudit(db: DbOrTx, e: AuditEntryInput): Promise<void> {
  await db.insert(auditLog).values({
    actorStaffId: e.actorStaffId,
    action: e.action,
    entityType: e.entityType,
    entityId: e.entityId ?? null,
    before: toAuditJson(e.before),
    after: toAuditJson(e.after),
    reason: e.reason ?? null,
    ip: e.ip ?? null,
  });
}

export interface AuditRow {
  seq: bigint;
  at: Date;
  actorStaffId: string | null;
  actorName: string | null;
  action: string;
  entityType: string;
  entityId: string | null;
  before: unknown;
  after: unknown;
  reason: string | null;
  ip: string | null;
}

export interface AuditFilter {
  entityType?: string;
  entityId?: string;
  actorStaffId?: string;
  actionPrefix?: string;
  beforeSeq?: bigint;
  limit?: number;
}

export async function listAudit(db: DbOrTx, f: AuditFilter = {}): Promise<AuditRow[]> {
  const conds = [];
  if (f.entityType) conds.push(eq(auditLog.entityType, f.entityType));
  if (f.entityId) conds.push(eq(auditLog.entityId, f.entityId));
  if (f.actorStaffId) conds.push(eq(auditLog.actorStaffId, f.actorStaffId));
  if (f.actionPrefix) conds.push(ilike(auditLog.action, `${f.actionPrefix.replace(/[%_]/g, '')}%`));
  if (f.beforeSeq !== undefined) conds.push(lt(auditLog.seq, f.beforeSeq));
  return db
    .select({
      seq: auditLog.seq,
      at: auditLog.at,
      actorStaffId: auditLog.actorStaffId,
      actorName: staff.name,
      action: auditLog.action,
      entityType: auditLog.entityType,
      entityId: auditLog.entityId,
      before: auditLog.before,
      after: auditLog.after,
      reason: auditLog.reason,
      ip: auditLog.ip,
    })
    .from(auditLog)
    .leftJoin(staff, eq(staff.id, auditLog.actorStaffId))
    .where(conds.length ? and(...conds) : undefined)
    .orderBy(desc(auditLog.seq))
    .limit(Math.min(Math.max(f.limit ?? 50, 1), 200));
}

/** Returns the seq of the first tampered row, or null if the chain is intact. */
export async function verifyAuditChain(db: DbOrTx): Promise<bigint | null> {
  const r = await db.execute(sql`SELECT audit_verify()::text AS broken`);
  const broken = (r.rows[0] as { broken: string | null } | undefined)?.broken ?? null;
  return broken === null ? null : BigInt(broken);
}
