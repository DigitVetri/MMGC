// Owner: 3b track D. Gold purchase posting — pure, balanced. Replace the body, keep the signature.
import { accountCode, type LedgerEntryDraft, type LedgerTransactionDraft, type PurchaseDeductionAccounting } from '@mmgc/domain';
import { ValidationError } from '@mmgc/platform';

/**
 * A purchase: DR stock gold (accountCode.stockGold(branch)) at cost per purchase.deductionAccounting (PRICE_REDUCTION:
 * value − deductions; FEE_INCOME: value, with CR fee income for the deductions) / CR the loan's buckets for the
 * settlement (when the lot was pledged to a loan) / CR the payout's source account for the net (DR when the customer
 * pays a shortfall). kind GOLD_PURCHASE, source { type: 'gold_purchase', id }.
 */
export interface GoldPurchasePostingInput {
  purchaseId: string;
  purchaseRef: string;
  branchId: string;
  branchCode: string;
  concernId: string | null;
  concernCode: string | null;
  businessDate: string;
  goldValuePaise: bigint;
  deductionsPaise: bigint;
  deductionAccounting: PurchaseDeductionAccounting;
  /** The source loan's settlement split (all 0 for fresh gold). */
  settlement: { loanId: string | null; principalPaise: bigint; interestPaise: bigint; penalPaise: bigint };
  netPayablePaise: bigint;
  shortfallPaise: bigint;
  payoutSourceAccountCode: string | null;
}

/**
 * Lines with 0 are left out. The interest and penal credited here must already be receivable: the caller recognises the
 * difference (interestToRecognise, 3a M-7) before posting this. Gold-loan buckets only (loan type GOLD).
 */
export function postGoldPurchase(input: GoldPurchasePostingInput): LedgerTransactionDraft {
  const s = input.settlement;
  const settled = s.principalPaise + s.interestPaise + s.penalPaise;
  const amounts = [input.goldValuePaise, input.deductionsPaise, s.principalPaise, s.interestPaise, s.penalPaise, input.netPayablePaise, input.shortfallPaise];
  if (amounts.some((a) => a < 0n)) throw new ValidationError('A purchase figure cannot be negative.');
  if (input.goldValuePaise <= 0n) throw new ValidationError('A purchase must value the gold at more than zero.');
  if (input.netPayablePaise > 0n && input.shortfallPaise > 0n) throw new ValidationError('A purchase pays the customer or takes a shortfall from them, never both.');
  // value − deductions − settlement = net − shortfall (the DB CHECK gold_purchases_adds_up repeats it).
  if (input.goldValuePaise - input.deductionsPaise - settled !== input.netPayablePaise - input.shortfallPaise) {
    throw new ValidationError('The purchase figures do not add up (value − deductions − loan settlement = net payable − shortfall).');
  }
  if (settled > 0n && (!s.loanId || !input.concernCode)) throw new ValidationError('A loan settlement names its loan and concern.');
  const feeIncome = input.deductionAccounting === 'FEE_INCOME' && input.deductionsPaise > 0n;
  if (feeIncome && !input.concernCode) {
    throw new ValidationError('Deductions booked as fee income need a concern: a purchase of fresh gold has none (open question D-6 / D-9 for the CA).');
  }
  if ((input.netPayablePaise > 0n || input.shortfallPaise > 0n) && !input.payoutSourceAccountCode) {
    throw new ValidationError('A purchase that moves money names the account it moves through.');
  }

  const stockCost = input.deductionAccounting === 'PRICE_REDUCTION' ? input.goldValuePaise - input.deductionsPaise : input.goldValuePaise;
  const entries: LedgerEntryDraft[] = [];
  const add = (code: string, side: 'DR' | 'CR', amountPaise: bigint, loanId: string | null = null) => {
    if (amountPaise > 0n) entries.push({ accountCode: code, side, amountPaise, loanId, memo: null });
  };
  add(accountCode.stockGold(input.branchCode), 'DR', stockCost);
  add(input.payoutSourceAccountCode ?? '', 'DR', input.shortfallPaise);
  if (feeIncome) add(accountCode.feeIncome(input.concernCode!, 'GOLD'), 'CR', input.deductionsPaise);
  if (settled > 0n) {
    const c = input.concernCode!;
    add(accountCode.loanPrincipal(c, 'GOLD'), 'CR', s.principalPaise, s.loanId);
    add(accountCode.interestReceivable(c, 'GOLD'), 'CR', s.interestPaise, s.loanId);
    add(accountCode.penalReceivable(c, 'GOLD'), 'CR', s.penalPaise, s.loanId);
  }
  add(input.payoutSourceAccountCode ?? '', 'CR', input.netPayablePaise);
  return {
    kind: 'GOLD_PURCHASE',
    businessDate: input.businessDate,
    narration: s.loanId ? `Gold purchase ${input.purchaseRef} (loan settled)` : `Gold purchase ${input.purchaseRef}`,
    branchId: input.branchId,
    concernId: input.concernId,
    loanId: s.loanId,
    source: { type: 'gold_purchase', id: input.purchaseId },
    entries,
  };
}
