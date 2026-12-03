// Stage 5 · A — global search kind "Takeover" (POST only): by reference (TKO…) or customer name, branch-scoped.
import { customers, desc, eq, ilike, or, sql, takeovers, and, type DbOrTx } from '@mmgc/db';
import { can, type Actor } from '@mmgc/platform';

export async function searchTakeovers(db: DbOrTx, actor: Actor, q: string): Promise<{ id: string; ref: string; customerName: string; status: string }[]> {
  if (!can(actor, 'takeover.view')) return [];
  const term = q.trim().slice(0, 80);
  if (term.length < 2) return [];
  const allBranches = can(actor, 'takeover.view', { branchId: '00000000-0000-0000-0000-000000000000' });
  const like = `%${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  return db.select({ id: takeovers.id, ref: takeovers.ref, customerName: customers.fullName, status: sql<string>`${takeovers.status}::text` })
    .from(takeovers).innerJoin(customers, eq(customers.id, takeovers.customerId))
    .where(and(allBranches ? undefined : eq(takeovers.branchId, actor.branchId), or(ilike(takeovers.ref, like), ilike(customers.fullName, like))))
    .orderBy(desc(takeovers.createdAt)).limit(10);
}
