// H (3b integration): seed for the Stage 3b journey — C's servicing loan (₹90,000 booked 5 days ago on a chain 12 g and a
// ring 8 g of 916, approved rate ₹7,200 today; closing ₹91,350.00, releasing the chain ₹50,450.00) with its disbursal
// POSTED in the ledger (C's seed records only the event; the real closing checks the books), every 3b setting (TEST
// values), a FINAL loan agreement (a renewal books a new loan) and the GRC gold loan series. Fresh codes per call.
import { randomUUID } from 'node:crypto';
import { desc, eq, ledgerEntries, loans, schemes, settings, sql, staff, type Db } from '@mmgc/db';
import { accountCode, addDays, todayIST } from '@mmgc/domain';
import { ensureAccount, ensureBranchCashAccount, ensureLoanAccounts, post, postDisbursal } from '@mmgc/ledger';
import { ensureFinalAgreement } from './agreement-seed';
import { E2E } from './fixtures';
import { seedServicingLoan, type ServicingLoanSeed } from './part-release-closing-seed';
import { seedStage3bSettings } from './stage3b-seed';

export interface JourneyLoan extends ServicingLoanSeed { schemeCode: string }

export async function seedJourneyLoan(db: Db): Promise<JourneyLoan> {
  const [md] = await db.select({ id: staff.id }).from(staff).where(eq(staff.mobile, E2E.md1.mobile));
  await seedStage3bSettings(db);
  await ensureFinalAgreement(db, md!.id);
  const [series] = await db.select().from(settings).where(eq(settings.key, 'loan.series')).orderBy(desc(settings.version)).limit(1);
  const list = (series?.value ?? []) as { concernCode: string; loanType: string }[];
  if (!list.some((x) => x.concernCode === 'GRC' && x.loanType === 'GOLD')) {
    await db.insert(settings).values({
      key: 'loan.series', version: (series?.version ?? 0) + 1, createdBy: md!.id,
      value: [...list, { concernCode: 'GRC', loanType: 'GOLD', prefix: 'GRC', nextNumber: 9000, padding: 4 }],
    });
  }
  const s = await seedServicingLoan(db);
  const [l] = await db.select({ concernId: loans.concernId, schemeId: loans.schemeId, branchId: sql<string>`(SELECT branch_id FROM customers WHERE id = ${loans.customerId})` })
    .from(loans).where(eq(loans.id, s.loanId));
  const [sch] = await db.select({ code: schemes.code }).from(schemes).where(eq(schemes.id, l!.schemeId!));
  await ensureBranchCashAccount(db, l!.branchId);
  // UPI / bank payments need MMGC's bank account in the ledger (the same one the payout specs use: one account, so the
  // counter forms need no account choice).
  await ensureAccount(db, { code: 'BANK:E2EMAIN', name: 'Current account', type: 'ASSET', kind: 'BANK', bankName: 'IOB', bankAccountLast4: '9876' });
  // A second MMGC account, so the counter forms always ask which account the money came into (as with several accounts).
  await ensureAccount(db, { code: 'BANK:E2E3BSECOND', name: 'Second current account', type: 'ASSET', kind: 'BANK', bankName: 'SBI', bankAccountLast4: '1122' });
  await ensureLoanAccounts(db, { concernId: l!.concernId, concernCode: 'GRC', loanType: 'GOLD' });
  await post(db, null, postDisbursal({
    loanId: s.loanId, subHead: s.subHead, concernId: l!.concernId, concernCode: 'GRC', loanType: 'GOLD', branchId: l!.branchId,
    businessDate: addDays(todayIST(), -5), amountPaise: 9_000_000n, sourceAccountCode: accountCode.cash('HO'), payoutId: randomUUID(),
  }));
  return { ...s, schemeCode: sch!.code };
}

/** The whole ledger balances: Σ DR = Σ CR over every line. */
export async function ledgerBalanced(db: Db): Promise<boolean> {
  const [r] = await db.select({
    net: sql<string>`coalesce(sum(CASE WHEN ${ledgerEntries.side} = 'DR' THEN ${ledgerEntries.amountPaise} ELSE -${ledgerEntries.amountPaise} END), 0)`,
  }).from(ledgerEntries);
  return BigInt(r!.net) === 0n;
}

/** A loan's net (DR − CR) on its principal and interest / penal receivables (0 = nothing owed in the books). */
export async function loanBooksNet(db: Db, loanId: string): Promise<bigint> {
  const r = await db.execute<{ net: string }>(sql`
    SELECT coalesce(sum(CASE WHEN e.side = 'DR' THEN e.amount_paise ELSE -e.amount_paise END), 0)::text AS net
      FROM ledger_entries e JOIN ledger_accounts a ON a.id = e.account_id
     WHERE e.loan_id = ${loanId} AND a.kind::text IN ('LOAN_PRINCIPAL', 'INTEREST_RECEIVABLE', 'PENAL_RECEIVABLE', 'FEE_RECEIVABLE')`);
  return BigInt(r.rows[0]!.net);
}
