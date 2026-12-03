// Owner: 3b track A. Direct database seeding for the payments specs: a concern of the specs' own, one ready gold scheme
// at 2% a month (provisional standard choices), a native gold loan booked 45 days ago with its disbursal in the ledger
// (so interest is due), and an imported loan from "Excel" at 2% a month still waiting for its scheme. Every Stage 3b
// required setting is saved with its TEST value (seedStage3bSettings — not MMGC rules). Fresh CIDs and loan numbers per run.
import { randomInt, randomUUID } from 'node:crypto';
import { and, branches, concerns, createDb, customers, desc, eq, requests, schemes, staff, type Db } from '@mmgc/db';
import { TEST_SCHEME_CONFIG_V2_MMGC, insertTestScheme } from '@mmgc/db/testing';
import { accountCode, addDays, todayIST } from '@mmgc/domain';
import { seedImportedLoan, seedNativeLoan } from '../../../packages/modules/lending/src/journey-test-seed';
import { E2E_DATABASE_URL, E2E_ENCRYPTION_KEY, E2E_LOOKUP_KEY } from './env';
import { E2E } from './fixtures';
import { seedStage3bSettings } from './stage3b-seed';

// Letters only (loan.series names concerns by a 2–6 letter code).
const CONCERN = { code: 'EPAY', name: 'E2E payments specs' };

export interface PaymentsSeed {
  run: string;
  customerName: string;
  cid: string;
  loanId: string;
  subHead: string;
  importedLoanId: string;
  importedSubHead: string;
  schemeId: string;
  schemeCode: string;
}

const staffOf = async (db: Db, mobile: string) => (await db.select().from(staff).where(eq(staff.mobile, mobile)))[0]!;

export async function seedPayments(): Promise<PaymentsSeed> {
  process.env.APP_ENCRYPTION_KEY ??= E2E_ENCRYPTION_KEY;
  process.env.APP_LOOKUP_KEY ??= E2E_LOOKUP_KEY;
  const { ensureBranchCashAccount, ensureLoanAccounts, post, postDisbursal } = await import('@mmgc/ledger');
  const run = randomUUID().replace(/[^A-Z0-9]/gi, '').slice(0, 6).toUpperCase();
  const { db, pool } = createDb(E2E_DATABASE_URL, { max: 2 });
  try {
    const ops = await staffOf(db, E2E.operations.mobile);
    await seedStage3bSettings(db);
    const [ho] = await db.select().from(branches).where(eq(branches.code, 'HO'));
    await db.insert(concerns).values({ ...CONCERN, active: true }).onConflictDoNothing();
    await db.update(concerns).set({ active: true }).where(eq(concerns.code, CONCERN.code));
    const [concern] = await db.select().from(concerns).where(eq(concerns.code, CONCERN.code));
    // One ready scheme at 2% a month (the imported loan's Excel rate, so the list suggests it).
    const scheme = await insertTestScheme(db, concern!.id, { ...TEST_SCHEME_CONFIG_V2_MMGC, rateBps: 200 });
    const schemeCode = `EP${run}`;
    await db.update(schemes).set({ code: schemeCode, name: `Payments Gold ${run}` }).where(eq(schemes.id, scheme.schemeId));

    const cid = `CID${randomInt(10_000_000, 99_999_999)}`;
    const customerName = `Payments Customer ${run}`;
    const [c] = await db.insert(customers).values({
      cid, branchId: ho!.id, fullName: customerName, nameNormalised: customerName.toLowerCase(), preferredLanguage: 'en',
      address: '7 Market Road, Coimbatore', pincode: '641001',
    }).returning();

    const loanDate = addDays(todayIST(), -45);
    const subHead = `EPAY ${randomInt(10_000, 99_999)}`;
    const { loanId } = await seedNativeLoan(db, { customerId: c!.id, branchId: ho!.id, concernId: concern!.id, scheme, staffId: ops.id, subHead, loanDate });
    await ensureBranchCashAccount(db, ho!.id);
    await ensureLoanAccounts(db, { concernId: concern!.id, concernCode: CONCERN.code, loanType: 'GOLD' });
    await post(db, null, postDisbursal({
      loanId, subHead, concernId: concern!.id, concernCode: CONCERN.code, loanType: 'GOLD', branchId: ho!.id, businessDate: loanDate,
      amountPaise: 9_000_000n, sourceAccountCode: accountCode.cash('HO'), payoutId: randomUUID(),
    }));

    const importedSubHead = `EPAY ${randomInt(100_000, 999_999)}`;
    const { loanId: importedLoanId } = await seedImportedLoan(db, { customerId: c!.id, concernId: concern!.id, staffId: ops.id, subHead: importedSubHead });
    return { run, customerName, cid, loanId, subHead, importedLoanId, importedSubHead, schemeId: scheme.schemeId, schemeCode };
  } finally {
    await pool.end();
  }
}

/** Switches the run's scheme off again (other specs' appraisals never see it as a candidate). */
export async function retirePayments(seed: PaymentsSeed | undefined): Promise<void> {
  if (!seed) return;
  const { db, pool } = createDb(E2E_DATABASE_URL, { max: 1 });
  try {
    await db.update(schemes).set({ active: false }).where(eq(schemes.id, seed.schemeId));
  } finally {
    await pool.end();
  }
}

/** The latest request of `type` on a loan (the spec opens it in the approvals panel). */
export async function latestRequestId(type: 'PAYMENT_REVERSAL' | 'IMPORTED_SCHEME_ASSIGN' | 'PAYMENT_BACKDATE', loanId: string): Promise<string> {
  const { db, pool } = createDb(E2E_DATABASE_URL, { max: 1 });
  try {
    const [r] = await db.select({ id: requests.id }).from(requests)
      .where(and(eq(requests.type, type), eq(requests.loanId, loanId))).orderBy(desc(requests.raisedAt)).limit(1);
    return r!.id;
  } finally {
    await pool.end();
  }
}

/** A ₹1,500 cash payment on the seeded loan, taken by Operations through the service (the a11y spec's receipt page). */
export async function seedPaymentOn(seed: PaymentsSeed): Promise<string> {
  const { expectedSplitOf, quotePayment, takePayment } = await import('@mmgc/lending');
  const { db, pool } = createDb(E2E_DATABASE_URL, { max: 1 });
  try {
    const ops = await staffOf(db, E2E.operations.mobile);
    const actor = { staffId: ops.id, roles: ['OPERATIONS' as const], branchId: ops.branchId, ip: null };
    const q = await quotePayment(db, actor, { loanId: seed.loanId, amountPaise: '150000' });
    const r = await takePayment(db, actor, {
      loanId: seed.loanId, amountPaise: '150000', mode: 'CASH', reference: null, proofDocumentId: null, excessChoice: null, expectedSplit: expectedSplitOf(q),
    });
    return r.paymentId;
  } finally {
    await pool.end();
  }
}
