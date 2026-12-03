// Track F: the policy hook against a real database (PDF §12.1, §12.2). A matching ACTIVE policy approves the CHECK /
// APPROVE steps of its request type with the evidence stored on the approvals row, and never a payout step; a repeat
// customer's gold loan sends the MD step to the OH, who still decides; a paused or superseded version is never used;
// missing data fails closed; a pause that commits first wins the race. Thresholds are TEST values, not MMGC rules.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { approvals, asc, count, eq, loans, policies, requestHistory, requests, sql, type Db } from '@mmgc/db';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { EngineRuleRequiredError, LoanEventError, SchemeConfigError, policyEvidenceSchema, todayIST, type PolicyConditions } from '@mmgc/domain';
import { makeStaff, seedBranch, type TestStaff } from '@mmgc/platform/testing';
import { evaluatePolicies } from './policies';
import { classifyEngineError, loanRepaymentFacts } from './policy-facts';
import { pausePolicy, resumePolicy, savePolicyVersion } from './policy-store';
import {
  REPEAT_TEST, RENEWAL_TEST, TOP_UP_TEST, goldLoanRequest, makeClosedLoan, makeGoldLoan, makeLoanOnLot, makePolicyCustomer, makePolicyScheme,
  makeValuedAppraisal, renewalInput, topUpInput, type PolicyWorld,
} from './policy-test-fixtures';
import { decideStep, raiseRequest } from './requests';
import { setApprovalLimit } from './test-helpers';

let t: TestDb;
let w: PolicyWorld;
let checker: TestStaff;
let oh: TestStaff;
let md: TestStaff;
let md2: TestStaff;
let branchId: string;
let codeNo = 0;

beforeAll(async () => {
  t = await createTestDb();
  branchId = (await seedBranch(t.db)).id;
  const ops = await makeStaff(t.db, { roles: ['OPERATIONS'] });
  const valuer = await makeStaff(t.db, { roles: ['APPRAISER'] });
  checker = await makeStaff(t.db, { roles: ['APPRAISER'] });
  oh = await makeStaff(t.db, { roles: ['OH'] });
  md = await makeStaff(t.db, { roles: ['MD'] });
  md2 = await makeStaff(t.db, { roles: ['MD'] });
  await setApprovalLimit(t.db, md.id, '20000000'); // TEST: OH approves up to ₹2,00,000
  w = { db: t.db, ops, valuer, ...(await makePolicyScheme(t.db)) };
});
afterAll(async () => { await t.drop(); });

/** A new ACTIVE policy (a fresh code); returns its id. */
async function policy(conditions: PolicyConditions, db: Db = t.db): Promise<{ policyId: string; code: string }> {
  const code = `TEST_${conditions.type.slice(0, 6)}_${++codeNo}`;
  const { policyId } = await savePolicyVersion(db, md.actor, { code, type: conditions.type, conditions, reason: 'Test policy', expectedVersion: 0 });
  return { policyId, code };
}
/** Pauses a policy so it does not decide later tests' requests. */
const pause = (policyId: string) => pausePolicy(t.db, md2.actor, { policyId, reason: 'Test over' });

const customer = (flags: string[] = []) => makePolicyCustomer(t.db, branchId, flags);
const policyApprovals = (requestId: string) =>
  t.db.select().from(approvals).where(eq(approvals.requestId, requestId)).orderBy(asc(approvals.decidedAt));
const history = (requestId: string) => t.db.select().from(requestHistory).where(eq(requestHistory.requestId, requestId)).orderBy(asc(requestHistory.seq));

/** A clean loan (33 days old: its first due is within grace, and its history covers a 1-month window). */
const cleanLoan = async (c: { id: string; branchId: string }) => (await makeGoldLoan(w, c, 33)).loanId;

describe('MMGC starts with no policies', () => {
  it('no policy exists, and every step goes to people', async () => {
    expect((await t.db.select({ n: count() }).from(policies))[0]!.n).toBe(0);
    const c = await customer();
    const r = await raiseRequest(t.db, w.ops.actor, topUpInput(c.id, await cleanLoan(c), '100000', 5000));
    expect(r.currentStep).toBe('OH_APPROVAL');
  });
});

describe('TOP_UP', () => {
  it('approves the OH step of a matching top-up and stops at the payout (Accounts, a second person checks)', async () => {
    const { policyId, code } = await policy(TOP_UP_TEST);
    const c = await customer();
    const loanId = await cleanLoan(c);
    const r = await raiseRequest(t.db, w.ops.actor, topUpInput(c.id, loanId, '4999999', 6999));
    expect(r).toMatchObject({ status: 'PENDING', currentStep: 'PAYOUT_PREPARE' });
    const [row] = await t.db.select().from(requests).where(eq(requests.id, r.requestId));
    expect(row).toMatchObject({ assigneeRole: 'ACCOUNTS' });
    const [a] = await policyApprovals(r.requestId);
    expect(a).toMatchObject({ stepCode: 'OH_APPROVAL', stepKind: 'APPROVE', decision: 'APPROVED', decidedBy: null, policyCode: code, policyVersion: 1 });
    // Evidence: the version and the exact data used — every condition with its threshold and the value seen.
    const e = policyEvidenceSchema.parse(a!.evidence);
    expect(e).toMatchObject({ policyCode: code, policyVersion: 1, type: 'TOP_UP' });
    expect(e.checks.map((x) => [x.condition, x.threshold, x.actual, x.passed])).toEqual([
      ['KYC_VERIFIED', true, true, true],
      ['LOAN_HISTORY_READABLE', true, true, true],
      ['HISTORY_COVERS_WINDOW', e.checks[2]!.threshold, (await t.db.select({ d: loans.loanDate }).from(loans).where(eq(loans.id, loanId)))[0]!.d, true],
      ['NO_OVERDUE_MONTHS', 1, 0, true],
      ['LTV_BELOW_BPS', 7000, 6999, true],
      ['AMOUNT_BELOW_PAISE', '5000000', '4999999', true],
    ]);
    expect((await history(r.requestId)).map((h) => h.action)).toContain('POLICY_APPROVED');
    // A policy never decides a payout step: the payout steps are still waiting for Accounts.
    await pause(policyId);
  });

  it.each([
    ['the amount is exactly the limit (₹50,000 is not below ₹50,000)', '5000000', 6999, []],
    ['the LTV after the top-up is exactly 70 %', '100000', 7000, []],
    ['the customer is flagged (Aadhaar not verified)', '100000', 5000, ['AADHAAR_UNVERIFIED']],
    ['the customer is flagged (imported record unchecked)', '100000', 5000, ['IMPORTED_UNCHECKED']],
  ] as const)('goes to people when %s', async (_why, amount, ltv, flags) => {
    const { policyId } = await policy(TOP_UP_TEST);
    const c = await customer([...flags]);
    const r = await raiseRequest(t.db, w.ops.actor, topUpInput(c.id, await cleanLoan(c), amount, ltv));
    expect(r.currentStep).toBe('OH_APPROVAL');
    expect(await policyApprovals(r.requestId)).toEqual([]);
    await pause(policyId);
  });

  it('goes to people when the loan was overdue in the window, or is younger than the window (not proven clean — F-6)', async () => {
    const { policyId } = await policy(TOP_UP_TEST);
    const c = await customer();
    const overdue = (await makeGoldLoan(w, c, 70)).loanId; // first due ~40 days ago, unpaid beyond grace
    const young = (await makeGoldLoan(w, c, 10)).loanId;
    for (const loanId of [overdue, young]) {
      const r = await raiseRequest(t.db, w.ops.actor, topUpInput(c.id, loanId, '100000', 5000));
      expect(r.currentStep).toBe('OH_APPROVAL');
    }
    const h = await loanRepaymentFacts(t.db, overdue, 1, todayIST());
    expect(h.overdueCount).toBeGreaterThan(0);
    await pause(policyId);
  });

  it('a loan whose dues cannot be worked out fails closed (no events; no scheme) — the facts say why', async () => {
    const c = await customer();
    const [noEvents] = await t.db.insert(loans).values({
      customerId: c.id, concernId: w.concernId, type: 'GOLD', subHead: 'GRC NE1', principalPaise: 1_000_000n, source: 'NATIVE', loanDate: todayIST(), ...w.scheme,
    }).returning();
    expect(await loanRepaymentFacts(t.db, noEvents!.id, 1, todayIST())).toMatchObject({ unreadable: 'UNREADABLE', overdueCount: null });
    expect(await loanRepaymentFacts(t.db, '00000000-0000-4000-8000-000000000000', 1, todayIST())).toMatchObject({ unreadable: 'NO_LOAN' });
    const { policyId } = await policy(TOP_UP_TEST);
    const r = await raiseRequest(t.db, w.ops.actor, topUpInput(c.id, noEvents!.id, '100000', 5000));
    expect(r.currentStep).toBe('OH_APPROVAL');
    await pause(policyId);
  });

  it('an engine refusal for a missing scheme rule (AM-15) reads as SCHEME_RULE_MISSING; other engine errors as UNREADABLE', () => {
    expect(classifyEngineError(new EngineRuleRequiredError('partMonthAfterByDays', 'missing'))).toBe('SCHEME_RULE_MISSING');
    expect(classifyEngineError(new LoanEventError('bad'))).toBe('UNREADABLE');
    expect(classifyEngineError(new SchemeConfigError('bad'))).toBe('UNREADABLE');
    expect(classifyEngineError(new Error('db down'))).toBeNull();
  });

  it('a paused version is never used; resuming is a new ACTIVE version', async () => {
    const { policyId, code } = await policy(TOP_UP_TEST);
    await pause(policyId);
    const c = await customer();
    let r = await raiseRequest(t.db, w.ops.actor, topUpInput(c.id, await cleanLoan(c), '100000', 5000));
    expect(r.currentStep).toBe('OH_APPROVAL');
    const { version } = await resumePolicy(t.db, md.actor, { policyId, reason: 'Checked, resume', expectedVersion: 2 });
    expect(version).toBe(3);
    r = await raiseRequest(t.db, w.ops.actor, topUpInput(c.id, await cleanLoan(c), '100000', 5000));
    expect(r.currentStep).toBe('PAYOUT_PREPARE');
    expect((await policyApprovals(r.requestId))[0]).toMatchObject({ policyCode: code, policyVersion: 3 });
    await pause(policyId);
  });

  it('a superseded version is never used: the current version\'s numbers decide', async () => {
    const { policyId, code } = await policy(TOP_UP_TEST); // v1: below ₹50,000
    await savePolicyVersion(t.db, md.actor, { code, type: 'TOP_UP', conditions: { ...TOP_UP_TEST, maxAmountPaise: '100000' }, reason: 'Lower to ₹1,000', expectedVersion: 1 });
    const c = await customer();
    const big = await raiseRequest(t.db, w.ops.actor, topUpInput(c.id, await cleanLoan(c), '200000', 5000)); // ₹2,000: v1 would approve
    expect(big.currentStep).toBe('OH_APPROVAL');
    const small = await raiseRequest(t.db, w.ops.actor, topUpInput(c.id, await cleanLoan(c), '50000', 5000));
    expect(small.currentStep).toBe('PAYOUT_PREPARE');
    expect((await policyApprovals(small.requestId))[0]).toMatchObject({ policyCode: code, policyVersion: 2 });
    await pause(policyId);
  });

  it('is never asked about another request type, and never about a payout step', async () => {
    const { policyId } = await policy(TOP_UP_TEST);
    const c = await customer();
    const loanId = await cleanLoan(c);
    const view = {
      id: '00000000-0000-4000-8000-000000000001', type: 'LOAN_TOPUP', customerId: c.id, branchId, amountPaise: 100000n, stepCode: 'OH_APPROVAL',
      stepKind: 'APPROVE' as const, stepRole: 'OH' as const, round: 1, loanId, appraisalId: null, data: topUpInput(c.id, loanId, '100000', 5000).data,
    };
    expect(await t.db.transaction((tx) => evaluatePolicies(tx, view))).toMatchObject({ action: 'APPROVE' });
    expect(await t.db.transaction((tx) => evaluatePolicies(tx, { ...view, stepKind: 'PAYOUT_PREPARE' as never }))).toBeNull();
    expect(await t.db.transaction((tx) => evaluatePolicies(tx, { ...view, type: 'GOLD_LOAN' }))).toBeNull();
    // The data must be the request's own: another customer's loan is not read.
    const other = await customer();
    expect(await t.db.transaction((tx) => evaluatePolicies(tx, { ...view, customerId: other.id }))).toBeNull();
    await pause(policyId);
  });
});

describe('RENEWAL', () => {
  it('approves a clean renewal of the same gold (no payout: the request completes) and refuses other gold / an unknown LTV', async () => {
    const { policyId, code } = await policy(RENEWAL_TEST);
    const c = await customer();
    const a = await makeLoanOnLot(w, c, 33);
    const r = await raiseRequest(t.db, w.ops.actor, renewalInput(c.id, a.loanId, a.lotId, w.concernId, w.scheme, 6999));
    expect(r.status).toBe('COMPLETED');
    const [ap] = await policyApprovals(r.requestId);
    expect(ap).toMatchObject({ decidedBy: null, policyCode: code, policyVersion: 1 });
    expect(policyEvidenceSchema.parse(ap!.evidence).checks[0]).toEqual({ condition: 'SAME_GOLD', threshold: true, actual: true, passed: true });

    const b = await makeLoanOnLot(w, c, 33);
    const otherGold = await raiseRequest(t.db, w.ops.actor, renewalInput(c.id, b.loanId, a.lotId, w.concernId, w.scheme, 5000));
    expect(otherGold.currentStep).toBe('OH_APPROVAL');
    const d = await makeLoanOnLot(w, c, 33);
    const noLtv = await raiseRequest(t.db, w.ops.actor, renewalInput(c.id, d.loanId, d.lotId, w.concernId, w.scheme, null));
    expect(noLtv.currentStep).toBe('OH_APPROVAL');
    await pause(policyId);
  });
});

describe('REPEAT_CUSTOMER_GOLD_LOAN', () => {
  it('sends the MD step to the OH (who still decides) for a repeat customer; never approves; 1 closed loan is not enough', async () => {
    const { policyId, code } = await policy(REPEAT_TEST);
    const repeat = await customer();
    await makeClosedLoan(w, repeat);
    await makeClosedLoan(w, repeat);
    // ₹5,00,000 is above the test OH limit (₹2,00,000), so the chain has an MD step; LTV 50 % against ₹10,00,000 of gold.
    let r = await raiseRequest(t.db, w.ops.actor, goldLoanRequest(repeat.id, await makeValuedAppraisal(w, repeat, 100_000_000n), '50000000'));
    expect(r.currentStep).toBe('APPRAISER_CHECK'); // the check is a person's: a route never approves
    r = { ...r, ...(await decideStep(t.db, checker.actor, { requestId: r.requestId, expectedVersion: r.version, decision: 'APPROVE' })) };
    const [row] = await t.db.select().from(requests).where(eq(requests.id, r.requestId));
    expect(row).toMatchObject({ currentStep: 'MD_APPROVAL', assigneeRole: 'OH', policyRoute: { round: 1, stepCode: 'MD_APPROVAL', role: 'OH', policyCode: code, policyVersion: 1 } });
    const routed = (await history(r.requestId)).find((h) => h.action === 'POLICY_ROUTED')!;
    const e = policyEvidenceSchema.parse((routed.details as { evidence: unknown }).evidence);
    expect(e.checks.map((x) => [x.condition, x.actual, x.passed])).toEqual([['MIN_CLOSED_LOANS', 2, true], ['AMOUNT_BELOW_PAISE', '50000000', true], ['LTV_BELOW_BPS', 5000, true]]);
    const done = await decideStep(t.db, oh.actor, { requestId: r.requestId, expectedVersion: row!.version, decision: 'APPROVE' });
    expect(done.currentStep).toBe('PAYOUT_PREPARE');
    expect((await policyApprovals(r.requestId)).every((a) => a.policyCode === null)).toBe(true);

    const once = await customer();
    await makeClosedLoan(w, once);
    let s = await raiseRequest(t.db, w.ops.actor, goldLoanRequest(once.id, await makeValuedAppraisal(w, once, 100_000_000n), '50000000'));
    s = { ...s, ...(await decideStep(t.db, checker.actor, { requestId: s.requestId, expectedVersion: s.version, decision: 'APPROVE' })) };
    expect((await t.db.select().from(requests).where(eq(requests.id, s.requestId)))[0]).toMatchObject({ currentStep: 'MD_APPROVAL', assigneeRole: 'MD', policyRoute: null });
    await pause(policyId);
  });
});

/** Waits until some session is blocked on an advisory lock (the other side of a race is queued). */
async function waitForAdvisoryWait(db: Db): Promise<void> {
  for (let i = 0; i < 100; i++) {
    const [r] = await db.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND NOT granted`).then((x) => x.rows);
    if ((r?.n ?? 0) > 0) return;
    await new Promise((res) => setTimeout(res, 50));
  }
  throw new Error('nobody waited on the policy lock');
}

describe('pause vs evaluate (real database race, AM-6 lock)', () => {
  it('a pause that commits first wins: the request raised meanwhile waits, then goes to people', async () => {
    const { policyId } = await policy(TOP_UP_TEST);
    const c = await customer();
    const loanId = await cleanLoan(c);
    let raised: ReturnType<typeof raiseRequest> | undefined;
    await t.db.transaction(async (tx) => {
      await pausePolicy(tx, md2.actor, { policyId, reason: 'Stop it now' });
      raised = raiseRequest(t.db, w.ops.actor, topUpInput(c.id, loanId, '100000', 5000));
      await waitForAdvisoryWait(t.db);
    });
    expect((await raised!).currentStep).toBe('OH_APPROVAL');
  });

  it('an evaluation that holds the lot first commits its approval under the version current then; the pause waits for it', async () => {
    const { policyId, code } = await policy(TOP_UP_TEST);
    const c = await customer();
    const loanId = await cleanLoan(c);
    let paused: Promise<{ version: number }> | undefined;
    let requestId = '';
    await t.db.transaction(async (tx) => {
      const r = await raiseRequest(tx, w.ops.actor, topUpInput(c.id, loanId, '100000', 5000));
      expect(r.currentStep).toBe('PAYOUT_PREPARE');
      requestId = r.requestId;
      paused = pausePolicy(t.db, md2.actor, { policyId, reason: 'Stop it now' });
      await waitForAdvisoryWait(t.db);
    });
    expect(await paused!).toEqual({ version: 2 });
    expect((await policyApprovals(requestId))[0]).toMatchObject({ policyCode: code, policyVersion: 1 });
  });
});
