import { and, customers, eq, type DbOrTx } from '@mmgc/db';
import { isUuid } from '@mmgc/domain';
import { NotFoundError, assertCan, branchScope, type Actor, type Permission } from '@mmgc/platform';

/** Branch filter for customer reads: branchId null = all branches (D1). */
export function customerScope(actor: Actor, p: Permission = 'customers.view'): { branchId: string | null } {
  return { branchId: branchScope(actor, p) };
}

export interface CustomerRef {
  id: string;
  cid: string;
  branchId: string;
  version: number;
}

/**
 * Finds a customer by uuid or CID within the actor's scope. Out-of-scope and missing both throw NotFoundError
 * (never reveal that a customer exists in another branch). Throws ForbiddenError without `p`.
 */
export async function getCustomerRef(db: DbOrTx, actor: Actor, idOrCid: string, p: Permission = 'customers.view'): Promise<CustomerRef> {
  assertCan(actor, p);
  const key = idOrCid.trim();
  const cid = key.replace(/\s+/g, '').toUpperCase();
  const byId = isUuid(key);
  const { branchId } = customerScope(actor, p);
  const [row] = await db
    .select({ id: customers.id, cid: customers.cid, branchId: customers.branchId, version: customers.version })
    .from(customers)
    .where(and(byId ? eq(customers.id, key) : eq(customers.cid, cid), branchId ? eq(customers.branchId, branchId) : undefined));
  if (!row) throw new NotFoundError('This customer was not found.');
  return row;
}
