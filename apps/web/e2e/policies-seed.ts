// Track F E2E data: a customer with a clean gold loan (disbursed 33 days ago: its first interest due is still within the
// grace days, and its history covers a one-month window), and a top-up request on it raised by Operations through the
// real workflow service (B's top-up screens land later; H runs the full path). Every figure is a TEST value.
import { randomUUID } from 'node:crypto';
import { branches, concerns, createDb, customers, eq, loanEvents, loans, requests, staff, type Db } from '@mmgc/db';
import { TEST_SCHEME_CONFIG_V2_MMGC, insertTestScheme } from '@mmgc/db/testing';
import { addDays, todayIST } from '@mmgc/domain';
import { E2E_DATABASE_URL, E2E_ENCRYPTION_KEY, E2E_LOOKUP_KEY } from './env';
import { E2E } from './fixtures';

export interface SeededTopUp { requestId: string; ref: string; currentStep: string | null; customerName: string }

async function withDb<T>(fn: (db: Db) => Promise<T>): Promise<T> {
  process.env.APP_ENCRYPTION_KEY ??= E2E_ENCRYPTION_KEY;
  process.env.APP_LOOKUP_KEY ??= E2E_LOOKUP_KEY;
  const { db, pool } = createDb(E2E_DATABASE_URL, { max: 1 });
  try {
    return await fn(db);
  } finally {
    await pool.end();
  }
}

/** A clean loan and a top-up of `amountPaise` with the given LTV after it; raised by Operations (the policy hook runs). */
export async function seedTopUpRequest(amountPaise = '2000000', ltvAfterBps = 5000): Promise<SeededTopUp> {
  const { raiseRequest } = await import('@mmgc/workflow');
  return withDb(async (db) => {
    const [ho] = await db.select().from(branches).where(eq(branches.code, 'HO'));
    const [ops] = await db.select().from(staff).where(eq(staff.mobile, E2E.operations.mobile));
    const [grc] = await db.select().from(concerns).where(eq(concerns.code, 'GRC'));
    const tag = randomUUID().replace(/\D/g, '').slice(0, 6).padEnd(6, '0');
    const customerName = `Policy Customer ${tag}`;
    const [c] = await db.insert(customers).values({ cid: `CID6${tag}`, branchId: ho!.id, fullName: customerName, nameNormalised: customerName.toLowerCase() }).returning();
    const scheme = await insertTestScheme(db, grc!.id, TEST_SCHEME_CONFIG_V2_MMGC);
    const loanDate = addDays(todayIST(), -33);
    const [l] = await db.insert(loans).values({
      customerId: c!.id, concernId: grc!.id, type: 'GOLD', subHead: `GRC E${tag}`, principalPaise: 10_000_000n, source: 'NATIVE', loanDate, ...scheme,
    }).returning();
    await db.insert(loanEvents).values({ loanId: l!.id, seq: 1, kind: 'DISBURSAL', eventDate: loanDate, principalPaise: 10_000_000n, payload: {} });
    const data = {
      loanId: l!.id, amountPaise, eligibleTotalPaise: '30000000', maxTopUpPaise: '20000000', settleInterestPaise: '0', settlePenalPaise: '0',
      netPayoutPaise: amountPaise, newPrincipalPaise: String(10_000_000n + BigInt(amountPaise)), ltvAfterBps,
      rules: { tenure: 'KEEP_MATURITY', minimumDaysOnTopUp: 'NOT_APPLY' }, rateDate: todayIST(), goldRateIds: [randomUUID()], asOf: todayIST(),
    };
    const r = await raiseRequest(db, { staffId: ops!.id, roles: ['OPERATIONS'], branchId: ho!.id, ip: null }, {
      type: 'LOAN_TOPUP', customerId: c!.id, amountPaise, loanId: l!.id, data,
    });
    const [row] = await db.select({ currentStep: requests.currentStep }).from(requests).where(eq(requests.id, r.requestId));
    return { requestId: r.requestId, ref: r.ref, currentStep: row!.currentStep, customerName };
  });
}

/**
 * For the accessibility matrix: a TOP_UP policy (created by md1), a top-up it approved (evidence on the request and in
 * today's report), then the policy paused again by md1 so no other spec's request is decided by it.
 */
export async function seedPolicyEvidence(): Promise<SeededTopUp & { code: string }> {
  const { pausePolicy, savePolicyVersion } = await import('@mmgc/workflow');
  const code = `A11Y_TOPUP_${randomUUID().replace(/\D/g, '').slice(0, 6)}`;
  const md = await withDb(async (db) => {
    const [s] = await db.select().from(staff).where(eq(staff.mobile, E2E.md1.mobile));
    const actor = { staffId: s!.id, roles: ['MD' as const], branchId: s!.branchId, ip: null };
    const { policyId } = await savePolicyVersion(db, actor, {
      code, type: 'TOP_UP', reason: 'E2E accessibility check',
      conditions: { type: 'TOP_UP', requireKycVerified: true, noOverdueMonths: 1, maxLtvAfterBps: 7000, maxAmountPaise: '5000000' }, expectedVersion: 0,
    });
    return { actor, policyId };
  });
  const r = await seedTopUpRequest('2000000', 5000);
  await withDb((db) => pausePolicy(db, md.actor, { policyId: md.policyId, reason: 'E2E accessibility check done' }));
  return { ...r, code };
}
