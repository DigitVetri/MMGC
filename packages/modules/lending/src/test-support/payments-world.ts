// Test support for track A (payments, credit, reversals, imported loans). Not exported from the package index.
import { randomUUID } from 'node:crypto';
import { and, eq, ledgerAccounts, ledgerEntries, sql, type Db, type DbOrTx } from '@mmgc/db';
import { TEST_SCHEME_CONFIG_V2_MMGC, assignTestImportedScheme, insertTestScheme } from '@mmgc/db/testing';
import { accountCode, addDays, todayIST } from '@mmgc/domain';
import { ensureAccount, ensureBranchCashAccount, ensureLoanAccounts, post, postDisbursal, postLoanOpeningBalance } from '@mmgc/ledger';
import { updateSetting } from '@mmgc/platform';
import { makeStaff, saveStage3bTestSettings, seedBranch, seedConcern, type TestStaff } from '@mmgc/platform/testing';
import { seedCustomer, seedImportedLoan, seedNativeLoan } from '../journey-test-seed';
import { expectedSplitOf, quotePayment } from '../payments';
import { goldEngineState, goldDues, ledgerReceivables, servicingLoan } from '../servicing-state';

export interface PaymentsWorld {
  branchId: string;
  branchCode: string;
  concernId: string;
  ops: TestStaff;
  ops2: TestStaff;
  acc1: TestStaff;
  acc2: TestStaff;
  oh: TestStaff;
  md: TestStaff;
  md2: TestStaff;
  customerId: string;
  scheme: { schemeId: string; schemeVersion: number };
  bankAccountId: string;
}

let seq = 0;
const nextSubHead = () => `GRC ${String(9000 + ++seq)}`;

export async function setupPaymentsWorld(
  db: Db, schemeConfig: unknown = TEST_SCHEME_CONFIG_V2_MMGC, settingOverrides: Parameters<typeof saveStage3bTestSettings>[2] = {},
): Promise<PaymentsWorld> {
  const branch = await seedBranch(db);
  const concernId = (await seedConcern(db)).id;
  const [ops, ops2, acc1, acc2, oh, md, md2] = await Promise.all([
    makeStaff(db, { roles: ['OPERATIONS'], name: 'Ops One' }), makeStaff(db, { roles: ['OPERATIONS'], name: 'Ops Two' }),
    makeStaff(db, { roles: ['ACCOUNTS'], name: 'Accounts One' }), makeStaff(db, { roles: ['ACCOUNTS'], name: 'Accounts Two' }),
    makeStaff(db, { roles: ['OH'], name: 'OH One' }), makeStaff(db, { roles: ['MD'], name: 'MD One' }), makeStaff(db, { roles: ['MD'], name: 'MD Two' }),
  ]);
  await saveStage3bTestSettings(db, md.id, settingOverrides);
  await updateSetting(db, md.actor, 'approval.limits', { ohMaxPaise: '50000000' });
  const customerId = (await seedCustomer(db, branch.id, 'Kumar Selvam')).id;
  const scheme = await insertTestScheme(db, concernId, schemeConfig);
  await ensureBranchCashAccount(db, branch.id);
  const bank = await ensureAccount(db, { code: `BANK:${randomUUID()}`, name: 'MMGC current account', type: 'ASSET', kind: 'BANK', bankName: 'IOB', bankAccountLast4: '9876' });
  return { branchId: branch.id, branchCode: branch.code, concernId, ops, ops2, acc1, acc2, oh, md, md2, customerId, scheme, bankAccountId: bank.id };
}

/**
 * A native gold loan booked `daysAgo` days before today (principal ₹90,000) with its DISBURSAL posted to
 * the ledger (cash), as booking leaves it.
 */
export async function bookedLoan(
  db: Db, w: PaymentsWorld, o: { daysAgo: number; scheme?: { schemeId: string; schemeVersion: number }; customerId?: string },
): Promise<{ loanId: string; subHead: string; loanDate: string }> {
  const loanDate = addDays(todayIST(), -o.daysAgo);
  const subHead = nextSubHead();
  const customerId = o.customerId ?? w.customerId;
  const { loanId } = await seedNativeLoan(db, {
    customerId, branchId: w.branchId, concernId: w.concernId, scheme: o.scheme ?? w.scheme, staffId: w.ops.id, subHead, loanDate,
  });
  const principal = 9_000_000n; // seedNativeLoan's
  await ensureLoanAccounts(db, { concernId: w.concernId, concernCode: 'GRC', loanType: 'GOLD' });
  await post(db, null, postDisbursal({
    loanId, subHead, concernId: w.concernId, concernCode: 'GRC', loanType: 'GOLD', branchId: w.branchId, businessDate: loanDate, amountPaise: principal,
    sourceAccountCode: accountCode.cash(w.branchCode), payoutId: randomUUID(),
  }));
  return { loanId, subHead, loanDate };
}

/** An imported loan (sheet principal ₹50,000 + ₹1,200 pending interest as of 2026-10-31); assigned + posted when asked. */
export async function importedLoan(db: Db, w: PaymentsWorld, o: { assign?: boolean; postOpening?: boolean } = {}): Promise<{ loanId: string; subHead: string }> {
  const subHead = nextSubHead();
  const { loanId } = await seedImportedLoan(db, { customerId: w.customerId, concernId: w.concernId, staffId: w.ops.id, subHead });
  if (o.assign) {
    await assignTestImportedScheme(db, { loanId, ...w.scheme, openingAnchor: 'AS_OF_DATE', raisedBy: w.md.id, decidedBy: w.md2.id });
  }
  if (o.postOpening) await postLoanOpeningBalance(db, null, loanId);
  return { loanId, subHead };
}

/** A quote → the input postPaymentInTx takes (the person confirmed the split shown). */
export async function confirmedPayment(
  db: DbOrTx, w: PaymentsWorld, actor: TestStaff['actor'], loanId: string, amountPaise: bigint,
  over: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  const q = await quotePayment(db, actor, {
    loanId, amountPaise: amountPaise.toString(), excessChoice: over.excessChoice ?? null, settlement: over.settlement ?? undefined,
    ...(over.businessDate ? { businessDate: over.businessDate } : {}),
  });
  return {
    loanId, amountPaise: amountPaise.toString(), mode: 'CASH', reference: null, proofDocumentId: null, excessChoice: null,
    expectedSplit: expectedSplitOf(q), ...over,
  };
}

/** The engine's dues today and the ledger's receivables of a loan — equal after every money event (3a M-7). */
export async function engineVsLedger(db: DbOrTx, loanId: string, asOf = todayIST()) {
  const l = await servicingLoan(db, loanId);
  const d = goldDues(await goldEngineState(db, l), asOf, 'ORDINARY');
  const held = await ledgerReceivables(db, l);
  const principal = await accountNet(db, loanId, accountCode.loanPrincipal('GRC', 'GOLD'));
  return {
    engine: { interestPaise: d.interestDuePaise, penalPaise: d.penalDuePaise, principalPaise: d.principalPaise },
    ledger: { interestPaise: held.interestPaise, penalPaise: held.penalPaise, principalPaise: principal },
  };
}

/** Σ DR − Σ CR of one account's lines for one loan. */
export async function accountNet(db: DbOrTx, loanId: string | null, code: string): Promise<bigint> {
  const [r] = await db.select({ net: sql<string>`coalesce(sum(CASE WHEN ${ledgerEntries.side} = 'DR' THEN ${ledgerEntries.amountPaise} ELSE -${ledgerEntries.amountPaise} END), 0)` })
    .from(ledgerEntries).innerJoin(ledgerAccounts, eq(ledgerAccounts.id, ledgerEntries.accountId))
    .where(and(eq(ledgerAccounts.code, code), loanId ? eq(ledgerEntries.loanId, loanId) : undefined));
  return BigInt(r?.net ?? '0');
}

/** Trial balance: Σ DR = Σ CR over every line. */
export async function trialBalanceZero(db: DbOrTx): Promise<boolean> {
  const [r] = await db.select({ d: sql<string>`coalesce(sum(CASE WHEN side = 'DR' THEN amount_paise ELSE -amount_paise END), 0)` }).from(ledgerEntries);
  return BigInt(r!.d) === 0n;
}
export { seedCustomer } from '../journey-test-seed';
