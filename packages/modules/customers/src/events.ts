import { customerEvents, type DbOrTx } from '@mmgc/db';
import type { CustomerEventKind } from '@mmgc/domain';
import { toAuditJson } from '@mmgc/platform';

export interface CustomerEventInput {
  customerId: string;
  kind: CustomerEventKind;
  actorStaffId: string | null;
  entityType?: string | null;
  entityId?: string | null;
  /** Short, non-secret details for the timeline; masked with toAuditJson. */
  summary?: Record<string, unknown>;
}

/** Appends to the append-only customer timeline. Call in the same transaction as the change it describes. */
export async function recordCustomerEvent(db: DbOrTx, e: CustomerEventInput): Promise<void> {
  await db.insert(customerEvents).values({
    customerId: e.customerId,
    kind: e.kind,
    actorStaffId: e.actorStaffId,
    entityType: e.entityType ?? null,
    entityId: e.entityId ?? null,
    summary: (toAuditJson(e.summary ?? {}) as Record<string, unknown>) ?? {},
  });
}
