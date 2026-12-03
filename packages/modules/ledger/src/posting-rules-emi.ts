// Owner: 3b track E. EMI loan postings — pure, balanced (isBalanced). Keep the signatures (s3b-contracts-report.md appendix).
import { accountCode, type FeeKind, type LedgerEntryDraft, type LedgerTransactionDraft } from '@mmgc/domain';
import { ValidationError } from '@mmgc/platform';
import type { LoanPostingContext } from './posting-rules-payment';

/**
 * An EMI loan disbursal: DR loan principal / CR the payout's source account (net of any broken-period interest
 * deducted, which is CR interest income). kind DISBURSAL, source payout.
 */
export interface EmiDisbursalPostingInput extends LoanPostingContext {
  payoutId: string;
  principalPaise: bigint;
  deductedInterestPaise: bigint;
  sourceAccountCode: string;
}

/**
 * DR loan principal (the whole principal) / CR the payout's source account (what the customer receives) / CR interest
 * income (broken-period interest deducted from the payout — scheme brokenPeriodInterest DEDUCT_FROM_DISBURSAL, earned
 * at once; the line is left out when 0). Worked example (sample): principal ₹1,00,000, ₹690.41 deducted → DR 1,00,000 /
 * CR source 99,309.59 / CR interest income 690.41.
 */
export function postEmiDisbursal(input: EmiDisbursalPostingInput): LedgerTransactionDraft {
  if (input.principalPaise <= 0n) throw new ValidationError('An EMI loan pays out more than zero.');
  if (input.deductedInterestPaise < 0n || input.deductedInterestPaise >= input.principalPaise) {
    throw new ValidationError('The interest taken from the payout must be less than the loan amount.');
  }
  const line = (accountCodeOf: string, side: 'DR' | 'CR', amountPaise: bigint): LedgerEntryDraft => ({
    accountCode: accountCodeOf, side, amountPaise, loanId: input.loanId, memo: null,
  });
  const net = input.principalPaise - input.deductedInterestPaise;
  const entries = [
    line(accountCode.loanPrincipal(input.concernCode, input.loanType), 'DR', input.principalPaise),
    line(input.sourceAccountCode, 'CR', net),
    ...(input.deductedInterestPaise > 0n
      ? [{ ...line(accountCode.interestIncome(input.concernCode, input.loanType), 'CR', input.deductedInterestPaise), memo: 'Interest before the first EMI month, taken from the payout' }]
      : []),
  ];
  return {
    kind: 'DISBURSAL', businessDate: input.businessDate, narration: `EMI loan ${input.subHead} disbursed`,
    branchId: input.branchId, concernId: input.concernId, loanId: input.loanId, source: { type: 'payout', id: input.payoutId }, entries,
  };
}

/** An EMI charge (FEE_CHARGE event): DR fee receivable / CR fee income. kind FEE_CHARGE, source { type: 'loan_event', id }. */
export interface FeeChargePostingInput extends LoanPostingContext {
  loanEventId: string;
  fee: FeeKind;
  amountPaise: bigint;
}

const FEE_NAME: Record<FeeKind, string> = { LATE: 'Late charge', BOUNCE: 'Bounce charge', FORECLOSURE: 'Foreclosure charge' };

export function postFeeCharge(input: FeeChargePostingInput): LedgerTransactionDraft {
  if (input.amountPaise <= 0n) throw new ValidationError('A charge must be more than zero.');
  if (input.loanType === 'GOLD') throw new ValidationError('Charges are for EMI loans; a gold loan charges interest and penal.');
  const line = (code: string, side: 'DR' | 'CR'): LedgerEntryDraft => ({ accountCode: code, side, amountPaise: input.amountPaise, loanId: input.loanId, memo: null });
  return {
    kind: 'FEE_CHARGE', businessDate: input.businessDate, narration: `${FEE_NAME[input.fee]} on loan ${input.subHead}`,
    branchId: input.branchId, concernId: input.concernId, loanId: input.loanId, source: { type: 'loan_event', id: input.loanEventId },
    entries: [line(accountCode.feeReceivable(input.concernCode, input.loanType), 'DR'), line(accountCode.feeIncome(input.concernCode, input.loanType), 'CR')],
  };
}

/**
 * H (3b integration): EMI charges recognised as the DIFFERENCE (3a M-7) at a money event — late charges are derived from
 * the schedule and the payments and never stored (E), so the ledger books them when a payment (or month end) sees them:
 * DR fee receivable / CR fee income (negative after a reversal or a back-dated payment: the reverse). kind FEE_CHARGE,
 * source = the event that recognised them (one per source). Returns no draft for 0.
 */
export interface FeeRecognitionInput extends LoanPostingContext {
  feesPaise: bigint;
  source: { type: string; id: string };
}

export function postFeeRecognition(input: FeeRecognitionInput): LedgerTransactionDraft[] {
  if (input.feesPaise === 0n) return [];
  if (input.loanType === 'GOLD') throw new ValidationError('Charges are for EMI loans; a gold loan charges interest and penal.');
  const up = input.feesPaise > 0n;
  const abs = up ? input.feesPaise : -input.feesPaise;
  const line = (code: string, side: 'DR' | 'CR'): LedgerEntryDraft => ({ accountCode: code, side, amountPaise: abs, loanId: input.loanId, memo: null });
  const receivable = accountCode.feeReceivable(input.concernCode, input.loanType);
  const income = accountCode.feeIncome(input.concernCode, input.loanType);
  return [{
    kind: 'FEE_CHARGE', businessDate: input.businessDate,
    narration: up ? `Charges recognised on loan ${input.subHead}` : `Charges recognised earlier taken back on loan ${input.subHead}`,
    branchId: input.branchId, concernId: input.concernId, loanId: input.loanId, source: input.source,
    entries: up ? [line(receivable, 'DR'), line(income, 'CR')] : [line(income, 'DR'), line(receivable, 'CR')],
  }];
}
