// Stage 3b contracts: the request-type registry (3a's GOLD_LOAN branches replaced; every 3b type registered with its data
// schema, raise permission, shape rules, returned href and payout purpose) and the policy hook's two decisions (APPROVE /
// ROUTE_TO_ROLE). evaluatePolicies is mocked here (F implements it); the engine's handling is the contract.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { approvalChainVersions, approvals, asc, eq, loans, policies, policyVersions, requestHistory, requests } from '@mmgc/db';
import { createTestDb, insertTestScheme, type TestDb } from '@mmgc/db/testing';
import { DEFAULT_STAGE3B_CHAINS, DEFAULT_STAGE5_CHAINS, REQUEST_TYPES, chainDefinitionSchema } from '@mmgc/domain';
import { ForbiddenError, PERMISSIONS, ValidationError } from '@mmgc/platform';
import { makeStaff, seedConcern, type TestStaff } from '@mmgc/platform/testing';
import type { PolicyDecision, PolicyRequestView } from './types';

const policy = vi.hoisted(() => ({ decide: null as null | ((v: PolicyRequestView) => PolicyDecision | null) }));
vi.mock('./policies', () => ({ evaluatePolicies: async (_db: unknown, v: PolicyRequestView) => policy.decide?.(v) ?? null }));

const { REQUEST_TYPE_REGISTRY, assertRequestShape, parseRequestData, returnedHrefFor } = await import('./request-types');
const { decideStep, getRequest, raiseRequest } = await import('./requests');
const { goldLoanInput, makeAppraisal, makeCustomer, setApprovalLimit } = await import('./test-helpers');

describe('request-type registry (pure)', () => {
  it('registers every request type with a raise permission that exists and a payout purpose only for chains that pay out', () => {
    expect(Object.keys(REQUEST_TYPE_REGISTRY).sort()).toEqual([...REQUEST_TYPES].sort());
    for (const e of Object.values(REQUEST_TYPE_REGISTRY)) {
      expect(PERMISSIONS, e.type).toContain(e.raisePermission);
      const chain = e.type === 'GOLD_LOAN' ? null : e.type in DEFAULT_STAGE5_CHAINS
        ? DEFAULT_STAGE5_CHAINS[e.type as keyof typeof DEFAULT_STAGE5_CHAINS] : DEFAULT_STAGE3B_CHAINS[e.type as keyof typeof DEFAULT_STAGE3B_CHAINS];
      if (chain) expect(e.payoutPurpose !== null, e.type).toBe(chain.steps.some((s) => s.kind === 'PAYOUT_PREPARE'));
    }
    expect(REQUEST_TYPE_REGISTRY.GOLD_LOAN).toMatchObject({ raisePermission: 'requests.raise', payoutPurpose: 'LOAN_DISBURSAL', appraisal: 'REQUIRED' });
    // Review m3: a chain that pays out is completed by its payout; every other type by its own service and permission.
    for (const e of Object.values(REQUEST_TYPE_REGISTRY)) {
      expect(e.completion.by === 'PAYOUT', e.type).toBe(e.payoutPurpose !== null);
      if (e.completion.by === 'SERVICE') expect(PERMISSIONS, e.type).toContain(e.completion.permission);
    }
    expect(returnedHrefFor('GOLD_LOAN', 'r1')).toBe('/loans/new?request=r1');
    expect(returnedHrefFor('PAYMENT_REVERSAL', 'r1')).toBe('/approvals?open=r1');
  });
  it('validates data per type and checks it against the request columns', () => {
    const loanId = '00000000-0000-4000-8000-000000000001';
    const paymentId = '00000000-0000-4000-8000-000000000002';
    const d = parseRequestData('PAYMENT_REVERSAL', { paymentId, loanId, reason: 'Wrong loan' });
    expect(() => assertRequestShape('PAYMENT_REVERSAL', d, { amountPaise: null, appraisalId: null, loanId })).not.toThrow();
    expect(() => assertRequestShape('PAYMENT_REVERSAL', d, { amountPaise: null, appraisalId: null, loanId: paymentId })).toThrow('The loan does not match the request.');
    expect(() => assertRequestShape('PAYMENT_REVERSAL', d, { amountPaise: '100', appraisalId: null, loanId })).toThrow('This request has no amount.');
    expect(() => parseRequestData('PAYMENT_REVERSAL', { paymentId, loanId })).toThrow(ValidationError);
    expect(() => parseRequestData('NOPE', {})).toThrow(ValidationError);
  });
  it('a renewal request carries the new loan principal as its amount (interest is paid first, never added — MMGC 1.5)', () => {
    const u = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
    const d = parseRequestData('LOAN_RENEWAL', {
      loanId: u(1), lotId: u(2), concernId: u(3), schemeId: u(4), schemeVersion: 1, schemeChoiceReason: null, oldLoanClosingRules: 'NOT_APPLY', renewalDayInterest: 'BOTH_LOANS',
      interestToPayPaise: '3000', penalToPayPaise: '0', principalReductionPaise: '0', requiredPaymentPaise: '3000', carriedPrincipalPaise: '100000',
      eligiblePaise: '120000', ltvAfterBps: 6500, rateDate: '2026-12-01', goldRateIds: [u(5)], asOf: '2026-12-01',
    });
    expect(() => assertRequestShape('LOAN_RENEWAL', d, { amountPaise: '100000', appraisalId: null, loanId: u(1) })).not.toThrow();
    expect(() => assertRequestShape('LOAN_RENEWAL', d, { amountPaise: '103000', appraisalId: null, loanId: u(1) })).toThrow('The renewal amount does not match the request.');
  });
});

let t: TestDb;
let ops: TestStaff;
let valuer: TestStaff;
let checker: TestStaff;
let oh: TestStaff;
let md: TestStaff;
let acc: TestStaff;
let customer: { id: string; cid: string; branchId: string };

beforeAll(async () => {
  t = await createTestDb();
  ops = await makeStaff(t.db, { roles: ['OPERATIONS'] });
  valuer = await makeStaff(t.db, { roles: ['APPRAISER'] });
  checker = await makeStaff(t.db, { roles: ['APPRAISER'] });
  oh = await makeStaff(t.db, { roles: ['OH'] });
  md = await makeStaff(t.db, { roles: ['MD'] });
  acc = await makeStaff(t.db, { roles: ['ACCOUNTS'] });
  customer = await makeCustomer(t.db);
  await setApprovalLimit(t.db, md.id, '20000000');
});
afterAll(async () => { await t.drop(); });
beforeEach(() => { policy.decide = null; });

/** A policy with versions 1 … `active` (only the last ACTIVE) — the DB accepts a policy decision only under it (0026, review I3). */
async function seedPolicy(code: string, type: 'TOP_UP' | 'REPEAT_CUSTOMER_GOLD_LOAN', active: number) {
  const conditions = type === 'TOP_UP'
    ? { type, requireKycVerified: true, noOverdueMonths: 6, maxLtvAfterBps: 7000, maxAmountPaise: '5000000' }
    : { type, minClosedLoans: 2, maxAmountPaise: '10000000', maxLtvBps: 7000 };
  const [p] = await t.db.insert(policies).values({ code, type, createdBy: md.id }).returning();
  for (let v = 1; v <= active; v++) {
    await t.db.insert(policyVersions).values({ policyId: p!.id, version: v, status: v === active ? 'ACTIVE' : 'PAUSED', conditions, reason: `Version ${v}`, createdBy: md.id });
  }
}

const history = async (id: string) =>
  t.db.select().from(requestHistory).where(eq(requestHistory.requestId, id)).orderBy(asc(requestHistory.seq));

describe('seeded 3b chains', () => {
  it('each 3b type has version 1 = DEFAULT_STAGE3B_CHAINS', async () => {
    for (const [type, chain] of Object.entries(DEFAULT_STAGE3B_CHAINS)) {
      const [row] = await t.db.select().from(approvalChainVersions).where(eq(approvalChainVersions.requestType, type));
      expect(chainDefinitionSchema.parse(row!.definition), type).toEqual(chain);
    }
  });
});

describe('raise permission per type (registry)', () => {
  it('Accounts cannot raise a gold loan; Operations cannot raise a payment reversal (its own permission)', async () => {
    const appraisalId = await makeAppraisal(t.db, customer, valuer.id);
    await expect(raiseRequest(t.db, acc.actor, goldLoanInput(customer.id, appraisalId, '1000000'))).rejects.toThrow(ForbiddenError);
    const loanId = '00000000-0000-4000-8000-000000000009';
    await expect(raiseRequest(t.db, ops.actor, {
      type: 'PAYMENT_REVERSAL', customerId: customer.id, amountPaise: null, loanId,
      data: { paymentId: '00000000-0000-4000-8000-000000000008', loanId, reason: 'Wrong loan' },
    })).rejects.toThrow(ForbiddenError);
  });
});

describe('policy hook (PolicyDecision)', () => {
  it('null keeps 3a behaviour: people decide every step', async () => {
    const appraisalId = await makeAppraisal(t.db, customer, valuer.id);
    const r = await raiseRequest(t.db, ops.actor, goldLoanInput(customer.id, appraisalId, '1000000'));
    expect(r.currentStep).toBe('APPRAISER_CHECK');
  });
  it('APPROVE approves CHECK / APPROVE steps with the evidence and stops at the payout (never PAYOUT_*)', async () => {
    // A top-up (the policy type that approves LOAN_TOPUP) under the current version 3 of TEST_POLICY.
    await seedPolicy('TEST_POLICY', 'TOP_UP', 3);
    const grc = await seedConcern(t.db, 'GRC');
    const scheme = await insertTestScheme(t.db, grc.id);
    const [loan] = await t.db.insert(loans).values({
      customerId: customer.id, concernId: grc.id, type: 'GOLD', subHead: 'GRC 8801', principalPaise: 10_000_000n, source: 'NATIVE', loanDate: '2026-10-01', ...scheme,
    }).returning();
    const u = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
    const seen: string[] = [];
    policy.decide = (v) => { seen.push(v.stepCode); return { action: 'APPROVE', policyCode: 'TEST_POLICY', policyVersion: 3, evidence: { ltvBps: 6000 } }; };
    const r = await raiseRequest(t.db, ops.actor, {
      type: 'LOAN_TOPUP', customerId: customer.id, amountPaise: '1000000', loanId: loan!.id,
      data: {
        loanId: loan!.id, amountPaise: '1000000', eligibleTotalPaise: '12000000', maxTopUpPaise: '2000000', settleInterestPaise: '30000', settlePenalPaise: '0',
        netPayoutPaise: '970000', newPrincipalPaise: '11000000', ltvAfterBps: 6000, rules: { tenure: 'KEEP_MATURITY', minimumDaysOnTopUp: 'NOT_APPLY' },
        rateDate: '2026-12-01', goldRateIds: [u(1)], asOf: '2026-12-01',
      },
    });
    expect(r.currentStep).toBe('PAYOUT_PREPARE');
    expect(seen).toEqual(['OH_APPROVAL']);
    const rows = await t.db.select().from(approvals).where(eq(approvals.requestId, r.requestId));
    expect(rows.map((a) => [a.stepCode, a.decidedBy, a.policyCode, a.policyVersion, a.evidence])).toEqual([
      ['OH_APPROVAL', null, 'TEST_POLICY', 3, { ltvBps: 6000 }],
    ]);
  });
  it('the DB refuses a policy decision the hook returns under a version that is not current (a pause commits first)', async () => {
    policy.decide = () => ({ action: 'APPROVE', policyCode: 'TEST_POLICY', policyVersion: 2, evidence: { ltvBps: 6000 } });
    const appraisalId = await makeAppraisal(t.db, customer, valuer.id);
    await expect(raiseRequest(t.db, ops.actor, goldLoanInput(customer.id, appraisalId, '1000000'))).rejects.toThrow();
  });
  it('ROUTE_TO_ROLE sends the MD approval step to the OH, who decides it (history POLICY_ROUTED with the evidence)', async () => {
    await seedPolicy('REPEAT', 'REPEAT_CUSTOMER_GOLD_LOAN', 1);
    policy.decide = (v) => (v.stepRole === 'MD'
      ? { action: 'ROUTE_TO_ROLE', role: 'OH', policyCode: 'REPEAT', policyVersion: 1, evidence: { closedLoans: 4 } }
      : null);
    const appraisalId = await makeAppraisal(t.db, customer, valuer.id);
    // ₹5,00,000 is above the test OH limit (₹2,00,000), so the chain needs the MD step.
    let r = await raiseRequest(t.db, ops.actor, goldLoanInput(customer.id, appraisalId, '50000000'));
    expect(r.currentStep).toBe('APPRAISER_CHECK');
    r = { ...r, ...(await decideStep(t.db, checker.actor, { requestId: r.requestId, expectedVersion: r.version, decision: 'APPROVE' })) };
    const row = (await t.db.select().from(requests).where(eq(requests.id, r.requestId)))[0]!;
    expect(row).toMatchObject({ currentStep: 'MD_APPROVAL', assigneeRole: 'OH' });
    expect(row.policyRoute).toEqual({ round: 1, stepCode: 'MD_APPROVAL', role: 'OH', policyCode: 'REPEAT', policyVersion: 1 });
    const routed = (await history(r.requestId)).find((h) => h.action === 'POLICY_ROUTED');
    expect(routed?.details).toMatchObject({ policyCode: 'REPEAT', toRole: 'OH', evidence: { closedLoans: 4 } });
    expect((await getRequest(t.db, oh.actor, r.requestId)).can.decide).toBe(true);
    const done = await decideStep(t.db, oh.actor, { requestId: r.requestId, expectedVersion: row.version, decision: 'APPROVE' });
    expect(done.currentStep).toBe('PAYOUT_PREPARE');
    const [mdStep] = await t.db.select().from(approvals).where(eq(approvals.stepCode, 'MD_APPROVAL'));
    expect(mdStep).toMatchObject({ decidedBy: oh.id, policyCode: null });
  });
  it('a route is ignored for a step that is not an MD approval', async () => {
    policy.decide = () => ({ action: 'ROUTE_TO_ROLE', role: 'OH', policyCode: 'REPEAT', policyVersion: 1, evidence: {} });
    const appraisalId = await makeAppraisal(t.db, customer, valuer.id);
    const r = await raiseRequest(t.db, ops.actor, goldLoanInput(customer.id, appraisalId, '1000000'));
    const row = (await t.db.select().from(requests).where(eq(requests.id, r.requestId)))[0]!;
    expect(row).toMatchObject({ currentStep: 'APPRAISER_CHECK', assigneeRole: 'APPRAISER', policyRoute: null });
  });
});
