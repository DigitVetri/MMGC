import { actionItems, and, asc, eq, inArray, isNull, or, sql, type DbOrTx } from '@mmgc/db';
import type { Role } from '@mmgc/domain';
import { toAuditJson } from './audit';
import { ALL_BRANCH_ROLES, type Actor } from './permissions';

export interface ActionItemInput {
  /** '<i18n namespace>.<key>' — shown as t(`${namespace}.actionItems.${key}`, params). E.g. 'documents.mismatch'. */
  kind: string;
  assigneeStaffId?: string | null;
  assigneeRole?: Role | null;
  /** With assigneeRole: only staff of this branch (all-branch roles always see it). */
  branchId?: string | null;
  entityType?: string | null;
  entityId?: string | null;
  /** In-app path, must start with a single '/'. */
  href?: string | null;
  /** i18n params; masked through toAuditJson. */
  params?: Record<string, string | number | boolean | null>;
  /** One open item per key, e.g. 'documents.expiry:<documentId>'. */
  dedupeKey?: string | null;
  dueAt?: Date | null;
}

export interface ActionItemRow {
  id: string;
  kind: string;
  href: string | null;
  params: Record<string, unknown>;
  entityType: string | null;
  entityId: string | null;
  dueAt: Date | null;
  createdAt: Date;
}

const KIND_RE = /^[a-z0-9]+\.[A-Za-z0-9_.]+$/;

/** Raises a My-actions item. Returns null when an open item with the same dedupeKey already exists. */
export async function createActionItem(db: DbOrTx, input: ActionItemInput): Promise<{ id: string } | null> {
  if (!KIND_RE.test(input.kind)) throw new Error(`Bad action item kind: ${input.kind}`);
  if (!input.assigneeStaffId && !input.assigneeRole) throw new Error('An action item needs a person or a role');
  const [row] = await db
    .insert(actionItems)
    .values({
      kind: input.kind,
      assigneeStaffId: input.assigneeStaffId ?? null,
      assigneeRole: input.assigneeRole ?? null,
      branchId: input.branchId ?? null,
      entityType: input.entityType ?? null,
      entityId: input.entityId ?? null,
      href: input.href ?? null,
      params: (toAuditJson(input.params ?? {}) as Record<string, unknown>) ?? {},
      dedupeKey: input.dedupeKey ?? null,
      dueAt: input.dueAt ?? null,
    })
    .onConflictDoNothing()
    .returning({ id: actionItems.id });
  return row ?? null;
}

function reaches(actor: Actor) {
  const allBranch = actor.roles.filter((r) => ALL_BRANCH_ROLES.has(r));
  const branchOnly = actor.roles.filter((r) => !ALL_BRANCH_ROLES.has(r));
  const conds = [eq(actionItems.assigneeStaffId, actor.staffId)];
  if (allBranch.length) conds.push(inArray(actionItems.assigneeRole, allBranch));
  if (branchOnly.length) {
    conds.push(and(
      inArray(actionItems.assigneeRole, branchOnly),
      or(isNull(actionItems.branchId), eq(actionItems.branchId, actor.branchId)),
    )!);
  }
  return or(...conds)!;
}

/** Open items for the actor (own + role items), oldest deadline first, then oldest. */
export async function listMyActionItems(db: DbOrTx, actor: Actor, opts: { limit?: number } = {}): Promise<ActionItemRow[]> {
  const rows = await db
    .select({
      id: actionItems.id, kind: actionItems.kind, href: actionItems.href, params: actionItems.params,
      entityType: actionItems.entityType, entityId: actionItems.entityId, dueAt: actionItems.dueAt, createdAt: actionItems.createdAt,
    })
    .from(actionItems)
    .where(and(isNull(actionItems.doneAt), reaches(actor)))
    .orderBy(sql`${actionItems.dueAt} ASC NULLS LAST`, asc(actionItems.createdAt))
    .limit(Math.min(Math.max(opts.limit ?? 100, 1), 500));
  return rows.map((r) => ({ ...r, params: (r.params ?? {}) as Record<string, unknown> }));
}

/** Marks one item done, if it reaches the actor. */
export async function completeActionItem(db: DbOrTx, actor: Actor, id: string): Promise<boolean> {
  const r = await db
    .update(actionItems)
    .set({ doneAt: sql`now()`, doneBy: actor.staffId })
    .where(and(eq(actionItems.id, id), isNull(actionItems.doneAt), reaches(actor)))
    .returning({ id: actionItems.id });
  return r.length > 0;
}

/** System close (e.g. the complaint was resolved, the document replaced). Returns how many were closed. */
export async function completeActionItemsByDedupeKey(db: DbOrTx, dedupeKey: string, doneBy: string | null = null): Promise<number> {
  const r = await db
    .update(actionItems)
    .set({ doneAt: sql`now()`, doneBy })
    .where(and(eq(actionItems.dedupeKey, dedupeKey), isNull(actionItems.doneAt)))
    .returning({ id: actionItems.id });
  return r.length;
}
