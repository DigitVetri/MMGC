// Owner: T3. Document-driven customer risk flags (NAME_MISMATCH, DOCUMENT_EXPIRED). Atomic array updates guarded on
// the current value, so concurrent writers never lose a flag and customers.version is not bumped (not a details edit).
import { and, customers, documents, eq, isNull, isNotNull, lt, sql, type DbOrTx } from '@mmgc/db';
import type { RiskFlag } from '@mmgc/domain';
import { recordCustomerEvent } from '@mmgc/customers';

/**
 * Sets (on = true) or clears one flag. Returns true only when the row changed; then a RISK_FLAGS_CHANGED event is
 * written ({ added: [flag] } or { removed: [flag] }).
 */
export async function setCustomerRiskFlag(
  db: DbOrTx, customerId: string, flag: RiskFlag, on: boolean, actorStaffId: string | null = null,
): Promise<boolean> {
  const has = sql`${flag} = ANY(${customers.riskFlags})`;
  const changed = await db
    .update(customers)
    .set({ riskFlags: on ? sql`array_append(${customers.riskFlags}, ${flag}::text)` : sql`array_remove(${customers.riskFlags}, ${flag}::text)` })
    .where(and(eq(customers.id, customerId), on ? sql`NOT (${has})` : has))
    .returning({ id: customers.id });
  if (changed.length === 0) return false;
  await recordCustomerEvent(db, {
    customerId, kind: 'RISK_FLAGS_CHANGED', actorStaffId, entityType: 'customer', entityId: customerId,
    summary: on ? { added: [flag] } : { removed: [flag] },
  });
  return true;
}

/** DOCUMENT_EXPIRED on/off: does the customer have a current document whose expiry date is before `today` (IST)? */
export async function syncDocumentExpiredFlag(db: DbOrTx, customerId: string, today: string, actorStaffId: string | null = null): Promise<boolean> {
  const [expired] = await db
    .select({ id: documents.id })
    .from(documents)
    .where(and(
      eq(documents.customerId, customerId), isNull(documents.supersededAt), isNull(documents.loanId),
      isNotNull(documents.expiryDate), lt(documents.expiryDate, today),
    ))
    .limit(1);
  return setCustomerRiskFlag(db, customerId, 'DOCUMENT_EXPIRED', Boolean(expired), actorStaffId);
}

/** Worker: every customer whose DOCUMENT_EXPIRED flag disagrees with their current documents is brought in line. */
export async function syncAllDocumentExpiredFlags(db: DbOrTx, today: string): Promise<number> {
  const rows = await db.execute(sql`
    SELECT DISTINCT d.customer_id AS id FROM documents d
     WHERE d.superseded_at IS NULL AND d.loan_id IS NULL AND d.expiry_date IS NOT NULL AND d.expiry_date < ${today}
    UNION
    SELECT c.id FROM customers c WHERE 'DOCUMENT_EXPIRED' = ANY(c.risk_flags)`);
  let changed = 0;
  for (const r of rows.rows as { id: string }[]) if (await syncDocumentExpiredFlag(db, r.id, today)) changed += 1;
  return changed;
}
