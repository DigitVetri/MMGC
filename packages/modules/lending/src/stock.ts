// Owner: 3b track D. Stock (gold bought, for sale).
// Replace the bodies, keep the signatures (s3b-contracts-report.md appendix). Services (db, actor, input: unknown) validate
// with parseInput; functions that compose into one business transaction take Tx. I6: callers run them inside
// gatedAction's transaction; S3 / PDFs only through the document_jobs outbox.
import { and, desc, eq, goldLots, goldPurchases, ledgerTransactions, sql, type DbOrTx } from '@mmgc/db';
import { ForbiddenError, assertCan, branchScope, can, type Actor } from '@mmgc/platform';
import type { StockRow } from './types-3b';

/**
 * stock.view: lots owned by MMGC (owner STOCK, status FOR_SALE), branch-scoped.
 * One source per figure: the cost is what the GOLD_PURCHASE posting debited to stock (it follows
 * purchase.deductionAccounting as it was when the purchase completed), never worked out again; the date is the posting's
 * business date. Newest first. No sale of stock in 3b (not in the spec).
 */
export async function listStock(db: DbOrTx, actor: Actor, query: { branchId?: string }): Promise<StockRow[]> {
  if (!can(actor, 'stock.view')) throw new ForbiddenError('You do not have access to the gold stock.');
  const scope = branchScope(actor, 'stock.view');
  const branchId = scope ?? query.branchId ?? null;
  if (branchId) assertCan(actor, 'stock.view', { branchId });
  const rows = await db
    .select({
      lotId: goldLots.id, lotNo: goldLots.lotNo, branchId: goldLots.branchId, netMg: goldLots.referenceNetMg, purchaseRef: goldPurchases.ref,
      boughtOn: ledgerTransactions.businessDate,
      costPaise: sql<string>`(SELECT coalesce(sum(e.amount_paise), 0)::text FROM ledger_entries e JOIN ledger_accounts a ON a.id = e.account_id
        WHERE e.transaction_id = ${ledgerTransactions.id} AND e.side = 'DR' AND a.kind = 'STOCK_GOLD')`,
    })
    .from(goldLots)
    .innerJoin(goldPurchases, and(eq(goldPurchases.lotId, goldLots.id), eq(goldPurchases.status, 'COMPLETED')))
    .innerJoin(ledgerTransactions, and(eq(ledgerTransactions.kind, 'GOLD_PURCHASE'), eq(ledgerTransactions.sourceType, 'gold_purchase'),
      eq(ledgerTransactions.sourceId, sql`${goldPurchases.id}::text`)))
    .where(and(eq(goldLots.ownerKind, 'STOCK'), eq(goldLots.status, 'FOR_SALE'), branchId ? eq(goldLots.branchId, branchId) : undefined))
    .orderBy(desc(ledgerTransactions.businessDate), desc(goldPurchases.ref))
    .limit(1000);
  return rows.map((r) => ({ ...r, costPaise: BigInt(r.costPaise) }));
}
