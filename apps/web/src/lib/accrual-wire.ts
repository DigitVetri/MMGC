// An Accrual (bigint money) crossing from a server component to a client one as plain strings, and back. The loan
// page's "Explain this amount" (client) renders the shared AccrualBreakdown from it.
import type { Accrual } from '@mmgc/domain';

type Wire<T> = { [K in keyof T]: T[K] extends bigint ? string : T[K] extends readonly (infer U)[] ? Wire<U>[] : T[K] };
export type AccrualWire = Wire<Omit<Accrual, 'breakdown'>> & { breakdown: Wire<Accrual['breakdown'][number]>[] };

const big = <T extends object>(o: T) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === 'bigint' ? v.toString() : v]));
const back = <T extends object>(o: T, keys: readonly string[]) =>
  Object.fromEntries(Object.entries(o).map(([k, v]) => [k, keys.includes(k) && typeof v === 'string' ? BigInt(v) : v]));

const TOP = ['principalPaise', 'interestPaise', 'penalPaise', 'roundingAdjustmentPaise', 'totalPaise'] as const;
const LINE = ['basePaise', 'amountPaise'] as const;

export function toAccrualWire(a: Accrual): AccrualWire {
  return { ...big(a), breakdown: a.breakdown.map((l) => big(l)) } as unknown as AccrualWire;
}

export function fromAccrualWire(w: AccrualWire): Accrual {
  return { ...back(w, TOP), breakdown: w.breakdown.map((l) => back(l, LINE)) } as unknown as Accrual;
}
