// Stage 8 · E — unusual-pattern flags (PDF §13.3 "flags for unusual patterns such as repeated cash just under limits").
// The nightly job looks at the last 30 days of cash payments: a customer with compliance.flagRules.structuring.minCount
// or more cash payments just under the cash limit (within withinPct % of cash.limits.loanCashBlockAtPaise) inside
// windowDays raises one flag (amounts and dates only) and an item for Compliance, who clears or confirms it with a reason.
import { z } from 'zod';
import { complianceFlags, eq, sql, type DbOrTx } from '@mmgc/db';
import { addDays, findStructuring, todayIST } from '@mmgc/domain';
import {
  ConflictError, NotFoundError, assertCan, completeActionItemsByDedupeKey, createActionItem, getSettingStrict, parseInput, recordAudit, type Actor,
} from '@mmgc/platform';

interface CashRow { id: string; customer_id: string; branch_id: string; business_date: string; amount: string }

/** The nightly job: raise STRUCTURING flags. Idempotent (one flag per customer and first payment of the run). */
export async function runComplianceFlags(db: DbOrTx, today = todayIST()): Promise<{ raised: number }> {
  const limits = await getSettingStrict(db, 'cash.limits');
  const { structuring: r } = await getSettingStrict(db, 'compliance.flagRules');
  const limit = BigInt(limits.loanCashBlockAtPaise);
  const rows = (await db.execute(sql`SELECT p.id, p.customer_id, p.branch_id, p.business_date::text, p.amount_paise::text AS amount FROM payments p
    WHERE p.mode = 'CASH' AND p.reversed_by_request_id IS NULL AND p.business_date > ${addDays(today, -30)} AND p.business_date <= ${today}
    ORDER BY p.customer_id, p.business_date, p.created_at`)).rows as unknown as CashRow[];
  const byCustomer = new Map<string, { id: string; branchId: string; date: string; amountPaise: bigint }[]>();
  for (const x of rows) byCustomer.set(x.customer_id, [...(byCustomer.get(x.customer_id) ?? []), { id: x.id, branchId: x.branch_id, date: x.business_date, amountPaise: BigInt(x.amount) }]);
  let raised = 0;
  for (const [customerId, list] of byCustomer) {
    for (const win of findStructuring(list, limit, r)) {
      const [f] = await db.insert(complianceFlags).values({
        kind: 'STRUCTURING', customerId, dedupeKey: `STRUCTURING:${customerId}:${win[0]!.id}`, evidence: win.map((x) => ({ date: x.date, amountPaise: x.amountPaise.toString(), mode: 'CASH' })),
      }).onConflictDoNothing().returning();
      if (!f) continue;
      raised += 1;
      await createActionItem(db, {
        kind: 'compliance.flag', assigneeRole: 'COMPLIANCE', branchId: win[0]!.branchId, entityType: 'compliance_flag', entityId: f.id, href: '/compliance/flags',
        params: { count: String(win.length) }, dedupeKey: `compliance.flag:${f.id}`,
      });
    }
  }
  return { raised };
}

/** compliance.flags.decide — Compliance clears (no concern) or confirms (to be reported) a flag, with a reason. */
export async function decideComplianceFlag(db: DbOrTx, actor: Actor, input: { flagId: string; decision: 'CLEARED' | 'CONFIRMED'; reason: string }) {
  assertCan(actor, 'compliance.flags.decide');
  const v = parseInput(z.object({ flagId: z.string().uuid(), decision: z.enum(['CLEARED', 'CONFIRMED']), reason: z.string().trim().min(3).max(1000) }), input);
  return db.transaction(async (tx) => {
    const [f] = await tx.select().from(complianceFlags).where(eq(complianceFlags.id, v.flagId)).for('update');
    if (!f) throw new NotFoundError('This flag was not found.');
    if (f.status !== 'OPEN') throw new ConflictError('This flag is already decided.');
    await tx.update(complianceFlags).set({ status: v.decision, decidedBy: actor.staffId, decidedAt: new Date(), reason: v.reason }).where(eq(complianceFlags.id, f.id));
    await completeActionItemsByDedupeKey(tx, `compliance.flag:${f.id}`);
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'compliance.flag_decided', entityType: 'compliance_flag', entityId: f.id, after: { decision: v.decision, reason: v.reason }, ip: actor.ip });
  });
}

export interface FlagRow {
  id: string; kind: string; status: string; customer_id: string; cid: string; customer: string; evidence: { date: string; amountPaise: string }[];
  decided_by: string | null; reason: string | null; created_at: string;
}

/** compliance.flags.view — Compliance and the MDs only. */
export async function listComplianceFlags(db: DbOrTx, actor: Actor): Promise<FlagRow[]> {
  assertCan(actor, 'compliance.flags.view');
  return (await db.execute(sql`SELECT f.id, f.kind, f.status, f.customer_id, c.cid, c.full_name AS customer, f.evidence, s.name AS decided_by, f.reason, f.created_at
    FROM compliance_flags f JOIN customers c ON c.id = f.customer_id LEFT JOIN staff s ON s.id = f.decided_by
    ORDER BY (f.status = 'OPEN') DESC, f.created_at DESC LIMIT 300`)).rows as unknown as FlagRow[];
}
