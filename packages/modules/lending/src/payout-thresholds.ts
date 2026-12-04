// Stage 8 · A — who may check a payout (payments.checkerThresholds) and the unchecked-payout watch (DV 8.097).
import { and, eq, lt, payouts, staff, staffRoles, type DbOrTx } from '@mmgc/db';
import { PAYOUT_UNCHECKED_MINUTES, formatINR, needsAccountsHead } from '@mmgc/domain';
import { ValidationError, completeActionItemsByDedupeKey, createActionItem, getSetting, type Actor } from '@mmgc/platform';

/** Whether the staff member is the Accounts Head: an Accounts person marked head of the department. */
export async function isAccountsHead(db: DbOrTx, staffId: string): Promise<boolean> {
  const [r] = await db.select({ head: staff.isDepartmentHead }).from(staff)
    .innerJoin(staffRoles, and(eq(staffRoles.staffId, staff.id), eq(staffRoles.role, 'ACCOUNTS'))).where(eq(staff.id, staffId));
  return r?.head === true;
}

/** In checkPayout: above payments.checkerThresholds only the Accounts Head may check. */
export async function assertCheckerAllowed(tx: DbOrTx, actor: Actor, amountPaise: bigint): Promise<void> {
  const t = await getSetting(tx, 'payments.checkerThresholds');
  if (!needsAccountsHead(amountPaise, t)) return;
  if (!(await isAccountsHead(tx, actor.staffId))) {
    throw new ValidationError(`Payouts above ${formatINR(BigInt(t!.headChecksAbovePaise))} are checked by the Accounts Head.`);
  }
}

/** Worker: prepared payouts unchecked for 1 h → an item for Accounts (the head checks); 2 h → the branch OH. */
export async function runPayoutUncheckedWatch(db: DbOrTx, now: Date = new Date()): Promise<{ head: number; oh: number }> {
  const out = { head: 0, oh: 0 };
  for (const [level, minutes, role] of [['head', PAYOUT_UNCHECKED_MINUTES.head, 'ACCOUNTS'], ['oh', PAYOUT_UNCHECKED_MINUTES.oh, 'OH']] as const) {
    const cutoff = new Date(now.getTime() - minutes * 60_000);
    const rows = await db.select({ id: payouts.id, branchId: payouts.branchId, amountPaise: payouts.amountPaise, requestId: payouts.requestId })
      .from(payouts).where(and(eq(payouts.status, 'PREPARED'), lt(payouts.preparedAt, cutoff)));
    for (const p of rows) {
      await createActionItem(db, {
        kind: 'payout.unchecked', assigneeRole: role, branchId: p.branchId, entityType: 'payout', entityId: p.id, href: '/accounts/payouts',
        params: { amount: formatINR(p.amountPaise), minutes }, dedupeKey: `payout.unchecked:${level}:${p.id}`,
      });
      out[level] += 1;
    }
  }
  return out;
}

/** The payout was checked or cancelled: its watch items close. */
export async function closePayoutUncheckedItems(db: DbOrTx, payoutId: string): Promise<void> {
  for (const level of ['head', 'oh']) await completeActionItemsByDedupeKey(db, `payout.unchecked:${level}:${payoutId}`);
}
