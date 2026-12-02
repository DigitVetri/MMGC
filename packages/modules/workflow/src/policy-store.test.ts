// Track F: the policy store against a real database (PDF §12.2 safeguards) — only the MDs create or change a policy
// (service + DB), every change is an append-only version with a reason and an audit row (who / when), any MD pauses any
// policy at once, the daily report reaches the OH and every MD once per date, and the editor's preview is read-only.
// Thresholds are TEST values, not MMGC rules.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { actionItems, and, auditLog, count, eq, isRaisedException, ilike, policies, policyVersions, requests } from '@mmgc/db';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { addDays, todayIST, type PolicyConditions } from '@mmgc/domain';
import { ConflictError, ForbiddenError, StaleEditError, ValidationError } from '@mmgc/platform';
import { makeStaff, seedBranch, type TestStaff } from '@mmgc/platform/testing';
import {
  REPEAT_TEST, TOP_UP_TEST, makeGoldLoan, makePolicyCustomer, makePolicyScheme, topUpInput, type PolicyWorld,
} from './policy-test-fixtures';
import {
  UPI_POLICY_WAITS_MESSAGE, dailyReportKey, listAutoApprovals, listPolicies, listPolicyVersions, pausePolicy, policyDecisionsForRequest,
  previewPolicy, resumePolicy, runPoliciesDailyReport, savePolicyVersion,
} from './policy-store';
import { raiseRequest } from './requests';
import { setApprovalLimit } from './test-helpers';

let t: TestDb;
let w: PolicyWorld;
let ops: TestStaff;
let oh: TestStaff;
let md: TestStaff;
let md2: TestStaff;
let branchId: string;

beforeAll(async () => {
  t = await createTestDb();
  branchId = (await seedBranch(t.db)).id;
  ops = await makeStaff(t.db, { roles: ['OPERATIONS'] });
  const valuer = await makeStaff(t.db, { roles: ['APPRAISER'] });
  oh = await makeStaff(t.db, { roles: ['OH'] });
  md = await makeStaff(t.db, { roles: ['MD'] });
  md2 = await makeStaff(t.db, { roles: ['MD'] });
  await setApprovalLimit(t.db, md.id, '20000000');
  w = { db: t.db, ops, valuer, ...(await makePolicyScheme(t.db)) };
});
afterAll(async () => { await t.drop(); });

const save = (code: string, conditions: PolicyConditions = TOP_UP_TEST, expectedVersion = 0, actor = md.actor, reason = 'Small top-ups for clean loans') =>
  savePolicyVersion(t.db, actor, { code, type: conditions.type, conditions, reason, expectedVersion });

describe('create and change (MD only, versioned, audited)', () => {
  it('an MD creates a policy: version 1, ACTIVE, with the reason; the audit row records who and what', async () => {
    const { policyId, version } = await save('SMALL_TOPUP');
    expect(version).toBe(1);
    const [v] = await t.db.select().from(policyVersions).where(eq(policyVersions.policyId, policyId));
    expect(v).toMatchObject({ version: 1, status: 'ACTIVE', conditions: TOP_UP_TEST, reason: 'Small top-ups for clean loans', createdBy: md.id });
    const [a] = await t.db.select().from(auditLog).where(and(eq(auditLog.entityType, 'policy'), eq(auditLog.entityId, policyId)));
    expect(a).toMatchObject({ actorStaffId: md.id, action: 'policies.created', reason: 'Small top-ups for clean loans' });
    expect(a!.after).toMatchObject({ code: 'SMALL_TOPUP', version: 1, status: 'ACTIVE' });
  });

  it('a change is a new version (the old one kept); a stale editor, an unchanged save and a reused code are refused', async () => {
    const { policyId } = await save('CHANGE_ME');
    const changed = { ...TOP_UP_TEST, maxLtvAfterBps: 6500 };
    expect(await save('CHANGE_ME', changed, 1, md2.actor, 'Lower LTV')).toEqual({ policyId, version: 2 });
    await expect(save('CHANGE_ME', { ...changed, noOverdueMonths: 3 }, 1)).rejects.toThrow(StaleEditError);
    await expect(save('CHANGE_ME', changed, 2)).rejects.toThrow('Nothing changed');
    await expect(save('CHANGE_ME', changed, 0)).rejects.toThrow(ConflictError);
    await expect(save('CHANGE_ME', REPEAT_TEST, 2)).rejects.toThrow('already used by another kind of policy');
    const versions = await listPolicyVersions(t.db, md.actor, policyId);
    expect(versions.map((v) => [v.version, v.status, v.reason])).toEqual([[2, 'ACTIVE', 'Lower LTV'], [1, 'ACTIVE', 'Small top-ups for clean loans']]);
    const audit = await t.db.select().from(auditLog).where(and(eq(auditLog.entityType, 'policy'), eq(auditLog.entityId, policyId)));
    expect(audit.map((a) => [a.action, a.actorStaffId])).toEqual([['policies.created', md.id], ['policies.version_saved', md2.id]]);
  });

  it('every number is required (no defaults); INTEREST_UPI_POSTING waits for the payment gateway; a bad code is refused', async () => {
    const { maxAmountPaise: _m, ...noAmount } = TOP_UP_TEST as Extract<typeof TOP_UP_TEST, { type: 'TOP_UP' }>;
    await expect(save('NO_AMOUNT', noAmount as never)).rejects.toThrow(ValidationError);
    await expect(save('NO_LTV', { ...TOP_UP_TEST, maxLtvAfterBps: 0 } as never)).rejects.toThrow(ValidationError);
    await expect(savePolicyVersion(t.db, md.actor, { code: 'UPI', type: 'INTEREST_UPI_POSTING', conditions: {}, reason: 'Try it', expectedVersion: 0 }))
      .rejects.toThrow(UPI_POLICY_WAITS_MESSAGE);
    await expect(save('bad code!')).rejects.toThrow(ValidationError);
    await expect(save('NO_REASON', TOP_UP_TEST, 0, md.actor, ' ')).rejects.toThrow(ValidationError);
    expect((await t.db.select({ n: count() }).from(policies).where(ilike(policies.code, 'NO_%')))[0]!.n).toBe(0);
  });

  it('the OH (or anyone but an MD) may not create, change, pause or resume a policy — the service and the DB refuse', async () => {
    await expect(save('OH_TRY', TOP_UP_TEST, 0, oh.actor)).rejects.toThrow(ForbiddenError);
    const { policyId } = await save('OH_TARGET');
    await expect(pausePolicy(t.db, oh.actor, { policyId, reason: 'OH tries' })).rejects.toThrow(ForbiddenError);
    await expect(resumePolicy(t.db, oh.actor, { policyId, reason: 'OH tries', expectedVersion: 1 })).rejects.toThrow(ForbiddenError);
    // An OH holding the MD's permission by mistake would still be refused by the DB (the writer must hold the MD role).
    await expect(t.db.insert(policyVersions).values({ policyId, version: 2, status: 'PAUSED', conditions: TOP_UP_TEST, reason: 'Bypass', createdBy: oh.id }))
      .rejects.toSatisfy(isRaisedException);
    await expect(t.db.insert(policies).values({ code: 'OH_DIRECT', type: 'TOP_UP', createdBy: oh.id })).rejects.toSatisfy(isRaisedException);
    // Append-only: a version is never edited or deleted.
    await expect(t.db.update(policyVersions).set({ reason: 'Rewritten' }).where(eq(policyVersions.policyId, policyId))).rejects.toThrow();
    await expect(t.db.delete(policyVersions).where(eq(policyVersions.policyId, policyId))).rejects.toThrow();
  });
});

describe('pause and resume', () => {
  it('any MD pauses any policy at once (a new PAUSED version, audited); a second pause is refused; a change keeps it paused', async () => {
    const { policyId } = await save('PAUSE_ME');
    expect(await pausePolicy(t.db, md2.actor, { policyId, reason: 'Too many top-ups this week' })).toEqual({ version: 2 });
    await expect(pausePolicy(t.db, md.actor, { policyId, reason: 'Again' })).rejects.toThrow('already paused');
    expect(await save('PAUSE_ME', { ...TOP_UP_TEST, maxAmountPaise: '1000000' }, 2)).toMatchObject({ version: 3 });
    const [cur] = (await listPolicies(t.db, md.actor)).filter((p) => p.code === 'PAUSE_ME');
    expect(cur).toMatchObject({ version: 3, status: 'PAUSED' });
    await expect(resumePolicy(t.db, md.actor, { policyId, reason: 'Resume', expectedVersion: 2 })).rejects.toThrow(StaleEditError);
    expect(await resumePolicy(t.db, md.actor, { policyId, reason: 'Numbers checked', expectedVersion: 3 })).toEqual({ version: 4 });
    await expect(resumePolicy(t.db, md.actor, { policyId, reason: 'Again', expectedVersion: 4 })).rejects.toThrow('already active');
    const audit = await t.db.select({ action: auditLog.action, actor: auditLog.actorStaffId, reason: auditLog.reason }).from(auditLog)
      .where(and(eq(auditLog.entityType, 'policy'), eq(auditLog.entityId, policyId)));
    expect(audit).toContainEqual({ action: 'policies.paused', actor: md2.id, reason: 'Too many top-ups this week' });
    expect(audit).toContainEqual({ action: 'policies.resumed', actor: md.id, reason: 'Numbers checked' });
    await pausePolicy(t.db, md.actor, { policyId, reason: 'Test over' });
  });
});

describe('lists, report and preview', () => {
  it('lists every policy at its current version for MDs and the OH; Operations may not see them', async () => {
    const rows = await listPolicies(t.db, oh.actor);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.changedByName !== null)).toBe(true);
    await expect(listPolicies(t.db, ops.actor)).rejects.toThrow(ForbiddenError);
    await expect(listAutoApprovals(t.db, ops.actor, todayIST())).rejects.toThrow(ForbiddenError);
  });

  it('a day\'s auto-approvals, the evidence on the request, the daily report once per date to the OH and every MD', async () => {
    // Only this policy is active now (every other test policy is paused or changed out of the way).
    for (const p of await listPolicies(t.db, md.actor)) if (p.status === 'ACTIVE') await pausePolicy(t.db, md.actor, { policyId: p.id, reason: 'Clear the field' });
    const { policyId } = await save('REPORTED');
    const c = await makePolicyCustomer(t.db, branchId);
    const { loanId } = await makeGoldLoan(w, c, 33);
    const r = await raiseRequest(t.db, ops.actor, topUpInput(c.id, loanId, '100000', 5000));
    expect(r.currentStep).toBe('PAYOUT_PREPARE');

    const today = todayIST();
    const rows = await listAutoApprovals(t.db, oh.actor, today);
    expect(rows).toEqual([expect.objectContaining({
      requestId: r.requestId, type: 'LOAN_TOPUP', stepCode: 'OH_APPROVAL', policyCode: 'REPORTED', policyVersion: 1, action: 'APPROVE', amountPaise: 100000n,
    })]);
    expect(await listAutoApprovals(t.db, oh.actor, addDays(today, -1))).toEqual([]);
    await expect(listAutoApprovals(t.db, oh.actor, 'yesterday')).rejects.toThrow(ValidationError);

    const decisions = await policyDecisionsForRequest(t.db, ops.actor, r.requestId);
    expect(decisions).toEqual([expect.objectContaining({ action: 'APPROVE', stepCode: 'OH_APPROVAL', policyCode: 'REPORTED', policyVersion: 1 })]);
    expect(decisions[0]!.evidence?.checks.length).toBe(6);

    // The report sent tomorrow covers today. Before policies.dailyReportTime (placeholder 08:00 IST) nothing is sent.
    const tomorrow = addDays(today, 1);
    expect(await runPoliciesDailyReport(t.db, new Date(`${tomorrow}T07:59:00+05:30`))).toEqual({ sent: false });
    expect(await runPoliciesDailyReport(t.db, new Date(`${tomorrow}T08:00:00+05:30`))).toEqual({ sent: true });
    const items = await t.db.select().from(actionItems).where(eq(actionItems.kind, 'policies.dailyReport'));
    expect(items.map((i) => i.assigneeStaffId).sort()).toEqual([oh.id, md.id, md2.id].sort());
    expect(items[0]).toMatchObject({ href: `/policies/report?date=${today}`, params: { count: 1 } });
    expect(items.map((i) => i.dedupeKey)).toContain(dailyReportKey(today, oh.id));
    // Idempotent per date: again later that day, or after someone marked theirs done — nothing new.
    expect(await runPoliciesDailyReport(t.db, new Date(`${tomorrow}T09:15:00+05:30`))).toEqual({ sent: false });
    await t.db.update(actionItems).set({ doneAt: new Date(), doneBy: oh.id }).where(eq(actionItems.dedupeKey, dailyReportKey(today, oh.id)));
    expect(await runPoliciesDailyReport(t.db, new Date(`${tomorrow}T10:00:00+05:30`))).toEqual({ sent: false });
    expect((await t.db.select({ n: count() }).from(actionItems).where(eq(actionItems.kind, 'policies.dailyReport')))[0]!.n).toBe(3);
    await pausePolicy(t.db, md.actor, { policyId, reason: 'Test over' });
  });

  it('two report runs at once send one report each person', async () => {
    const day = addDays(todayIST(), 5);
    const now = new Date(`${day}T08:30:00+05:30`);
    const results = await Promise.all([runPoliciesDailyReport(t.db, now), runPoliciesDailyReport(t.db, now)]);
    expect(results.filter((r) => r.sent)).toHaveLength(1);
    const key = `policies.dailyReport:${addDays(day, -1)}:%`;
    expect((await t.db.select({ n: count() }).from(actionItems).where(ilike(actionItems.dedupeKey, key)))[0]!.n).toBe(3);
  });

  it('the preview shows what a draft would have approved in the last 30 days — read-only, MD only', async () => {
    const before = (await t.db.select({ n: count() }).from(requests))[0]!.n;
    const c = await makePolicyCustomer(t.db, branchId);
    const small = (await raiseRequest(t.db, ops.actor, topUpInput(c.id, (await makeGoldLoan(w, c, 33)).loanId, '100000', 5000))).requestId;
    const big = (await raiseRequest(t.db, ops.actor, topUpInput(c.id, (await makeGoldLoan(w, c, 33)).loanId, '9000000', 5000))).requestId;
    const p = await previewPolicy(t.db, md.actor, { type: 'TOP_UP', conditions: TOP_UP_TEST });
    expect(p).toMatchObject({ type: 'TOP_UP', toDate: todayIST(), fromDate: addDays(todayIST(), -29), truncated: false });
    expect(p.rows.find((r) => r.requestId === small)).toMatchObject({ matches: true, failed: [] });
    expect(p.rows.find((r) => r.requestId === big)).toMatchObject({ matches: false, failed: ['AMOUNT_BELOW_PAISE'] });
    expect(p.matched).toBe(p.rows.filter((r) => r.matches).length);
    expect((await t.db.select({ n: count() }).from(requests))[0]!.n).toBe(before + 2); // nothing written by the preview
    await expect(previewPolicy(t.db, oh.actor, { type: 'TOP_UP', conditions: TOP_UP_TEST })).rejects.toThrow(ForbiddenError);
    await expect(previewPolicy(t.db, md.actor, { type: 'TOP_UP', conditions: { ...TOP_UP_TEST, noOverdueMonths: undefined } })).rejects.toThrow(ValidationError);
  });
});
