// Implemented by the 3a contracts task (D8). Used by bookGoldLoan (track D).
import { and, concerns, counters, eq, loans, sql, type DbOrTx } from '@mmgc/db';
import { formatGoldLotNo, type LoanType } from '@mmgc/domain';
import { ValidationError, getSettingStrict } from '@mmgc/platform';

/** Counter row per concern + loan type: `loan.series:GRC:GOLD`. Created on first use. */
export const loanSeriesCounterName = (concernCode: string, loanType: LoanType) => `loan.series:${concernCode}:${loanType}`;

export const GOLD_LOT_COUNTER = 'gold.lot';

export function formatSubHead(series: { prefix: string; padding: number }, n: number): string {
  return `${series.prefix}${String(n).padStart(series.padding, '0')}`;
}

/** How many numbers already taken (by imported loans) nextLoanSubHead skips before it refuses. */
export const LOAN_SUB_HEAD_MAX_SKIP = 1000;

/**
 * Next loan number for a concern + loan type (D8). The format (prefix, padding) and the starting number come from
 * setting `loan.series`, read fail-closed (getSettingStrict: an unreadable stored value is refused, never replaced by
 * the default); the count lives in its own `counters` row (row-locked), so the setting is never updated. If an MD
 * raises `nextNumber` in the setting above the counter, numbering jumps forward; it never goes backwards.
 * A number already used by a loan of the concern (an imported sub-head) is skipped — up to LOAN_SUB_HEAD_MAX_SKIP in a
 * row, then ValidationError asking an MD to raise the next number. Call inside the booking transaction.
 */
export async function nextLoanSubHead(db: DbOrTx, concernCode: string, loanType: LoanType): Promise<string> {
  const series = (await getSettingStrict(db, 'loan.series')).find((s) => s.concernCode === concernCode && s.loanType === loanType);
  if (!series) {
    throw new ValidationError(`There is no loan number series for ${concernCode} ${loanType.toLowerCase()} loans. Ask an MD to add one in Settings.`);
  }
  const [concern] = await db.select({ id: concerns.id }).from(concerns).where(eq(concerns.code, concernCode));
  if (!concern) throw new ValidationError(`There is no concern ${concernCode}. Ask an MD to check the loan number series in Settings.`);
  const name = loanSeriesCounterName(concernCode, loanType);
  await db.insert(counters).values({ name, nextValue: series.nextNumber }).onConflictDoNothing();
  for (let i = 0; i < LOAN_SUB_HEAD_MAX_SKIP; i++) {
    const [r] = await db
      .update(counters)
      .set({ nextValue: sql`GREATEST(${counters.nextValue}, ${series.nextNumber}) + 1` })
      .where(eq(counters.name, name))
      .returning({ issued: sql<number>`${counters.nextValue} - 1` });
    const subHead = formatSubHead(series, Number(r!.issued));
    const [taken] = await db.select({ id: loans.id }).from(loans).where(and(eq(loans.concernId, concern.id), eq(loans.subHead, subHead))).limit(1);
    if (!taken) return subHead;
  }
  throw new ValidationError(
    `The next ${LOAN_SUB_HEAD_MAX_SKIP} ${concernCode} ${loanType.toLowerCase()} loan numbers are already used by imported loans. Ask an MD to raise the next number in Settings.`,
  );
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
