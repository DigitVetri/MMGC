import 'server-only';
// H (3b integration): MMGC's bank accounts a UPI / bank payment can come into (ledger BANK accounts, active) — the counter
// forms (payment panel, closing, part release, renewal, EMI foreclosure) ask which one when there is more than one.
import { payoutSourceAccounts } from '@mmgc/ledger';
import type { DbOrTx } from '@mmgc/db';
import type { BankOption } from '@/components/receiving-bank-field';

export async function receivingBanks(db: DbOrTx, branchId: string): Promise<BankOption[]> {
  return (await payoutSourceAccounts(db, branchId)).filter((a) => a.kind === 'BANK')
    .map((a) => ({ id: a.id, label: `${a.name}${a.bankName ? ` · ${a.bankName}` : ''}${a.last4 ? ` ·· ${a.last4}` : ''}` }));
}
