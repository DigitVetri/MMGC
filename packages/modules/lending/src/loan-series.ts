// Implemented by the 3a contracts task (D8). Used by bookGoldLoan (track D).
import { counters, eq, sql, type DbOrTx } from '@mmgc/db';
import { formatGoldLotNo, type LoanType } from '@mmgc/domain';
import { ValidationError, getSetting } from '@mmgc/platform';

/** Counter row per concern + loan type: `loan.series:GRC:GOLD`. Created on first use. */
export const loanSeriesCounterName = (concernCode: string, loanType: LoanType) => `loan.series:${concernCode}:${loanType}`;

export const GOLD_LOT_COUNTER = 'gold.lot';

export function formatSubHead(series: { prefix: string; padding: number }, n: number): string {
  return `${series.prefix}${String(n).padStart(series.padding, '0')}`;
}

/**
 * Next loan number for a concern + loan type (D8). The format (prefix, padding) and the starting number come from
 * setting `loan.series`; the count lives in its own `counters` row (row-locked), so the setting is never updated.
 * If an MD raises `nextNumber` in the setting above the counter, numbering jumps forward; it never goes backwards.
 * Call inside the booking transaction. A clash with an imported sub-head fails on loans_concern_sub_head.
 */
export async function nextLoanSubHead(db: DbOrTx, concernCode: string, loanType: LoanType): Promise<string> {
  const series = (await getSetting(db, 'loan.series')).find((s) => s.concernCode === concernCode && s.loanType === loanType);
  if (!series) {
    throw new ValidationError(`There is no loan number series for ${concernCode} ${loanType.toLowerCase()} loans. Ask an MD to add one in Settings.`);
  }
  const name = loanSeriesCounterName(concernCode, loanType);
  await db.insert(counters).values({ name, nextValue: series.nextNumber }).onConflictDoNothing();
  const [r] = await db
    .update(counters)
    .set({ nextValue: sql`GREATEST(${counters.nextValue}, ${series.nextNumber}) + 1` })
    .where(eq(counters.name, name))
    .returning({ issued: sql<number>`${counters.nextValue} - 1` });
  return formatSubHead(series, Number(r!.issued));
}

/** Next gold lot number (LOT000001) from the seeded `gold.lot` counter. Call inside the booking transaction. */
export async function nextGoldLotNo(db: DbOrTx): Promise<string> {
  const [r] = await db
    .update(counters)
    .set({ nextValue: sql`${counters.nextValue} + 1` })
    .where(eq(counters.name, GOLD_LOT_COUNTER))
    .returning({ issued: sql<number>`${counters.nextValue} - 1` });
  if (!r) throw new Error('The gold lot counter is missing');
  return formatGoldLotNo(Number(r.issued));
}
