// M2 final fixes (I-2, I-9): an EMI loan's figures from its stored rows — ONE derivation shared by @mmgc/lending
// (loadEmiLoan: the counter, the loan page, receipts) and @mmgc/customers (deriveLoanBalances: the customers list, the
// Customer 360, the loans list / export). Pure; bigint paise.
import { emiDues, type EmiDues, type EmiFeeChargeLike, type EmiPaymentLike } from './emi-dues';
import type { EmiInstalment, EmiSchemeConfig } from './emi';
import type { LoanBalance } from './loan-balance';
import { emiPaymentPayloadSchema } from './servicing-payloads';
import { adjustmentInPayloadSchema, feeChargePayloadSchema } from './servicing-events';

/** One stored instalment (emi_instalments of the latest schedule version). */
export interface EmiInstalmentRow {
  no: number;
  dueDate: string;
  principalPaise: bigint;
  interestPaise: bigint;
  emiPaise: bigint;
}

/** One loan event as stored (PAYMENT, ADJUSTMENT_IN credit, FEE_CHARGE, REVERSAL and CLOSURE are read; others are ignored). */
export interface EmiEventRow {
  id: string;
  kind: string;
  eventDate: string;
  payload: unknown;
}

export interface EmiLoanInputs {
  schedule: EmiInstalment[];
  /** Live (not reversed) payments and credit adjustments, in event order. */
  payments: EmiPaymentLike[];
  /** Live (not reversed) stored charges. */
  fees: EmiFeeChargeLike[];
  /** I-9: the date of the loan's CLOSURE (null while open) — nothing is due on a closed loan after it. */
  closedOn: string | null;
}

/** The schedule (opening / closing balances rebuilt from the rows), live payments and charges, and the closure date. */
export function emiLoanInputs(rows: readonly EmiInstalmentRow[], events: readonly EmiEventRow[]): EmiLoanInputs {
  let open = rows.reduce((t, r) => t + r.principalPaise, 0n);
  const schedule: EmiInstalment[] = [...rows].sort((a, b) => a.no - b.no).map((r) => {
    const row = { no: r.no, dueDate: r.dueDate, openingPaise: open, interestPaise: r.interestPaise, principalPaise: r.principalPaise, emiPaise: r.emiPaise, closingPaise: open - r.principalPaise };
    open -= r.principalPaise;
    return row;
  });
  const reversed = new Set(events.filter((e) => e.kind === 'REVERSAL').map((e) => (e.payload as { reversesEventId?: string } | null)?.reversesEventId));
  const payments: EmiPaymentLike[] = [];
  const fees: EmiFeeChargeLike[] = [];
  let closedOn: string | null = null;
  for (const e of events) {
    if (reversed.has(e.id)) continue;
    if (e.kind === 'PAYMENT') {
      const pl = emiPaymentPayloadSchema.parse(e.payload);
      payments.push({ date: e.eventDate, feesPaise: BigInt(pl.split.feesPaise), interestPaise: BigInt(pl.split.interestPaise), principalPaise: BigInt(pl.split.principalPaise) });
    } else if (e.kind === 'FEE_CHARGE') {
      const pl = feeChargePayloadSchema.parse(e.payload);
      fees.push({ date: e.eventDate, feeKind: pl.feeKind, amountPaise: BigInt(pl.amountPaise) });
    } else if (e.kind === 'ADJUSTMENT_IN') {
      // M2 I-11: the customer's credit applied by an approved adjustment settles the buckets like a payment.
      const pl = adjustmentInPayloadSchema.parse(e.payload);
      if (pl.reason === 'CUSTOMER_CREDIT') {
        payments.push({ date: e.eventDate, feesPaise: BigInt(pl.feesPaise ?? '0'), interestPaise: BigInt(pl.split.interestPaise), principalPaise: BigInt(pl.split.principalPaise) });
      }
    } else if (e.kind === 'CLOSURE') {
      closedOn = e.eventDate;
    }
  }
  return { schedule, payments, fees, closedOn };
}

/** I-9: the day an EMI loan's dues are worked out for — `asOf`, but never after its closure. */
export const emiDuesDate = (closedOn: string | null, asOf: string): string => (closedOn !== null && closedOn < asOf ? closedOn : asOf);

/** The loan's EMI dues as of `asOf` (capped at its closure). Throws EmiRuleRequiredError like emiDues. */
export function emiLoanDuesOf(inputs: EmiLoanInputs, config: EmiSchemeConfig, asOf: string): EmiDues {
  return emiDues(inputs.schedule, inputs.payments, inputs.fees, emiDuesDate(inputs.closedOn, asOf), config);
}

/**
 * I-2: an EMI loan's balance as the customer screens show it (LoanBalance: total = principal + interest + penal):
 * principal = what is still to repay (all of it, due or not), interest = the interest of the EMIs due and unpaid,
 * penal = the charges due (late / bounce / foreclosure charges — charges for lateness, shown with the interest due).
 */
export function emiLoanBalance(inputs: EmiLoanInputs, config: EmiSchemeConfig, asOf: string): { balance: LoanBalance; dues: EmiDues } {
  const d = emiLoanDuesOf(inputs, config, asOf);
  const last = inputs.payments.at(-1);
  return {
    dues: d,
    balance: {
      principalPaise: d.principalOutstandingPaise, interestPaise: d.interestDuePaise, penalPaise: d.feesPaise,
      totalPaise: d.principalOutstandingPaise + d.interestDuePaise + d.feesPaise, asOf: d.asOf, monthsDue: d.overdue.length,
      lastPaidDate: last?.date ?? null, lastPaidPaise: last ? last.feesPaise + last.interestPaise + last.principalPaise : null,
    },
  };
}
