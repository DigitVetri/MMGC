import { z } from 'zod';
import { isIsoDate } from './dates';
import { paiseString } from './validators';

export const LOAN_STATUSES = ['OPEN', 'REVIEW', 'CLOSED'] as const;
export type LoanStatus = (typeof LOAN_STATUSES)[number];

export const LOAN_SOURCES = ['NATIVE', 'IMPORT'] as const;
export type LoanSource = (typeof LOAN_SOURCES)[number];

/**
 * Every loan event kind (parent spec §4.2). Stage 2 writes only OPENING_BALANCE (from the import);
 * the rest are booked from Stage 3 on.
 */
export const LOAN_EVENT_KINDS = [
  'OPENING_BALANCE', 'DISBURSAL', 'INTEREST_CHARGE', 'PAYMENT', 'TOP_UP', 'PART_RELEASE', 'RENEWAL',
  'PENAL_CHARGE', 'WAIVER', 'ADJUSTMENT_IN', 'ADJUSTMENT_OUT', 'CLOSURE',
] as const;
export type LoanEventKind = (typeof LOAN_EVENT_KINDS)[number];

const isoDate = z.string().refine(isIsoDate, 'Enter a date as YYYY-MM-DD');

/** loan_events.payload for OPENING_BALANCE. Pending principal/interest live in the event's money columns. */
export const openingBalancePayloadSchema = z.object({
  monthsDue: z.number().int().min(0).nullable(),
  lastPaidDate: isoDate.nullable(),
  lastPaidPaise: paiseString.nullable(),
});
export type OpeningBalancePayload = z.infer<typeof openingBalancePayloadSchema>;

/** The shape deriveLoanBalance needs (a loan_events row fits). */
export interface LoanEventLike {
  /** Per-loan order, 1, 2, 3 … */
  seq: number;
  kind: LoanEventKind;
  /** Business date (YYYY-MM-DD, IST). For OPENING_BALANCE: the as-of date. */
  eventDate: string;
  principalPaise: bigint;
  interestPaise: bigint;
  payload: unknown;
}

export interface LoanBalance {
  principalPaise: bigint;
  interestPaise: bigint;
  /** principal + interest */
  totalPaise: bigint;
  /** Date the balance is valid for (latest event date), null with no events. */
  asOf: string | null;
  monthsDue: number | null;
  lastPaidDate: string | null;
  lastPaidPaise: bigint | null;
}

export class LoanEventError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LoanEventError';
  }
}

/** A loan's balances, derived from its events — never stored as editable fields. */
export function deriveLoanBalance(events: readonly LoanEventLike[]): LoanBalance {
  const b: LoanBalance = {
    principalPaise: 0n, interestPaise: 0n, totalPaise: 0n, asOf: null, monthsDue: null, lastPaidDate: null, lastPaidPaise: null,
  };
  let opened = false;
  for (const e of [...events].sort((x, y) => x.seq - y.seq)) {
    switch (e.kind) {
      case 'OPENING_BALANCE': {
        if (opened) throw new LoanEventError('A loan can have only one opening balance.');
        if (e.principalPaise < 0n || e.interestPaise < 0n) throw new LoanEventError('An opening balance cannot be negative.');
        const p = openingBalancePayloadSchema.safeParse(e.payload);
        if (!p.success) throw new LoanEventError('The opening balance details could not be read.');
        opened = true;
        b.principalPaise = e.principalPaise;
        b.interestPaise = e.interestPaise;
        b.asOf = e.eventDate;
        b.monthsDue = p.data.monthsDue;
        b.lastPaidDate = p.data.lastPaidDate;
        b.lastPaidPaise = p.data.lastPaidPaise === null ? null : BigInt(p.data.lastPaidPaise);
        break;
      }
      default:
        throw new LoanEventError(`Loan event ${e.kind} is not supported yet (Stage 3).`);
    }
  }
  b.totalPaise = b.principalPaise + b.interestPaise;
  return b;
}
