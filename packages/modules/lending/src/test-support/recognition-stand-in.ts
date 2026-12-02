// Test support (track B). Only @mmgc/domain imports, so a vi.mock('@mmgc/ledger') factory can load it.
import { accountCode, type LedgerTransactionDraft } from '@mmgc/domain';
import type { InterestRecognitionInput } from '@mmgc/ledger';

/**
 * A stand-in for track A's postInterestRecognition (a stub on this branch; H wires the real one): the difference posted
 * as DR receivable / CR income (negative: the reverse), one draft per bucket with something to recognise.
 */
export function recognitionStandIn(i: InterestRecognitionInput): LedgerTransactionDraft[] {
  const out: LedgerTransactionDraft[] = [];
  const buckets = [
    ['INTEREST_CHARGE', i.interestPaise, accountCode.interestReceivable(i.concernCode, i.loanType), accountCode.interestIncome(i.concernCode, i.loanType)],
    ['PENAL_CHARGE', i.penalPaise, accountCode.penalReceivable(i.concernCode, i.loanType), accountCode.penalIncome(i.concernCode, i.loanType)],
  ] as const;
  for (const [kind, amount, receivable, income] of buckets) {
    if (amount === 0n) continue;
    const up = amount > 0n;
    const abs = up ? amount : -amount;
    out.push({
      kind, businessDate: i.businessDate, narration: `Loan ${i.subHead} ${kind === 'INTEREST_CHARGE' ? 'interest' : 'penal'} recognised`, branchId: i.branchId,
      concernId: i.concernId, loanId: i.loanId, source: i.source,
      entries: [
        { accountCode: receivable, side: up ? 'DR' : 'CR', amountPaise: abs, loanId: i.loanId, memo: null },
        { accountCode: income, side: up ? 'CR' : 'DR', amountPaise: abs, loanId: i.loanId, memo: null },
      ],
    });
  }
  return out;
}
