// Test support for track C (not exported from the package index): a payout world plus native gold loans under the
// provisional standard scheme, booked N days ago with their DISBURSAL posted (so the loan subledger is real), today's
// approved 916 rate, and helpers for a frozen or pledged-out lot.
import { randomUUID } from 'node:crypto';
import {
  concerns, customerChecklistItems, eq, goldLotChanges, goldLots, loans, sql, type Db,
} from '@mmgc/db';
import { TEST_SCHEME_CONFIG_V2_MMGC, insertTestScheme } from '@mmgc/db/testing';
import { addDays, todayIST } from '@mmgc/domain';
import { freezeLotInTx } from '@mmgc/custody/kernel';
import { ensureLoanAccounts, post, postDisbursal } from '@mmgc/ledger';
import { updateSetting } from '@mmgc/platform';
import { makeStaff, type TestStaff } from '@mmgc/platform/testing';
import { seedApprovedRate, seedNativeLoan } from '../journey-test-seed';
import { loanSubledger } from '../servicing-loan';
import { setupPayoutWorld, type PayoutWorld } from './payout-world';

export interface ClosingWorld extends PayoutWorld {
  mmgcScheme: { schemeId: string; schemeVersion: number };
  witness: TestStaff;
  locker: TestStaff;
  banker: TestStaff;
  todayRateId: string;
}

export async function setupClosingWorld(db: Db, opts: { roundingTolerancePaise?: string | null } = {}): Promise<ClosingWorld> {
  const w = await setupPayoutWorld(db);
  // H: the closing rounding tolerance is a required MD setting (TEST value: under ₹1); null leaves it unset.
  if (opts.roundingTolerancePaise !== null) await updateSetting(db, w.md.actor, 'closing.roundingTolerancePaise', opts.roundingTolerancePaise ?? '99');
  const mmgcScheme = await insertTestScheme(db, w.concernId, TEST_SCHEME_CONFIG_V2_MMGC);
  const [witness, locker, banker] = await Promise.all([
    makeStaff(db, { roles: ['OPERATIONS'], name: 'Witness One' }), makeStaff(db, { roles: ['LOCKER'], name: 'Locker One' }),
    makeStaff(db, { roles: ['BANKER'], name: 'Banker One' }),
  ]);
  const todayRateId = await seedApprovedRate(db, todayIST(), w.md.id);
  return { ...w, mmgcScheme, witness, locker, banker, todayRateId };
}

let n = 0;
/** A native gold loan of ₹90,000 (chain 12 g + ring 8 g net, 916) booked `daysAgo` days ago, its disbursal posted. */
export async function bookedLoan(db: Db, w: ClosingWorld, daysAgo: number, opts: { customerId?: string; checklist?: boolean } = {}) {
  const loanDate = addDays(todayIST(), -daysAgo);
  const subHead = `GRC${String(7000 + ++n)}${randomUUID().slice(0, 4).toUpperCase()}`;
  const s = await seedNativeLoan(db, {
    customerId: opts.customerId ?? w.customerId, branchId: w.branchId, concernId: w.concernId, scheme: w.mmgcScheme, staffId: w.appraiser.id, subHead, loanDate,
  });
  const [c] = await db.select({ code: concerns.code }).from(concerns).where(eq(concerns.id, w.concernId));
  await ensureLoanAccounts(db, { concernId: w.concernId, concernCode: c!.code, loanType: 'GOLD' });
  await post(db, w.md.actor, postDisbursal({
    loanId: s.loanId, subHead, concernId: w.concernId, concernCode: c!.code, loanType: 'GOLD', branchId: w.branchId, businessDate: loanDate,
    amountPaise: 9_000_000n, sourceAccountCode: await cashCode(db, w), payoutId: randomUUID(),
  }));
  if (opts.checklist !== false) {
    await db.insert(customerChecklistItems).values([
      { customerId: opts.customerId ?? w.customerId, requestType: 'GOLD_LOAN', itemCode: 'AADHAAR', loanId: s.loanId, status: 'WITH_US', markedBy: w.ops.id, markedAt: new Date() },
      { customerId: opts.customerId ?? w.customerId, requestType: 'GOLD_LOAN', itemCode: 'PHOTO', loanId: s.loanId, status: 'NOT_MARKED' },
    ]);
  }
  const [chain, ring] = s.jewelIds as [string, string];
  return { ...s, subHead, loanDate, chainId: chain, ringId: ring };
}

async function cashCode(db: Db, w: PayoutWorld): Promise<string> {
  const r = await db.execute(sql`SELECT code FROM ledger_accounts WHERE id = ${w.cashAccountId}`);
  return (r.rows[0] as { code: string }).code;
}

/** The loan's subledger: principal + interest receivable + penal receivable it holds (DR − CR). 0 = nothing owed in the books. */
export async function loanLedgerNet(db: Db, loanId: string): Promise<bigint> {
  const sub = await loanSubledger(db, { id: loanId, concernCode: 'GRC', type: 'GOLD' });
  return sub.principalPaise + sub.interestReceivablePaise + sub.penalReceivablePaise;
}

/** Freezes the lot as a staff flag (Stage 4 kernel). */
export async function freezeLot(db: Db, w: ClosingWorld, lotId: string): Promise<void> {
  await db.transaction((tx) => freezeLotInTx(tx, w.oh.actor, { lotId, cause: 'STAFF_FLAG', note: 'Seal looks broken' }));
}

/** Puts the lot PLEDGED_OUT with its PLEDGE_OUT lot change. Stage 7 · B's guard lets a lot out only on an approved
 *  pledge (the real flow is tested in @mmgc/funding); lending's tests only need the end state, so the guard is skipped here. */
export async function pledgeOut(db: Db, w: ClosingWorld, lotId: string): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL session_replication_role = replica`);
    await tx.insert(goldLotChanges).values({
      lotId, kind: 'PLEDGE_OUT', statusBefore: 'UNDER_LOAN', statusAfter: 'PLEDGED_OUT', reason: 'Pledged with the bank (test)', recordedBy: w.banker.id,
    });
    await tx.execute(sql`SET LOCAL session_replication_role = origin`);
    await tx.update(goldLots).set({ status: 'PLEDGED_OUT' }).where(eq(goldLots.id, lotId));
  });
}

export async function loanStatus(db: Db, loanId: string) {
  return (await db.select({ status: loans.status }).from(loans).where(eq(loans.id, loanId)))[0]!.status;
}
