// Owner: 3a track A. How a payment is split across the dues, in the scheme's allocationOrder (used by 3b payments).
import { ALLOCATION_BUCKETS, type AllocationBucket } from './scheme-v2';

export type AllocationDues = Record<AllocationBucket, bigint>;

export interface PaymentAllocation extends AllocationDues {
  /** What is left after every due is paid (the caller decides: refuse, or hold as customer payable). */
  excessPaise: bigint;
}

/**
 * Splits `amountPaise` over the dues in `order` (scheme allocationOrder, e.g. INTEREST → PENAL → PRINCIPAL): each bucket
 * takes as much as it is owed before the next gets anything. Exact — no rounding; the parts always add up to the amount.
 */
export function allocatePayment(amountPaise: bigint, dues: AllocationDues, order: readonly AllocationBucket[]): PaymentAllocation {
  if (amountPaise < 0n) throw new RangeError('A payment cannot be negative.');
  if (order.length !== 3 || new Set(order).size !== 3 || !order.every((b) => (ALLOCATION_BUCKETS as readonly string[]).includes(b))) {
    throw new RangeError('The allocation order must list interest, penal and principal once each.');
  }
  for (const b of ALLOCATION_BUCKETS) if (typeof dues[b] !== 'bigint') throw new RangeError(`The ${b.toLowerCase()} due is missing.`);
  const out: PaymentAllocation = { INTEREST: 0n, PENAL: 0n, PRINCIPAL: 0n, excessPaise: 0n };
  let left = amountPaise;
  for (const bucket of order) {
    const due = dues[bucket];
    if (due < 0n) throw new RangeError('A due amount cannot be negative.');
    const take = left < due ? left : due;
    out[bucket] = take;
    left -= take;
  }
  out.excessPaise = left;
  return out;
}
