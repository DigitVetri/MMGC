// Test only: the customer's TAKEOVER and TAKEOVER_FUNDING checklist items marked "with us" (SL 5#6: no papers, no payout).
import { customerChecklistItems, type DbOrTx } from '@mmgc/db';
import { STAGE5_TEST_CHECKLISTS } from '@mmgc/platform/testing';

export async function takeoverPapersWithUs(db: DbOrTx, customerId: string, staffId: string): Promise<void> {
  for (const list of STAGE5_TEST_CHECKLISTS) {
    await db.insert(customerChecklistItems).values(list.items.map((i) => ({
      customerId, requestType: list.requestType, itemCode: i.code, status: 'WITH_US' as const, markedBy: staffId, markedAt: new Date(),
    })));
  }
}
