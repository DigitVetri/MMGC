import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { publishFinalAgreementForTests } from './test-support/final-agreement';
import { createTestDb, insertTestScheme, type TestDb } from '@mmgc/db/testing';
import { actionItems, and, appraisals, auditLog, concerns, customers, eq, isNull, requests, type Db } from '@mmgc/db';
import { ForbiddenError, ValidationError, createActionItem, updateSetting } from '@mmgc/platform';
import { makeStaff, seedBranch, seedConcern } from '@mmgc/platform/testing';
import { decideStep, getRequest } from '@mmgc/workflow';
import { addDays, goldLoanRequestDataSchema, todayIST } from '@mmgc/domain';
import { cancelGoldLoanRequest, goldLoanApprovalSummary, resubmitGoldLoanRequest, submitGoldLoanRequest } from './index';
import { offer, seedCompletedAppraisal, seedCustomer } from './journey-test-seed';

// Stage 3a integration (g-integration-notes G-3 + "Flagged customers", decision 30 Nov): the journey (track F) against
// the REAL workflow engine (track C) and the real freeAppraisal (track B) — no fakes.
let t: TestDb;
let db: Db;
let md: Awaited<ReturnType<typeof makeStaff>>;
let ops: Awaited<ReturnType<typeof makeStaff>>;
let ops2: Awaited<ReturnType<typeof makeStaff>>;
let appraiser: Awaited<ReturnType<typeof makeStaff>>;
let checker: Awaited<ReturnType<typeof makeStaff>>;
let hoId: string;
let scheme: { schemeId: string; schemeVersion: number };

beforeAll(async () => {
  t = await createTestDb();
  db = t.db;
  md = await makeStaff(db, { roles: ['MD'] });
  ops = await makeStaff(db, { roles: ['OPERATIONS'] });
  ops2 = await makeStaff(db, { roles: ['OPERATIONS'] });
  appraiser = await makeStaff(db, { roles: ['APPRAISER'] });
  checker = await makeStaff(db, { roles: ['APPRAISER'] });
  hoId = (await seedBranch(db, 'HO')).id;
  scheme = await insertTestScheme(db, (await seedConcern(db, 'GRC')).id);
  // Required settings, set explicitly (test values): rate age, OH approval limit.
  await updateSetting(db, md.actor, 'appraisal.maxRateAgeDays', 1);
  await updateSetting(db, md.actor, 'approval.limits', { ohMaxPaise: '20000000' });
  // I2: booking needs a loan number series for the concern (checked at submit); test value.
  await updateSetting(db, md.actor, 'loan.series', [{ concernCode: 'GRC', loanType: 'GOLD', prefix: 'GRC', nextNumber: 1, padding: 4 }]);
  await publishFinalAgreementForTests(db, md.actor); // decision Q4: submit and booking need a FINAL agreement
});
afterAll(async () => { await t.drop(); });

const appraised = async (customerId: string) => (await seedCompletedAppraisal(db, {
  customerId, branchId: hoId, appraiserId: appraiser.id,
  eligibility: { schemes: [offer(scheme.schemeId, { code: 'S' })], bestFitRule: null, bestFit: null },
})).id;
/** The appraiser's hand-back to Operations, as completeAppraisal raises it. */
const handBack = (appraisalId: string) => createActionItem(db, {
  kind: 'appraisal.completed', assigneeStaffId: ops.id, entityType: 'appraisal', entityId: appraisalId, href: `/loans/new?appraisal=${appraisalId}`,
  dedupeKey: `appraisal.completed:${appraisalId}`, params: { customer: 'x', cid: 'CID0000' },
});
const handBackOpen = async (appraisalId: string) =>
  (await db.select().from(actionItems).where(and(eq(actionItems.dedupeKey, `appraisal.completed:${appraisalId}`), isNull(actionItems.doneAt)))).length > 0;
const choice = () => ({ ...scheme, amountPaise: '9000000', checklist: [] });
const statusOf = async (id: string) => (await db.select({ s: appraisals.status }).from(appraisals).where(eq(appraisals.id, id)))[0]!.s;
const versionOf = async (id: string) => (await db.select({ v: requests.version }).from(requests).where(eq(requests.id, id)))[0]!.v;
const sendBack = async (requestId: string) =>
  decideStep(db, checker.actor, { requestId, expectedVersion: await versionOf(requestId), decision: 'RETURN', reason: 'Recheck the weights' });

describe('the journey on the real workflow (G-3)', () => {
  it('submit marks the appraisal USED before raising; C’s DB trigger accepts it; one audit row for the take', async () => {
    const c = await seedCustomer(db, hoId, 'Real C One');
    const a = await appraised(c.id);
    await handBack(a);
    const r = await submitGoldLoanRequest(db, ops.actor, { appraisalId: a, ...choice() });
    expect(await statusOf(a)).toBe('USED');
    // M1: the "appraisal done — continue the gold loan" item closes once the appraisal is used.
    expect(await handBackOpen(a)).toBe(false);
    expect((await getRequest(db, ops.actor, r.requestId))).toMatchObject({ status: 'PENDING', currentStep: 'APPRAISER_CHECK', appraisalId: a });
    const used = await db.select().from(auditLog).where(and(eq(auditLog.action, 'appraisal.used_by_request'), eq(auditLog.entityId, a)));
    expect(used).toHaveLength(1); // F's submit only; C's raiseRequest does not touch the appraisal
    // I3: the approver's one-screen summary reads the appraisal's frozen figures (scheme, gold, LTV at the amount).
    const d = goldLoanRequestDataSchema.parse((await getRequest(db, md.actor, r.requestId)).data);
    expect(await goldLoanApprovalSummary(db, md.actor, a, d)).toEqual({
      scheme: { code: 'S', name: 'Scheme', version: 1, rateBps: 200, interestBasis: 'MONTHLY_RATE', maxLtvBps: 7500 },
      recommended: 'NONE', netMg: 20_000, metalValuePaise: '14400000', rateDate: expect.any(String), ltvBps: 6250, // ₹90,000 ÷ ₹1,44,000
    });
    // Outside the actor's branch the appraisal's figures are not read.
    const b9 = (await seedBranch(db, 'B9')).id;
    const away = await makeStaff(db, { roles: ['OPERATIONS'] });
    expect(await goldLoanApprovalSummary(db, { ...away.actor, branchId: b9 }, a, d)).toMatchObject({ scheme: null, netMg: null, ltvBps: null });
  });

  it('resubmit on another appraisal: the old one is freed and the new one used, both audited, in one go', async () => {
    const c = await seedCustomer(db, hoId, 'Real C Two');
    const a1 = await appraised(c.id);
    const a2 = await appraised(c.id);
    const r = await submitGoldLoanRequest(db, ops.actor, { appraisalId: a1, ...choice() });
    await sendBack(r.requestId);
    await handBack(a2);
    await resubmitGoldLoanRequest(db, ops.actor, { requestId: r.requestId, expectedVersion: await versionOf(r.requestId), appraisalId: a2, ...choice() });
    expect([await statusOf(a1), await statusOf(a2)]).toEqual(['COMPLETED', 'USED']);
    expect(await handBackOpen(a2)).toBe(false); // M1: closed when the swap uses it
    const freed = await db.select().from(auditLog).where(and(eq(auditLog.action, 'appraisal.freed_by_request'), eq(auditLog.entityId, a1)));
    const used = await db.select().from(auditLog).where(and(eq(auditLog.action, 'appraisal.used_by_request'), eq(auditLog.entityId, a2)));
    expect([freed.length, used.length]).toEqual([1, 1]);
    // The freed appraisal can be used by a new request of the same customer.
    const again = await submitGoldLoanRequest(db, ops.actor, { appraisalId: a1, ...choice() });
    expect(again.requestId).not.toBe(r.requestId);
  });

  it('only the raiser resubmits; two resubmits at once — one goes through, the appraisals swap once', async () => {
    const c = await seedCustomer(db, hoId, 'Real C Three');
    const a1 = await appraised(c.id);
    const a2 = await appraised(c.id);
    const r = await submitGoldLoanRequest(db, ops.actor, { appraisalId: a1, ...choice() });
    await sendBack(r.requestId);
    const v = await versionOf(r.requestId);
    await expect(resubmitGoldLoanRequest(db, ops2.actor, { requestId: r.requestId, expectedVersion: v, ...choice() })).rejects.toBeInstanceOf(ForbiddenError);
    const results = await Promise.allSettled([
      resubmitGoldLoanRequest(db, ops.actor, { requestId: r.requestId, expectedVersion: v, appraisalId: a2, ...choice() }),
      resubmitGoldLoanRequest(db, ops.actor, { requestId: r.requestId, expectedVersion: v, appraisalId: a2, ...choice() }),
    ]);
    expect(results.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    expect([await statusOf(a1), await statusOf(a2)]).toEqual(['COMPLETED', 'USED']);
    expect((await db.select().from(auditLog).where(and(eq(auditLog.action, 'appraisal.used_by_request'), eq(auditLog.entityId, a2))))).toHaveLength(1);
  });

  it('cancel and freeing the appraisal happen in ONE transaction (no cancelled request with a USED appraisal)', async () => {
    const c = await seedCustomer(db, hoId, 'Real C Four');
    const a = await appraised(c.id);
    const r = await submitGoldLoanRequest(db, ops.actor, { appraisalId: a, ...choice() });
    await expect(db.transaction(async (tx) => {
      await cancelGoldLoanRequest(tx, ops.actor, { requestId: r.requestId, expectedVersion: await versionOf(r.requestId), reason: 'Customer left' });
      throw new Error('fails after the cancel');
    })).rejects.toThrow('fails after');
    expect([(await getRequest(db, ops.actor, r.requestId)).status, await statusOf(a)]).toEqual(['PENDING', 'USED']);
    await cancelGoldLoanRequest(db, ops.actor, { requestId: r.requestId, expectedVersion: await versionOf(r.requestId), reason: 'Customer left' });
    expect([(await getRequest(db, ops.actor, r.requestId)).status, await statusOf(a)]).toEqual(['CANCELLED', 'COMPLETED']);
    // One way to free per case: a cancel frees through B's freeAppraisal (audited), a resubmit swap through C (audited).
    expect(await db.select().from(auditLog).where(and(eq(auditLog.action, 'appraisal.freed'), eq(auditLog.entityId, a)))).toHaveLength(1);
  });
});

describe('product owner 30 Nov (Q2): a rejected request frees its appraisal for reuse', () => {
  const reject = async (requestId: string) =>
    decideStep(db, checker.actor, { requestId, expectedVersion: await versionOf(requestId), decision: 'REJECT', reason: 'Amount too high' });
  it('reject frees it at once (audited); a new request reuses it while the gold rate is young enough', async () => {
    const c = await seedCustomer(db, hoId, 'Reject Reuse');
    const a = await appraised(c.id);
    const r = await submitGoldLoanRequest(db, ops.actor, { appraisalId: a, ...choice() });
    await reject(r.requestId);
    expect([(await getRequest(db, ops.actor, r.requestId)).status, await statusOf(a)]).toEqual(['REJECTED', 'COMPLETED']);
    expect(await db.select().from(auditLog).where(and(eq(auditLog.action, 'appraisal.freed_by_request'), eq(auditLog.entityId, a)))).toHaveLength(1);
    const again = await submitGoldLoanRequest(db, ops.actor, { appraisalId: a, ...choice(), amountPaise: '8000000' });
    expect(again.requestId).not.toBe(r.requestId);
    expect(await statusOf(a)).toBe('USED');
  });
  it('the reuse is refused once the gold rate is older than appraisal.maxRateAgeDays (the submit check)', async () => {
    const c = await seedCustomer(db, hoId, 'Reject Too Old');
    const a = await appraised(c.id);
    const r = await submitGoldLoanRequest(db, ops.actor, { appraisalId: a, ...choice() });
    await reject(r.requestId);
    // Time passes: the appraisal's rate is now 5 days old (maxRateAgeDays is 1 here).
    await db.update(appraisals).set({ rateDate: addDays(todayIST(), -5) }).where(eq(appraisals.id, a));
    const e = await submitGoldLoanRequest(db, ops.actor, { appraisalId: a, ...choice() }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ValidationError);
    expect((e as Error).message).toMatch(/more than 1 day\(s\) ago\. Appraise the gold again/);
    expect(await statusOf(a)).toBe('COMPLETED');
  });
});

describe('G-1: no lending under an inactive concern', () => {
  it('a submit on a scheme whose concern was switched off is refused, nothing is used', async () => {
    const c = await seedCustomer(db, hoId, 'Concern Off');
    const off = await seedConcern(db, 'OFFC');
    const s = await insertTestScheme(db, off.id);
    const [a] = [(await seedCompletedAppraisal(db, {
      customerId: c.id, branchId: hoId, appraiserId: appraiser.id,
      eligibility: { schemes: [offer(s.schemeId, { code: 'OFF' })], bestFitRule: null, bestFit: null },
    })).id];
    await db.update(concerns).set({ active: false }).where(eq(concerns.id, off.id));
    const e = await submitGoldLoanRequest(db, ops.actor, { appraisalId: a!, ...s, amountPaise: '9000000', checklist: [] }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ValidationError);
    expect((e as Error).message).toMatch(/concern/);
    expect(await statusOf(a!)).toBe('COMPLETED');
  });
});

describe('flagged customers (decision 30 Nov: customers.flaggedLoanPolicy, no default)', () => {
  const flagged = async (name: string, flags: string[]) => {
    const c = await seedCustomer(db, hoId, name);
    await db.update(customers).set({ riskFlags: flags }).where(eq(customers.id, c.id));
    return c;
  };
  // Order matters: settings are append-only, so the unset case runs first.
  it('while the MD has not chosen: a flagged customer’s loan is refused in plain words; an unflagged one goes ahead', async () => {
    const c = await flagged('Flag Unset', ['AADHAAR_UNVERIFIED']);
    const a = await appraised(c.id);
    const e = await submitGoldLoanRequest(db, ops.actor, { appraisalId: a, ...choice() }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ValidationError);
    expect((e as Error).message).toMatch(/The MD must choose how to treat flagged customers/);
    expect(await statusOf(a)).toBe('COMPLETED');
    // A flag that is not about identity (e.g. an expired document) does not stop the loan.
    const other = await flagged('Flag Other', ['DOCUMENT_EXPIRED']);
    await submitGoldLoanRequest(db, ops.actor, { appraisalId: await appraised(other.id), ...choice() });
  });
  it('BLOCK: refused while Aadhaar is unverified or the imported record is unchecked', async () => {
    await updateSetting(db, md.actor, 'customers.flaggedLoanPolicy', 'BLOCK');
    for (const flag of ['AADHAAR_UNVERIFIED', 'IMPORTED_UNCHECKED']) {
      const c = await flagged(`Flag Block ${flag}`, [flag]);
      const e = await submitGoldLoanRequest(db, ops.actor, { appraisalId: await appraised(c.id), ...choice() }).catch((x: unknown) => x);
      expect(e).toBeInstanceOf(ValidationError);
      expect((e as Error).message).toMatch(/blocks loans/);
    }
  });
  it('WARN: allowed, and the flags are recorded on the request for the approvers', async () => {
    await updateSetting(db, md.actor, 'customers.flaggedLoanPolicy', 'WARN');
    const c = await flagged('Flag Warn', ['AADHAAR_UNVERIFIED', 'IMPORTED_UNCHECKED', 'NAME_MISMATCH']);
    const r = await submitGoldLoanRequest(db, ops.actor, { appraisalId: await appraised(c.id), ...choice() });
    const [row] = await db.select({ data: requests.data }).from(requests).where(eq(requests.id, r.requestId));
    expect((row!.data as { riskFlagsWarned?: string[] }).riskFlagsWarned).toEqual(['AADHAAR_UNVERIFIED', 'IMPORTED_UNCHECKED']);
  });
  it('BLOCK again: a resubmit is refused too (the policy is checked again on every submit)', async () => {
    await updateSetting(db, md.actor, 'customers.flaggedLoanPolicy', 'WARN');
    const c = await flagged('Flag Resubmit', ['IMPORTED_UNCHECKED']);
    const r = await submitGoldLoanRequest(db, ops.actor, { appraisalId: await appraised(c.id), ...choice() });
    await sendBack(r.requestId);
    await updateSetting(db, md.actor, 'customers.flaggedLoanPolicy', 'BLOCK');
    const e = await resubmitGoldLoanRequest(db, ops.actor, { requestId: r.requestId, expectedVersion: await versionOf(r.requestId), ...choice() }).catch((x: unknown) => x);
    expect((e as Error).message).toMatch(/blocks loans/);
  });
});
