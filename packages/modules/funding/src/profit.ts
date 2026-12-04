// Stage 7 · F — profit per loan and its roll-ups (PDF §11.5; spec §2.12). Worked out live from the ledger:
//   income       = what the loan's own postings credited to income accounts (interest accrued, penal, fees; waivers net it
//                  down; GST is a liability, not income);
//   cost of funds = the amount lent × MMGC's average cost of money (investors, pledges, own capital, weighted) × the days
//                  it was out / 365 — labelled "average" (per-loan funding sources are not recorded yet);
//   staff cost   = profit.staffCost (flat per loan, by loan type);
//   expected loss = the amount lent × profit.expectedLossTable[the loan's latest Stage 6 risk band].
// A term that cannot be worked out is "not set" and the loan's contribution is incomplete — never ₹0.
import { inArray, investments, pledges, sql, type DbOrTx } from '@mmgc/db';
import { contribution, costOfFundsPaise, expectedLossPaise, todayIST, type LoanContribution, type LoanType } from '@mmgc/domain';
import { assertCan, getSetting, NotFoundError, type Actor } from '@mmgc/platform';

export interface AverageCost { bps: number; amountPaise: bigint }

/** MMGC's average cost of money, weighted by amount (investors, active pledges, own capital); null when own capital or its cost is not set. */
export async function averageCostOfFunds(db: DbOrTx): Promise<AverageCost | null> {
  const own = await getSetting(db, 'funding.ownCapital');
  if (!own || (own.costBpsPerYear === null && BigInt(own.amountPaise) > 0n)) return null;
  const inv = await db.select({ amount: investments.amountPaise, rate: investments.rateBpsPerYear }).from(investments).where(inArray(investments.status, ['CONFIRMED', 'MATURED']));
  const pl = await db.select({ amount: pledges.amountPaise, rate: pledges.rateBpsPerYear }).from(pledges).where(inArray(pledges.status, ['ACTIVE', 'RELEASING']));
  const rows = [...inv, ...pl, { amount: BigInt(own.amountPaise), rate: own.costBpsPerYear ?? 0 }];
  const total = rows.reduce((s, r) => s + r.amount, 0n);
  if (total === 0n) return null;
  return { bps: Number(rows.reduce((s, r) => s + r.amount * BigInt(r.rate), 0n) / total), amountPaise: total };
}

export interface LoanProfitRow extends LoanContribution {
  loanId: string; loanNo: string; type: LoanType; status: string; principalPaise: bigint; loanDate: string; daysOut: number; band: number | null;
  schemeName: string | null; concernName: string; staffName: string; month: string;
}

interface RawLoan {
  id: string; loan_no: string; type: LoanType; status: string; principal: string; loan_date: string; end_date: string; income: string;
  band: number | null; scheme_name: string | null; concern_name: string; staff_name: string;
}

async function loanRows(db: DbOrTx, loanId: string | null): Promise<RawLoan[]> {
  const today = todayIST();
  return (await db.execute(sql`
    SELECT l.id, l.sub_head AS loan_no, l.type::text AS type, l.status::text AS status, l.principal_paise::text AS principal, l.loan_date::text AS loan_date,
      CASE WHEN l.status::text = 'CLOSED' THEN coalesce((SELECT max(t.business_date) FROM ledger_transactions t WHERE t.loan_id = l.id), l.loan_date) ELSE ${today}::date END::text AS end_date,
      coalesce((SELECT sum(CASE WHEN e.side = 'CR' THEN e.amount_paise ELSE -e.amount_paise END) FROM ledger_entries e
        JOIN ledger_transactions t ON t.id = e.transaction_id JOIN ledger_accounts a ON a.id = e.account_id
        WHERE t.loan_id = l.id AND a.type = 'INCOME'), 0)::text AS income,
      (SELECT r.band FROM loan_revaluations r WHERE r.loan_id = l.id ORDER BY r.created_at DESC LIMIT 1) AS band,
      s.name AS scheme_name, c.name AS concern_name, st.name AS staff_name
    FROM loans l JOIN concerns c ON c.id = l.concern_id LEFT JOIN schemes s ON s.id = l.scheme_id JOIN staff st ON st.id = l.created_by
    WHERE ${loanId === null ? sql`true` : sql`l.id = ${loanId}`}
    ORDER BY l.loan_date DESC, l.sub_head`)).rows as unknown as RawLoan[];
}

function work(r: RawLoan, avg: AverageCost | null, staff: Awaited<ReturnType<typeof getSetting<'profit.staffCost'>>>, loss: Awaited<ReturnType<typeof getSetting<'profit.expectedLossTable'>>>): LoanProfitRow {
  const principal = BigInt(r.principal);
  const daysOut = Math.max(0, Math.round((Date.parse(r.end_date) - Date.parse(r.loan_date)) / 864e5));
  const flat = staff?.perLoanPaise[r.type] ?? null;
  const bps = loss && r.band !== null ? loss.bpsByBand[r.band] ?? null : null;
  const c = contribution({
    income: { paise: BigInt(r.income), note: 'income' },
    costOfFunds: avg ? { paise: costOfFundsPaise(principal, avg.bps, daysOut), note: 'average' } : { paise: null, note: 'costNotSet' },
    staffCost: flat !== null ? { paise: BigInt(flat), note: 'flat' } : { paise: null, note: staff ? 'typeNotSet' : 'staffNotSet' },
    expectedLoss: bps !== null ? { paise: expectedLossPaise(principal, bps), note: 'band' } : { paise: null, note: !loss ? 'lossNotSet' : r.band === null ? 'noBand' : 'bandNotInTable' },
  });
  return {
    ...c, loanId: r.id, loanNo: r.loan_no, type: r.type, status: r.status, principalPaise: principal, loanDate: r.loan_date, daysOut, band: r.band,
    schemeName: r.scheme_name, concernName: r.concern_name, staffName: r.staff_name, month: r.loan_date.slice(0, 7),
  };
}

/** profit.view — every loan's contribution (whole life to today, or to its last posting when closed). */
export async function loanProfits(db: DbOrTx, actor: Actor): Promise<{ rows: LoanProfitRow[]; averageCost: AverageCost | null }> {
  assertCan(actor, 'profit.view');
  const [avg, staff, loss] = [await averageCostOfFunds(db), await getSetting(db, 'profit.staffCost'), await getSetting(db, 'profit.expectedLossTable')];
  return { rows: (await loanRows(db, null)).map((r) => work(r, avg, staff, loss)), averageCost: avg };
}

/** profit.view — one loan's contribution, every term explained. */
export async function loanProfit(db: DbOrTx, actor: Actor, loanId: string): Promise<LoanProfitRow & { averageCost: AverageCost | null; lossBps: number | null }> {
  assertCan(actor, 'profit.view');
  const [r] = await loanRows(db, loanId);
  if (!r) throw new NotFoundError('This loan was not found.');
  const [avg, staff, loss] = [await averageCostOfFunds(db), await getSetting(db, 'profit.staffCost'), await getSetting(db, 'profit.expectedLossTable')];
  return { ...work(r, avg, staff, loss), averageCost: avg, lossBps: loss && r.band !== null ? loss.bpsByBand[r.band] ?? null : null };
}

export const PROFIT_GROUPS = ['scheme', 'concern', 'staff', 'month', 'type'] as const;
export type ProfitGroup = (typeof PROFIT_GROUPS)[number];
export interface ProfitRollup { key: string; loans: number; incomplete: number; principalPaise: bigint; incomePaise: bigint; costOfFundsPaise: bigint; staffCostPaise: bigint; expectedLossPaise: bigint; knownPaise: bigint }

/** Roll up loan rows by scheme, concern, staff member (who created the loan), month (loan date) or loan type; totals = Σ loans (known terms). */
export function rollUpProfits(rows: LoanProfitRow[], by: ProfitGroup): ProfitRollup[] {
  const keyOf = (r: LoanProfitRow) => (by === 'scheme' ? r.schemeName ?? '—' : by === 'concern' ? r.concernName : by === 'staff' ? r.staffName : by === 'month' ? r.month : r.type);
  const m = new Map<string, ProfitRollup>();
  for (const r of rows) {
    const k = keyOf(r);
    const g = m.get(k) ?? { key: k, loans: 0, incomplete: 0, principalPaise: 0n, incomePaise: 0n, costOfFundsPaise: 0n, staffCostPaise: 0n, expectedLossPaise: 0n, knownPaise: 0n };
    g.loans += 1; if (r.contributionPaise === null) g.incomplete += 1;
    g.principalPaise += r.principalPaise; g.incomePaise += r.income.paise ?? 0n; g.costOfFundsPaise += r.costOfFunds.paise ?? 0n;
    g.staffCostPaise += r.staffCost.paise ?? 0n; g.expectedLossPaise += r.expectedLoss.paise ?? 0n; g.knownPaise += r.knownPaise;
    m.set(k, g);
  }
  return [...m.values()].sort((a, b) => (by === 'month' ? b.key.localeCompare(a.key) : Number(b.knownPaise - a.knownPaise)));
}

