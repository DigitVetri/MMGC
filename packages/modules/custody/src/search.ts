// Owner: Stage 4 track A (lot search; global search result kind "Gold lot"). The text always arrives in a POST body
// (never a URL). Matches the lot number, the loan sub-head, and (with customers.view) the customer's CID or name; branch-scoped (lotScope). The
// customer's CID and name are returned only to people who may see that customer (customers.view for its branch).
import { and, customers, eq, goldLots, ilike, loans, or, sql, type DbOrTx } from '@mmgc/db';
import { findLotsInputSchema, normaliseName } from '@mmgc/domain';
import { assertCan, branchScope, can, parseInput, type Actor } from '@mmgc/platform';
import { lotScope } from './a-common';
import { lotRows } from './handover';
import type { FoundLot } from './types';

const MAX = 50;
const escapeLike = (s: string) => s.replace(/[\\%_]/g, '\\$&');

/** custody.view — lot no. / loan sub-head / CID / customer name (findLotsInputSchema, always POSTed), branch-scoped, at most 50. */
export async function findLots(db: DbOrTx, actor: Actor, input: unknown): Promise<FoundLot[]> {
  assertCan(actor, 'custody.view');
  const { query } = parseInput(findLotsInputSchema, input);
  const like = `%${escapeLike(query)}%`;
  const name = normaliseName(query);
  // The customer's CID / name match only for people who may see that customer (final review minor 8): otherwise a search
  // by name would still say whose lot it is.
  const customerScope = can(actor, 'customers.view') ? branchScope(actor, 'customers.view') : undefined;
  const matches = or(
    ilike(goldLots.lotNo, like),
    sql`EXISTS (SELECT 1 FROM ${loans} WHERE ${loans.goldLotId} = ${goldLots.id} AND ${loans.subHead} ILIKE ${like})`,
    customerScope === undefined ? undefined : sql`EXISTS (SELECT 1 FROM ${customers} WHERE ${customers.id} = ${goldLots.customerId}
      ${customerScope ? sql`AND ${customers.branchId} = ${customerScope}` : sql``}
      AND (${customers.cid} ILIKE ${like}${name ? sql` OR ${customers.nameNormalised} ILIKE ${`%${escapeLike(name)}%`}` : sql``}))`,
  );
  const rows = await lotRows(db, and(matches, lotScope(actor)), MAX);
  if (!rows.length) return [];
  const owners = await db.select({ lotId: goldLots.id, cid: customers.cid, fullName: customers.fullName, branchId: customers.branchId })
    .from(goldLots).innerJoin(customers, eq(customers.id, goldLots.customerId))
    .where(sql`${goldLots.id} IN (${sql.join(rows.map((r) => sql`${r.id}`), sql`, `)})`);
  const byLot = new Map(owners.map((o) => [o.lotId, o]));
  return rows.map((r) => {
    const o = byLot.get(r.id);
    const show = o && can(actor, 'customers.view', { branchId: o.branchId });
    return { ...r, customerCid: show ? o.cid : null, customerName: show ? o.fullName : null };
  });
}
