// Stage 6 (collection): what the morning list needs to know about a loan, from the engine — never a second calculation.
// Gold: the oldest unpaid due item (servicing engine) and the scheme's grace days. EMI: the oldest overdue instalment.
import { daysBetween, schemeConfigForAccrual } from '@mmgc/domain';
import type { DbOrTx } from '@mmgc/db';
import { loanDues } from './dues-provider';
import { duesOf, loadEmiLoan } from './emi-loans';
import { goldDues, goldEngineState, servicingLoan } from './servicing-state';

export interface CollectionFacts {
  loanId: string;
  loanType: string;
  /** The oldest due date still unpaid (on or before asOf); null when nothing is due. */
  oldestUnpaidDueDate: string | null;
  /** asOf − oldestUnpaidDueDate in days (0 when nothing is due). */
  daysOverdue: number;
  /** Gold: the scheme's grace days. EMI: 0 (the list's own EMI join days apply). */
  graceDays: number;
  /** Due now (interest + penal for gold; instalments + charges for EMI). */
  duePaise: bigint;
  /** Everything outstanding (principal included). */
  outstandingPaise: bigint;
}

export async function collectionFacts(db: DbOrTx, loanId: string, asOf: string): Promise<CollectionFacts> {
  const l = await servicingLoan(db, loanId);
  if (l.type === 'GOLD') {
    const s = await goldEngineState(db, l);
    const d = goldDues(s, asOf, 'ORDINARY');
    const oldest = d.detail.items.filter((i) => i.dueDate !== null && i.dueDate <= asOf && i.unpaidPaise > 0n)
      .map((i) => i.dueDate!).sort()[0] ?? null;
    return {
      loanId, loanType: l.type, oldestUnpaidDueDate: oldest, daysOverdue: oldest ? Math.max(0, daysBetween(oldest, asOf)) : 0,
      graceDays: schemeConfigForAccrual(s.scheme).graceDays, duePaise: d.interestDuePaise + d.penalDuePaise, outstandingPaise: d.totalPaise,
    };
  }
  const e = await loadEmiLoan(db, loanId);
  const d = duesOf(e, asOf);
  const oldest = [...d.overdue].sort((a, b) => a.dueDate.localeCompare(b.dueDate))[0] ?? null;
  const due = d.feesPaise + d.overdue.reduce((a, o) => a + o.principalPaise + o.interestPaise, 0n);
  const total = (await loanDues(db, loanId, asOf)).totalOutstandingPaise;
  return { loanId, loanType: l.type, oldestUnpaidDueDate: oldest?.dueDate ?? null, daysOverdue: oldest?.daysPastDue ?? 0, graceDays: 0, duePaise: due, outstandingPaise: total };
}

/** Stage 6 · D (reminders): the loan's due dates in [from, to] and its maturity (gold), from the engine only. */
export async function upcomingDueDates(db: DbOrTx, loanId: string, from: string, to: string): Promise<{ loanType: string; dueDates: string[]; maturity: string | null }> {
  const l = await servicingLoan(db, loanId);
  if (l.type === 'GOLD') {
    const s = await goldEngineState(db, l);
    const d = goldDues(s, to, 'ORDINARY');
    const dueDates = [...new Set(d.detail.items.filter((i) => i.dueDate !== null && i.dueDate >= from && i.dueDate <= to && i.unpaidPaise > 0n).map((i) => i.dueDate!))].sort();
    return { loanType: l.type, dueDates, maturity: d.detail.maturity ?? null };
  }
  const e = await loadEmiLoan(db, loanId);
  return { loanType: l.type, dueDates: e.schedule.filter((i) => i.dueDate >= from && i.dueDate <= to).map((i) => i.dueDate), maturity: null };
}

/** Stage 6 · F (ageing, DV 6.208): each unpaid amount past its due date, by due date — from the engine only. */
export async function overdueItems(db: DbOrTx, loanId: string, asOf: string): Promise<{ loanType: string; items: { dueDate: string; unpaidPaise: bigint; daysPastDue: number }[] }> {
  const l = await servicingLoan(db, loanId);
  if (l.type === 'GOLD') {
    const s = await goldEngineState(db, l);
    const d = goldDues(s, asOf, 'ORDINARY');
    const items = d.detail.items.filter((i) => i.dueDate !== null && i.dueDate < asOf && i.unpaidPaise > 0n)
      .map((i) => ({ dueDate: i.dueDate!, unpaidPaise: i.unpaidPaise, daysPastDue: daysBetween(i.dueDate!, asOf) }));
    // Penal interest due has no due date of its own: it ages with the oldest unpaid item.
    if (d.penalDuePaise > 0n && items.length > 0) items.sort((a, b) => a.dueDate.localeCompare(b.dueDate))[0]!.unpaidPaise += d.penalDuePaise;
    return { loanType: l.type, items };
  }
  const e = await loadEmiLoan(db, loanId);
  const d = duesOf(e, asOf);
  return { loanType: l.type, items: d.overdue.map((o) => ({ dueDate: o.dueDate, unpaidPaise: o.principalPaise + o.interestPaise, daysPastDue: o.daysPastDue })) };
}

/** Stage 6 · F (performance, DV 6.212): the full amount that fell due in [from, to] (paid or not), from the engine only. */
export async function amountFallingDue(db: DbOrTx, loanId: string, from: string, to: string): Promise<bigint> {
  const l = await servicingLoan(db, loanId);
  if (l.type === 'GOLD') {
    const d = goldDues(await goldEngineState(db, l), to, 'ORDINARY');
    return d.detail.items.filter((i) => i.dueDate !== null && i.dueDate >= from && i.dueDate <= to).reduce((a, i) => a + i.amountPaise, 0n);
  }
  const e = await loadEmiLoan(db, loanId);
  return e.schedule.filter((i) => i.dueDate >= from && i.dueDate <= to).reduce((a, i) => a + i.emiPaise, 0n);
}
