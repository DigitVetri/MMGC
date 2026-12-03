// Stage 6 · E2: the recovery sale posting (pure). DR the proceeds (the bank / cash account the buyer paid into; MMGC's own
// stock at the price when MMGC keeps the gold); CR the loan's principal, interest and penal per the split; CR the
// customer payable for a surplus (held as the customer's credit). A shortfall is not posted: it stays owing on the loan.
import { accountCode, type LedgerEntryDraft, type LedgerTransactionDraft } from '@mmgc/domain';
import { ValidationError } from '@mmgc/platform';

export interface RecoverySalePostingInput {
  saleId: string;
  caseRef: string;
  loanId: string;
  subHead: string;
  concernId: string;
  concernCode: string;
  branchId: string;
  businessDate: string;
  pricePaise: bigint;
  /** The account the price comes into (a bank / cash account, or the branch's stock gold). */
  proceedsAccountCode: string;
  principalPaise: bigint;
  interestPaise: bigint;
  penalPaise: bigint;
  surplusPaise: bigint;
}

export function postRecoverySale(i: RecoverySalePostingInput): LedgerTransactionDraft {
  const parts = [i.pricePaise, i.principalPaise, i.interestPaise, i.penalPaise, i.surplusPaise];
  if (parts.some((p) => p < 0n)) throw new ValidationError('A recovery sale figure cannot be negative.');
  if (i.pricePaise <= 0n) throw new ValidationError('A recovery sale has a price.');
  if (i.principalPaise + i.interestPaise + i.penalPaise + i.surplusPaise !== i.pricePaise) {
    throw new ValidationError('The recovery sale figures do not add up (price = principal + interest + penal + surplus).');
  }
  const entries: LedgerEntryDraft[] = [];
  const add = (code: string, side: 'DR' | 'CR', amountPaise: bigint, loanId: string | null) => {
    if (amountPaise > 0n) entries.push({ accountCode: code, side, amountPaise, loanId, memo: null });
  };
  add(i.proceedsAccountCode, 'DR', i.pricePaise, null);
  add(accountCode.loanPrincipal(i.concernCode, 'GOLD'), 'CR', i.principalPaise, i.loanId);
  add(accountCode.interestReceivable(i.concernCode, 'GOLD'), 'CR', i.interestPaise, i.loanId);
  add(accountCode.penalReceivable(i.concernCode, 'GOLD'), 'CR', i.penalPaise, i.loanId);
  add(accountCode.customerPayable(i.concernCode), 'CR', i.surplusPaise, i.loanId);
  return {
    kind: 'RECOVERY_SALE', businessDate: i.businessDate, narration: `Recovery sale ${i.caseRef} (loan ${i.subHead})`, branchId: i.branchId,
    concernId: i.concernId, loanId: i.loanId, source: { type: 'recovery_sale', id: i.saleId }, entries,
  };
}
