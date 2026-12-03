import { z } from 'zod';
import { isIsoDate } from './dates';
import { paiseString } from './validators';
import type { EngineEventKind } from './servicing-events';

export const LOAN_STATUSES = ['OPEN', 'REVIEW', 'CLOSED'] as const;
export type LoanStatus = (typeof LOAN_STATUSES)[number];

export const LOAN_SOURCES = ['NATIVE', 'IMPORT'] as const;
export type LoanSource = (typeof LOAN_SOURCES)[number];

/**
 * Every loan event kind (parent spec §4.2). Stage 2 writes only OPENING_BALANCE (from the import);
 * the rest are booked from Stage 3 on. Stage 3b appends REVERSAL (an approved reversal of a servicing event — the
 * reversed event is left out of the derivation from then on) and FEE_CHARGE (EMI late / bounce / foreclosure charges).
 * Postgres enums only grow at the end.
 */
export const LOAN_EVENT_KINDS = [
  'OPENING_BALANCE', 'DISBURSAL', 'INTEREST_CHARGE', 'PAYMENT', 'TOP_UP', 'PART_RELEASE', 'RENEWAL',
  'PENAL_CHARGE', 'WAIVER', 'ADJUSTMENT_IN', 'ADJUSTMENT_OUT', 'CLOSURE',
  'REVERSAL', 'FEE_CHARGE',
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

/** The shape loanBalance needs (a loan_events row fits). */
export interface LoanEventLike {
  /** loan_events.id — needed when the loan has a REVERSAL (it names the reversed event by id). */
  id?: string;
  /** Per-loan order, 1, 2, 3 … */
  seq: number;
  /** A stored kind, or one of the two 3b kinds (REVERSAL, FEE_CHARGE) the schema agent adds to the enum. */
  kind: EngineEventKind;
  /** Business date (YYYY-MM-DD, IST). For OPENING_BALANCE: the as-of date. */
  eventDate: string;
  principalPaise: bigint;
  interestPaise: bigint;
  payload: unknown;
}

export interface LoanBalance {
  principalPaise: bigint;
  interestPaise: bigint;
  /** Penal interest (accrued native / anchored imported loans; 0 for an imported balance as of its sheet). */
  penalPaise: bigint;
  /** principal + interest + penal */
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

/**
 * A money rule the loan needs and nobody has given yet (money review, 2 Dec: rules the PDF and MMGC's answers do not
 * state are explicit inputs with no default). The engine refuses rather than guess; loanBalance shows UNREADABLE EVENTS.
 * `rule` names the missing input (e.g. 'partMonthAfterByDays').
 */
export class EngineRuleRequiredError extends LoanEventError {
  constructor(readonly rule: string, message: string) {
    super(message);
    this.name = 'EngineRuleRequiredError';
  }
}
