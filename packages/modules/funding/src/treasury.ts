// Stage 7 · E — the treasury view (PDF §11.1 "where the money is, what each rupee costs") and the Banker's shortfall item
// when an approval is refused for want of money (PDF §11.2; DV 7.259). One company; balances are the ledger's.
import { and, asc, eq, inArray, investments, ledgerAccounts, moneyAtRisk, pledges, sql, type DbOrTx } from '@mmgc/db';
import { assertCan, createActionItem, getSetting, type Actor } from '@mmgc/platform';
import { moneyAvailable, type Availability, type FundingShortError } from '@mmgc/workflow';

export interface TreasuryAccount { id: string; name: string; kind: 'BANK' | 'CASH' | 'IPM'; branchId: string | null; unavailable: boolean; balancePaise: bigint }
export interface FundingSource { key: 'INVESTORS' | 'PLEDGES' | 'OWN_CAPITAL'; amountPaise: bigint; rateBpsPerYear: number | null; count: number }
export interface TreasuryView {
  accounts: TreasuryAccount[];
  totals: { bankPaise: bigint; cashPaise: bigint; ipmPaise: bigint };
  sources: FundingSource[];
  moneyAtRiskPaise: bigint;
  /** MMGC-wide (no branch cash) — null until funding.reserves is set. */
  available: Availability | null;
  reservesSet: boolean;
}

const weighted = (rows: { amount: bigint; rate: number }[]) => {
  const total = rows.reduce((s, r) => s + r.amount, 0n);
  return total === 0n ? null : Number(rows.reduce((s, r) => s + r.amount * BigInt(r.rate), 0n) / total);
};

/** investors.view or pledges.view or requests.approve.md — every money account with its balance, each funding source with its cost, money out in open takeovers, available today. */
export async function treasuryView(db: DbOrTx, actor: Actor): Promise<TreasuryView> {
  assertCan(actor, 'funding.treasury.view');
  const rows = await db.select({
    id: ledgerAccounts.id, name: ledgerAccounts.name, kind: ledgerAccounts.kind, branchId: ledgerAccounts.branchId, unavailable: ledgerAccounts.unavailable,
    balance: sql<string>`coalesce((SELECT sum(CASE WHEN e.side = 'DR' THEN e.amount_paise ELSE -e.amount_paise END) FROM ledger_entries e WHERE e.account_id = "ledger_accounts"."id"), 0)::text`,
  }).from(ledgerAccounts).where(and(eq(ledgerAccounts.active, true), inArray(ledgerAccounts.kind, ['BANK', 'CASH', 'IPM']))).orderBy(asc(ledgerAccounts.kind), asc(ledgerAccounts.name));
  const accounts = rows.map((r) => ({ ...r, kind: r.kind as TreasuryAccount['kind'], balancePaise: BigInt(r.balance) }));
  const sum = (k: TreasuryAccount['kind']) => accounts.filter((a) => a.kind === k && !a.unavailable).reduce((s, a) => s + a.balancePaise, 0n);
  const inv = await db.select({ amount: investments.amountPaise, rate: investments.rateBpsPerYear }).from(investments).where(inArray(investments.status, ['CONFIRMED', 'MATURED']));
  const pl = await db.select({ amount: pledges.amountPaise, rate: pledges.rateBpsPerYear }).from(pledges).where(inArray(pledges.status, ['ACTIVE', 'RELEASING']));
  const own = await getSetting(db, 'funding.ownCapital');
  const [mar] = await db.select({ s: sql<string>`coalesce(sum(${moneyAtRisk.amountPaise}), 0)::text` }).from(moneyAtRisk).where(sql`${moneyAtRisk.status} <> 'CLOSED'`);
  const sources: FundingSource[] = [
    { key: 'INVESTORS', amountPaise: inv.reduce((s, r) => s + r.amount, 0n), rateBpsPerYear: weighted(inv), count: inv.length },
    { key: 'PLEDGES', amountPaise: pl.reduce((s, r) => s + r.amount, 0n), rateBpsPerYear: weighted(pl), count: pl.length },
    { key: 'OWN_CAPITAL', amountPaise: own ? BigInt(own.amountPaise) : 0n, rateBpsPerYear: own?.costBpsPerYear ?? null, count: own ? 1 : 0 },
  ];
  const available = await moneyAvailable(db, null);
  return {
    accounts, totals: { bankPaise: sum('BANK'), cashPaise: sum('CASH'), ipmPaise: sum('IPM') }, sources, moneyAtRiskPaise: BigInt(mar!.s), available, reservesSet: available !== null,
  };
}

/**
 * After a refused approval (FundingShortError, outside the rolled-back transaction): the Banker is asked to raise the
 * shortfall — the optimiser page opens with the amount (cheapest source first, C). One open item per request.
 */
export async function raiseFundingShortfall(db: DbOrTx, e: FundingShortError): Promise<void> {
  const short = e.amountPaise - (e.availability.availablePaise < 0n ? 0n : e.availability.availablePaise);
  await createActionItem(db, {
    kind: 'funding.shortfall', assigneeRole: 'BANKER', branchId: e.branchId, entityType: 'request', entityId: e.requestId,
    href: `/funding/pledges/optimiser?amount=${short / 100n}`, params: { amount: `₹${(short / 100n).toString()}` }, dedupeKey: `funding.shortfall:${e.requestId}`,
  });
}
