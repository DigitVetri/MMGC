// Stage 7 · E — the funding check at approval (PDF §11.2 "MMGC never approves money it cannot fund"; DV 7.252–7.260).
// It lives here, in the workflow, so every approval path (decideStep, the takeover summary) runs it inside the approving
// transaction: an approval that moves money (the request completes, or moves on to its payout) is refused when the money
// is not there today; when it is, the amount is earmarked for 24 hours so a second approval cannot spend the same rupees
// (checks are serialised by an advisory lock). Covered: takeovers and funded takeovers always, other types per
// funding.checkScope. The check starts once an MD sets funding.reserves (see the not-built list: fail-closed before that).
import { and, eq, fundingEarmarks, inArray, ledgerAccounts, payouts, sql, type DbOrTx } from '@mmgc/db';
import { FUNDING_CHECK_ALWAYS, availableToday, formatINR } from '@mmgc/domain';
import { ValidationError, getSetting } from '@mmgc/platform';

const EARMARK_HOURS = 24;

export interface Availability {
  bankPaise: bigint; ipmPaise: bigint; branchCashPaise: bigint; reservesPaise: bigint; preparedPayoutsPaise: bigint; earmarkedPaise: bigint; availablePaise: bigint;
}

/** The funding check found too little money: the approval is refused (the web layer raises the Banker's shortfall item). */
export class FundingShortError extends ValidationError {
  constructor(readonly requestId: string, readonly branchId: string, readonly amountPaise: bigint, readonly availability: Availability) {
    super(`Not enough money today to approve ${formatINR(amountPaise)}: available ${formatINR(availability.availablePaise < 0n ? 0n : availability.availablePaise)} after reserves, payouts waiting and money set aside — short by ${formatINR(amountPaise - (availability.availablePaise < 0n ? 0n : availability.availablePaise))}. The Banker is asked to raise it (cheapest source first); approve again once it is in.`);
  }
}

/** Available today for a payout from `branchId` (null = MMGC-wide, no branch cash); `exceptRequestId`'s own earmark is not counted. */
export async function moneyAvailable(db: DbOrTx, branchId: string | null, exceptRequestId: string | null = null): Promise<Availability | null> {
  const reserves = await getSetting(db, 'funding.reserves');
  if (!reserves) return null;
  const bal = await db.select({
    kind: ledgerAccounts.kind, branchId: ledgerAccounts.branchId,
    balance: sql<string>`coalesce((SELECT sum(CASE WHEN e.side = 'DR' THEN e.amount_paise ELSE -e.amount_paise END) FROM ledger_entries e WHERE e.account_id = "ledger_accounts"."id"), 0)::text`,
  }).from(ledgerAccounts).where(and(eq(ledgerAccounts.active, true), eq(ledgerAccounts.unavailable, false), inArray(ledgerAccounts.kind, ['BANK', 'CASH', 'IPM'])));
  let bank = 0n; let ipm = 0n; let cash = 0n;
  for (const b of bal) {
    const v = BigInt(b.balance);
    if (b.kind === 'BANK') bank += v; else if (b.kind === 'IPM') ipm += v; else if (branchId !== null && b.branchId === branchId) cash += v;
  }
  const [prep] = await db.select({ s: sql<string>`coalesce(sum(${payouts.amountPaise}), 0)::text` }).from(payouts).where(eq(payouts.status, 'PREPARED'));
  const [ear] = await db.select({ s: sql<string>`coalesce(sum(${fundingEarmarks.amountPaise}), 0)::text` }).from(fundingEarmarks)
    .where(sql`${fundingEarmarks.expiresAt} > now() AND ${fundingEarmarks.requestId} IS DISTINCT FROM ${exceptRequestId}
      AND NOT EXISTS (SELECT 1 FROM payouts p WHERE p.request_id = ${fundingEarmarks.requestId} AND p.status IN ('PREPARED', 'PAID'))
      AND EXISTS (SELECT 1 FROM requests r WHERE r.id = ${fundingEarmarks.requestId} AND r.status IN ('PENDING', 'COMPLETED') AND r.withdrawn_at IS NULL)`);
  const r = { ...reserves, cashPerBranchMinPaise: branchId === null ? '0' : reserves.cashPerBranchMinPaise };
  const a = { bankPaise: bank, ipmPaise: ipm, branchCashPaise: cash, preparedPayoutsPaise: BigInt(prep!.s), earmarkedPaise: BigInt(ear!.s) };
  return { ...a, reservesPaise: BigInt(r.bankMinPaise) + BigInt(r.cashPerBranchMinPaise), availablePaise: availableToday({ ...a, reserves: r }) };
}

/** Whether the funding check covers this request: takeovers always; others per funding.checkScope (unset = takeovers only). */
export async function fundingCheckCovers(db: DbOrTx, type: string, amountPaise: bigint | null): Promise<boolean> {
  if (amountPaise === null || amountPaise <= 0n) return false;
  if ((FUNDING_CHECK_ALWAYS as readonly string[]).includes(type)) return true;
  const scope = await getSetting(db, 'funding.checkScope');
  return scope !== null && scope.types.includes(type) && amountPaise >= BigInt(scope.minPaise);
}

/**
 * In the approving transaction, once the approval moves money (`movesMoney`): refuse with FundingShortError when the
 * money is not there, else earmark it for 24 h. No-op when not covered or funding.reserves is not set yet.
 */
export async function assertFundedAtApproval(tx: DbOrTx, actorStaffId: string, r: { id: string; type: string; branchId: string; amountPaise: bigint | null }): Promise<void> {
  if (!(await fundingCheckCovers(tx, r.type, r.amountPaise))) return;
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('mmgc.funding-check'))`);
  const a = await moneyAvailable(tx, r.branchId, r.id);
  if (!a) return;
  if (a.availablePaise < r.amountPaise!) throw new FundingShortError(r.id, r.branchId, r.amountPaise!, a);
  await tx.insert(fundingEarmarks).values({
    requestId: r.id, branchId: r.branchId, amountPaise: r.amountPaise!, availablePaise: a.availablePaise, expiresAt: sql`now() + make_interval(hours => ${EARMARK_HOURS})`, createdBy: actorStaffId,
  });
}

/**
 * Stage 7 · G: at payout prepare (3a), a covered request is checked again — its own earmark is set free for it, so it
 * passes when the approval's earmark still holds; after the earmark expired it competes with everything else.
 */
export async function assertFundedAtPrepare(tx: DbOrTx, r: { id: string; type: string; branchId: string }, amountPaise: bigint): Promise<void> {
  if (!(await fundingCheckCovers(tx, r.type, amountPaise))) return;
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('mmgc.funding-check'))`);
  const a = await moneyAvailable(tx, r.branchId, r.id);
  if (a && a.availablePaise < amountPaise) throw new FundingShortError(r.id, r.branchId, amountPaise, a);
}
