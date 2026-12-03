// Owner: 3b track A. Posting rules of payments, interest recognition, customer credit and refunds — pure functions to a
// balanced draft (isBalanced). Replace the bodies, keep the signatures (s3b-contracts-report.md appendix).
import { accountCode, type LedgerEntryDraft, type LedgerTransactionDraft, type LoanType, type PaymentMode } from '@mmgc/domain';
import { ValidationError } from '@mmgc/platform';

/** Where a loan's postings go (accountCode dimensions) — every 3b posting rule takes it. */
export interface LoanPostingContext {
  loanId: string;
  subHead: string;
  concernId: string;
  concernCode: string;
  loanType: LoanType;
  branchId: string;
  /** YYYY-MM-DD (IST). */
  businessDate: string;
}

const MODE_WORD: Record<PaymentMode, string> = { CASH: 'cash', UPI: 'UPI', BANK: 'bank transfer' };

/** A line of a loan posting (every line carries the loan as its subledger dimension). */
const loanLine = (ctx: LoanPostingContext, code: string, side: 'DR' | 'CR', amountPaise: bigint): LedgerEntryDraft => ({
  accountCode: code, side, amountPaise, loanId: ctx.loanId, memo: null,
});

const nonNegative = (what: string, ...xs: bigint[]) => {
  if (xs.some((x) => x < 0n)) throw new ValidationError(`${what}: an amount cannot be negative.`);
};

/** The loan's buckets on the credit side (zero buckets left out), in a fixed order: interest, penal, fees, principal. */
function bucketCredits(
  ctx: LoanPostingContext, b: { interestPaise: bigint; penalPaise: bigint; principalPaise: bigint; feesPaise: bigint },
): LedgerEntryDraft[] {
  const out: LedgerEntryDraft[] = [];
  if (b.interestPaise > 0n) out.push(loanLine(ctx, accountCode.interestReceivable(ctx.concernCode, ctx.loanType), 'CR', b.interestPaise));
  if (b.penalPaise > 0n) out.push(loanLine(ctx, accountCode.penalReceivable(ctx.concernCode, ctx.loanType), 'CR', b.penalPaise));
  if (b.feesPaise > 0n) out.push(loanLine(ctx, accountCode.feeReceivable(ctx.concernCode, ctx.loanType), 'CR', b.feesPaise));
  if (b.principalPaise > 0n) out.push(loanLine(ctx, accountCode.loanPrincipal(ctx.concernCode, ctx.loanType), 'CR', b.principalPaise));
  return out;
}

/**
 * A counter payment: DR the receiving account (cash of the branch / bank) for the amount; CR principal, interest
 * receivable, penal receivable, fee receivable per the split, and customer payable for an excess held as credit.
 * kind PAYMENT, source { type: 'payment', id: paymentId }.
 */
export interface PaymentPostingInput extends LoanPostingContext {
  paymentId: string;
  receiptNo: string;
  mode: PaymentMode;
  /** accountCode.cash(branchCode) or accountCode.bank(id). */
  receivingAccountCode: string;
  interestPaise: bigint;
  penalPaise: bigint;
  principalPaise: bigint;
  feesPaise: bigint;
  /** Held as customer credit (CR customer payable); 0 when none. */
  creditPaise: bigint;
}
export function postPayment(input: PaymentPostingInput): LedgerTransactionDraft {
  nonNegative('A payment', input.interestPaise, input.penalPaise, input.principalPaise, input.feesPaise, input.creditPaise);
  const amount = input.interestPaise + input.penalPaise + input.principalPaise + input.feesPaise + input.creditPaise;
  if (amount <= 0n) throw new ValidationError('A payment must be for more than zero.');
  const entries: LedgerEntryDraft[] = [loanLine(input, input.receivingAccountCode, 'DR', amount), ...bucketCredits(input, input)];
  if (input.creditPaise > 0n) entries.push(loanLine(input, accountCode.customerPayable(input.concernCode), 'CR', input.creditPaise));
  return {
    kind: 'PAYMENT',
    businessDate: input.businessDate,
    narration: `Receipt ${input.receiptNo} on loan ${input.subHead} (${MODE_WORD[input.mode]})`,
    branchId: input.branchId,
    concernId: input.concernId,
    loanId: input.loanId,
    source: { type: 'payment', id: input.paymentId },
    entries,
  };
}

/**
 * Interest (and penal) recognised up to an event: the DIFFERENCE interestToRecognise(engine interest, receivable so far)
 * — never the pending figure again (3a money M-7). DR interest receivable / CR interest income (INTEREST_CHARGE), DR
 * penal receivable / CR penal income (PENAL_CHARGE); null when there is nothing to recognise. Source { type, id } =
 * the event or month-end run that recognised it.
 *
 * A negative figure (a reversal or a back-dated payment re-derived the past; a few paise between the buckets under
 * PER_STATEMENT — engine interestToRecognise) reverses that much recognition: DR income / CR receivable. A bucket of 0
 * gives no draft, so the result has 0, 1 or 2 drafts (interest first).
 */
export interface InterestRecognitionInput extends LoanPostingContext {
  interestPaise: bigint;
  penalPaise: bigint;
  source: { type: string; id: string };
}
export function postInterestRecognition(input: InterestRecognitionInput): LedgerTransactionDraft[] {
  const out: LedgerTransactionDraft[] = [];
  const one = (kind: 'INTEREST_CHARGE' | 'PENAL_CHARGE', paise: bigint, receivable: string, income: string, word: string) => {
    if (paise === 0n) return;
    const up = paise > 0n;
    const abs = up ? paise : -paise;
    out.push({
      kind,
      businessDate: input.businessDate,
      narration: up ? `${word} recognised on loan ${input.subHead}` : `${word} recognised earlier taken back on loan ${input.subHead}`,
      branchId: input.branchId,
      concernId: input.concernId,
      loanId: input.loanId,
      source: input.source,
      entries: up
        ? [loanLine(input, receivable, 'DR', abs), loanLine(input, income, 'CR', abs)]
        : [loanLine(input, income, 'DR', abs), loanLine(input, receivable, 'CR', abs)],
    });
  };
  one('INTEREST_CHARGE', input.interestPaise, accountCode.interestReceivable(input.concernCode, input.loanType),
    accountCode.interestIncome(input.concernCode, input.loanType), 'Interest');
  one('PENAL_CHARGE', input.penalPaise, accountCode.penalReceivable(input.concernCode, input.loanType),
    accountCode.penalIncome(input.concernCode, input.loanType), 'Penal interest');
  return out;
}

/** Customer credit applied to a loan (an approved CREDIT_ADJUSTMENT): DR customer payable / CR the loan's buckets per the split. */
export interface CreditAdjustmentPostingInput extends LoanPostingContext {
  requestId: string;
  interestPaise: bigint;
  penalPaise: bigint;
  principalPaise: bigint;
  feesPaise: bigint;
}
export function postCreditAdjustment(input: CreditAdjustmentPostingInput): LedgerTransactionDraft {
  nonNegative('A credit adjustment', input.interestPaise, input.penalPaise, input.principalPaise, input.feesPaise);
  const amount = input.interestPaise + input.penalPaise + input.principalPaise + input.feesPaise;
  if (amount <= 0n) throw new ValidationError('A credit adjustment must be for more than zero.');
  return {
    kind: 'ADJUSTMENT',
    businessDate: input.businessDate,
    narration: `Customer credit applied to loan ${input.subHead}`,
    branchId: input.branchId,
    concernId: input.concernId,
    loanId: input.loanId,
    source: { type: 'request', id: input.requestId },
    entries: [loanLine(input, accountCode.customerPayable(input.concernCode), 'DR', amount), ...bucketCredits(input, input)],
  };
}

/** A refund of customer credit (REFUND payout): DR customer payable / CR the payout's source account. kind REFUND, source payout. */
export interface RefundPostingInput {
  concernId: string;
  concernCode: string;
  branchId: string;
  businessDate: string;
  payoutId: string;
  amountPaise: bigint;
  sourceAccountCode: string;
}
export function postRefund(input: RefundPostingInput): LedgerTransactionDraft {
  if (input.amountPaise <= 0n) throw new ValidationError('A refund must be for more than zero.');
  const line = (code: string, side: 'DR' | 'CR'): LedgerEntryDraft => ({ accountCode: code, side, amountPaise: input.amountPaise, loanId: null, memo: null });
  return {
    kind: 'REFUND',
    businessDate: input.businessDate,
    narration: 'Customer credit refunded',
    branchId: input.branchId,
    concernId: input.concernId,
    loanId: null,
    source: { type: 'payout', id: input.payoutId },
    entries: [line(accountCode.customerPayable(input.concernCode), 'DR'), line(input.sourceAccountCode, 'CR')],
  };
}

/**
 * Track A (spec §2.10, 3a money I-2): an imported loan's opening balance corrected by an approved OPENING_CORRECTION
 * (its ADJUSTMENT_OUT / ADJUSTMENT_IN event). UP (the sheet was too low): DR loan principal / DR interest receivable
 * / CR opening equity; DOWN (too high): the mirror. The interest part is only the sheet's own pending interest — the
 * engine's interest on the corrected principal since the import is recognised later as the difference (M-7).
 * kind ADJUSTMENT, source { type: 'loan_event', id: the adjustment event }.
 */
export interface OpeningCorrectionPostingInput extends LoanPostingContext {
  loanEventId: string;
  direction: 'UP' | 'DOWN';
  principalPaise: bigint;
  interestPaise: bigint;
}
export function postOpeningCorrection(input: OpeningCorrectionPostingInput): LedgerTransactionDraft {
  nonNegative('An opening correction', input.principalPaise, input.interestPaise);
  const total = input.principalPaise + input.interestPaise;
  if (total <= 0n) throw new ValidationError('An opening correction must change some money.');
  const loanSide = input.direction === 'UP' ? 'DR' : 'CR';
  const equitySide = input.direction === 'UP' ? 'CR' : 'DR';
  const entries: LedgerEntryDraft[] = [];
  if (input.principalPaise > 0n) entries.push(loanLine(input, accountCode.loanPrincipal(input.concernCode, input.loanType), loanSide, input.principalPaise));
  if (input.interestPaise > 0n) entries.push(loanLine(input, accountCode.interestReceivable(input.concernCode, input.loanType), loanSide, input.interestPaise));
  entries.push(loanLine(input, accountCode.openingEquity(input.concernCode), equitySide, total));
  return {
    kind: 'ADJUSTMENT',
    businessDate: input.businessDate,
    narration: `Opening balance of imported loan ${input.subHead} corrected ${input.direction === 'UP' ? 'up' : 'down'}`,
    branchId: input.branchId,
    concernId: input.concernId,
    loanId: input.loanId,
    source: { type: 'loan_event', id: input.loanEventId },
    entries,
  };
}

/**
 * Stage 6 · F — an approved waiver, posted with the payment it went with (DV 6.200): DR interest waived (interest +
 * penal) / CR interest receivable and penal receivable. Interest is recognised first (the payment's recognition), so
 * the receivables hold what is waived. kind WAIVER, source { type: 'request', id: the WAIVER request } (posted once).
 */
export interface WaiverPostingInput extends LoanPostingContext {
  requestId: string;
  requestRef: string;
  interestPaise: bigint;
  penalPaise: bigint;
}
export function postWaiver(input: WaiverPostingInput): LedgerTransactionDraft {
  nonNegative('A waiver', input.interestPaise, input.penalPaise);
  const amount = input.interestPaise + input.penalPaise;
  if (amount <= 0n) throw new ValidationError('A waiver must be for more than zero.');
  return {
    kind: 'WAIVER',
    businessDate: input.businessDate,
    narration: `Waiver ${input.requestRef} on loan ${input.subHead}`,
    branchId: input.branchId,
    concernId: input.concernId,
    loanId: input.loanId,
    source: { type: 'request', id: input.requestId },
    entries: [
      loanLine(input, accountCode.interestWaived(input.concernCode, input.loanType), 'DR', amount),
      ...bucketCredits(input, { interestPaise: input.interestPaise, penalPaise: input.penalPaise, principalPaise: 0n, feesPaise: 0n }),
    ],
  };
}
