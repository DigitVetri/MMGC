// Owner: 3b track D. Gold purchase posting — pure, balanced. Replace the body, keep the signature.
import { notImplemented3b, type LedgerTransactionDraft, type PurchaseDeductionAccounting } from '@mmgc/domain';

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
export function postGoldPurchase(_input: GoldPurchasePostingInput): LedgerTransactionDraft {
  return notImplemented3b('d', 'postGoldPurchase');
}
