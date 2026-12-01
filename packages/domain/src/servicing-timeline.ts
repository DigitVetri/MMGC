// Owner: 3b engine. Loan events → the engine's timeline (not exported from the package index: everything that charges
// money goes through accrue() / servicingDues(), which refuse non-bookable scheme versions first).
import type { z } from 'zod';
import { addDays, isIsoDate } from './dates';
import type { AccrueOptions, ServicingComputation } from './interest';
import { computeServicing, type AccrualTimeline, type ClosureMark, type ExtraCharge, type PrincipalChange, type Settlement, type TopUpTranche } from './interest-engine';
import { LoanEventError, openingBalancePayloadSchema, type LoanEventLike } from './loan-balance';
import type { SchemeConfigV2 } from './scheme-v2';
import {
  NOT_REVERSIBLE_KINDS, adjustmentInPayloadSchema, adjustmentOutPayloadSchema, closurePayloadSchema, eventColumnsFor, partReleasePayloadSchema,
  paymentPayloadSchema, renewalPayloadSchema, reversalPayloadSchema, topUpPayloadSchema, type ServicingEventKind,
} from './servicing-events';

function parse<T>(schema: z.ZodType<T>, payload: unknown, what: string): T {
  const r = schema.safeParse(payload);
  if (!r.success) throw new LoanEventError(`The ${what} details could not be read.`);
  return r.data;
}

/** The row's money columns must repeat its payload (eventColumnsFor). */
function checkColumns(e: LoanEventLike, kind: ServicingEventKind): void {
  const cols = eventColumnsFor(kind, e.payload);
  if (e.principalPaise !== cols.principalPaise || e.interestPaise !== cols.interestPaise) {
    throw new LoanEventError('A loan event’s amounts do not match its details.');
  }
}

const ADJUSTMENT_LABELS = {
  CUSTOMER_CREDIT: 'Customer credit applied', OPENING_CORRECTION: 'Opening balance corrected', PURCHASE_SETTLEMENT: 'Gold purchase settled the loan',
} as const;

interface Building {
  start: string;
  openedOn: string;
  anchor: string;
  openingInterestPaise: bigint;
  minimumDaysFrom: string | null;
  changes: PrincipalChange[];
  settlements: Settlement[];
  extraCharges: ExtraCharge[];
  topUps: TopUpTranche[];
  closure: ClosureMark | null;
}

/**
 * The principal timeline of a loan's events. A loan starts with a DISBURSAL (native), an OPENING_BALANCE (imported:
 * interest from the next day, MMGC 5.1) or a RENEWAL IN (a renewed loan). Reversed events (and the REVERSALs) are left
 * out first; then the servicing events add changes, settlements, charges, top-ups and the closure.
 */
export function timelineFromEvents(events: readonly LoanEventLike[], anchor: AccrueOptions['openingAnchor']): AccrualTimeline | null {
  const sorted = [...events].sort((x, y) => x.seq - y.seq);
  for (const e of sorted) if (!isIsoDate(e.eventDate)) throw new LoanEventError('A loan event has no valid date.');

  // Reversals: the reversed event is left out entirely — the balance is re-derived, never patched.
  const byId = new Map(sorted.filter((e) => e.id !== undefined).map((e) => [e.id!, e]));
  const reversed = new Set<string>();
  for (const e of sorted) {
    if (e.kind !== 'REVERSAL') continue;
    const p = parse(reversalPayloadSchema, e.payload, 'reversal');
    checkColumns(e, 'REVERSAL');
    const target = byId.get(p.reversesEventId);
    if (!target) throw new LoanEventError('A reversal names an event this loan does not have.');
    const startOfRenewal = target.kind === 'RENEWAL' && renewalPayloadSchema.safeParse(target.payload).data?.direction === 'IN';
    if ((NOT_REVERSIBLE_KINDS as readonly string[]).includes(target.kind) || startOfRenewal) {
      throw new LoanEventError('The start of a loan, or a reversal, cannot be reversed.');
    }
    if (reversed.has(p.reversesEventId)) throw new LoanEventError('An event can be reversed only once.');
    if (target.seq > e.seq || target.eventDate > e.eventDate) throw new LoanEventError('A reversal must come after the event it reverses.');
    reversed.add(p.reversesEventId);
  }
  const live = sorted.filter((e) => e.kind !== 'REVERSAL' && !(e.id !== undefined && reversed.has(e.id)));

  let t: Building | null = null;
  const fresh = (start: string, openedOn: string, from: string, minimumDaysFrom: string | null, openingInterestPaise: bigint, change: bigint): Building => ({
    start, openedOn, anchor: from, openingInterestPaise, minimumDaysFrom,
    changes: change > 0n ? [{ date: openedOn, deltaPaise: change }] : [], settlements: [], extraCharges: [], topUps: [], closure: null,
  });
  for (const e of live) {
    if (t?.closure) throw new LoanEventError('This loan is closed: nothing can be recorded after its closure (reverse the closure first).');
    if (t && e.eventDate < t.openedOn) throw new LoanEventError('A loan event is dated before the loan started.');
    const starts = e.kind === 'DISBURSAL' || e.kind === 'OPENING_BALANCE'
      || (e.kind === 'RENEWAL' && renewalPayloadSchema.safeParse(e.payload).data?.direction === 'IN');
    if (starts && t) throw new LoanEventError('A loan starts with one disbursal, opening balance or renewal, not two.');
    if (!starts && !t) throw new LoanEventError('A loan starts with a disbursal, an opening balance or a renewal.');
    switch (e.kind) {
      case 'DISBURSAL': {
        if (e.principalPaise <= 0n) throw new LoanEventError('A disbursal must pay out more than zero.');
        if (e.interestPaise !== 0n) throw new LoanEventError('A disbursal cannot carry interest.');
        t = fresh(e.eventDate, e.eventDate, e.eventDate, e.eventDate, 0n, e.principalPaise);
        break;
      }
      case 'OPENING_BALANCE': {
        if (e.principalPaise < 0n || e.interestPaise < 0n) throw new LoanEventError('An opening balance cannot be negative.');
        if (!openingBalancePayloadSchema.safeParse(e.payload).success) throw new LoanEventError('The opening balance details could not be read.');
        if (!anchor) {
          throw new LoanEventError('Choose whether this imported loan counts its months and due dates from the import date or from the original loan date.');
        }
        let from = e.eventDate;
        if (anchor.kind === 'ORIGINAL_LOAN_DATE') {
          if (!isIsoDate(anchor.loanDate)) throw new LoanEventError('This imported loan has no original loan date; count from the import date instead.');
          if (anchor.loanDate > e.eventDate) throw new LoanEventError('The original loan date cannot be after the opening balance date.');
          from = anchor.loanDate;
        }
        // MMGC 5.1: the sheet's pending interest includes the import day, so new interest starts the next day.
        t = fresh(addDays(e.eventDate, 1), e.eventDate, from, anchor.kind === 'ORIGINAL_LOAN_DATE' ? from : null, e.interestPaise, e.principalPaise);
        break;
      }
      case 'RENEWAL': {
        const p = parse(renewalPayloadSchema, e.payload, 'renewal');
        checkColumns(e, 'RENEWAL');
        if (p.direction === 'IN') {
          // A renewed loan: like a disbursal of the carried principal; interest is never carried (MMGC 1.5).
          t = fresh(e.eventDate, e.eventDate, e.eventDate, e.eventDate, 0n, BigInt(p.principalPaise));
        } else {
          t!.changes.push({ date: e.eventDate, deltaPaise: -BigInt(p.principalPaise), kind: 'REPAY' });
        }
        break;
      }
      case 'PAYMENT': {
        const p = parse(paymentPayloadSchema, e.payload, 'payment');
        checkColumns(e, 'PAYMENT');
        const principal = BigInt(p.split.principalPaise);
        t!.settlements.push({
          date: e.eventDate, seq: e.seq, kind: 'PAYMENT', interestPaise: BigInt(p.split.interestPaise), penalPaise: BigInt(p.split.penalPaise),
          principalPaise: principal, label: `Payment (${p.mode})`,
        });
        if (principal > 0n) t!.changes.push({ date: e.eventDate, deltaPaise: -principal, kind: 'REPAY' });
        break;
      }
      case 'ADJUSTMENT_IN': {
        const p = parse(adjustmentInPayloadSchema, e.payload, 'adjustment');
        checkColumns(e, 'ADJUSTMENT_IN');
        const principal = BigInt(p.split.principalPaise);
        t!.settlements.push({
          date: e.eventDate, seq: e.seq, kind: 'ADJUSTMENT', interestPaise: BigInt(p.split.interestPaise), penalPaise: BigInt(p.split.penalPaise),
          principalPaise: principal, label: ADJUSTMENT_LABELS[p.reason],
        });
        if (principal > 0n) t!.changes.push({ date: e.eventDate, deltaPaise: -principal, kind: 'REPAY' });
        break;
      }
      case 'ADJUSTMENT_OUT': {
        const p = parse(adjustmentOutPayloadSchema, e.payload, 'adjustment');
        checkColumns(e, 'ADJUSTMENT_OUT');
        if (p.principalPaise !== '0') t!.changes.push({ date: e.eventDate, deltaPaise: BigInt(p.principalPaise), kind: 'INCREASE' });
        if (p.interestPaise !== '0') t!.extraCharges.push({ date: e.eventDate, seq: e.seq, interestPaise: BigInt(p.interestPaise), label: ADJUSTMENT_LABELS[p.reason] });
        break;
      }
      case 'TOP_UP': {
        const p = parse(topUpPayloadSchema, e.payload, 'top-up');
        checkColumns(e, 'TOP_UP');
        const interest = BigInt(p.settled.interestPaise);
        const penal = BigInt(p.settled.penalPaise);
        if (interest + penal > 0n) {
          t!.settlements.push({
            date: e.eventDate, seq: e.seq, kind: 'TOP_UP_DEDUCTION', interestPaise: interest, penalPaise: penal, principalPaise: 0n,
            label: 'Interest taken from the top-up',
          });
        }
        t!.changes.push({ date: e.eventDate, deltaPaise: BigInt(p.amountPaise), kind: 'INCREASE' });
        t!.topUps.push({
          date: e.eventDate, amountPaise: BigInt(p.amountPaise), restartTenure: p.rules.tenure === 'RESTART_FROM_TOPUP',
          minimumDays: p.rules.minimumDaysOnTopUp === 'APPLY',
        });
        break;
      }
      case 'PART_RELEASE':
        parse(partReleasePayloadSchema, e.payload, 'part release');
        checkColumns(e, 'PART_RELEASE');
        break;
      case 'CLOSURE': {
        const p = parse(closurePayloadSchema, e.payload, 'closure');
        checkColumns(e, 'CLOSURE');
        t!.closure = { date: e.eventDate, closing: p.closingRules === 'APPLY' };
        break;
      }
      case 'FEE_CHARGE':
        throw new LoanEventError('Fee charges apply to EMI loans only, not to a gold loan.');
      default:
        throw new LoanEventError(`Loan event ${e.kind} is not part of loan servicing.`);
    }
  }
  return t;
}

/** The servicing state of a loan (accrual + detail), or null with no events. The config must be bookable. */
export function servicingComputation(
  events: readonly LoanEventLike[], config: SchemeConfigV2, asOf: string, opts?: AccrueOptions,
): ServicingComputation | null {
  const timeline = timelineFromEvents(events, opts?.openingAnchor);
  if (!timeline) return null;
  return computeServicing(timeline, config, asOf, opts?.closing ?? false);
}
