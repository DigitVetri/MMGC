// Stage 10 · C — case copilot: each built-in rule as a worked example; at submit a STOP is refused, WARNs go ahead only
// with a reason, and the request keeps the findings and the reason for the approver.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { publishFinalAgreementForTests } from './test-support/final-agreement';
import { createTestDb, insertTestScheme, type TestDb } from '@mmgc/db/testing';
import { documents, eq, requests } from '@mmgc/db';
import { ValidationError, updateSetting } from '@mmgc/platform';
import { makeStaff, seedBranch, seedConcern } from '@mmgc/platform/testing';
import { copilotFindings, goldLoanRequestDataSchema, type AiCopilot, type CopilotFacts } from '@mmgc/domain';
import { submitGoldLoanRequest } from './index';
import { offer, seedCompletedAppraisal, seedCustomer } from './journey-test-seed';

const cfg: AiCopilot = { ltvNearMaxBps: 500, unusualMultiple: 3, firstLoanAbovePaise: '50000000', recentCount: 3, recentDays: 30, otherOverdueDays: 30 };
const base: CopilotFacts = { amountPaise: 1_000_000n, loanLtvBps: 6000, maxLtvBps: 7500, pastCount: 1, pastAvgPaise: 1_000_000n, everLoans: 1, recentRequests: 0, otherOverdueDays: 0, expiredIds: [], mismatches: null };
const codes = (over: Partial<CopilotFacts>) => copilotFindings({ ...base, ...over }, cfg).map((f) => `${f.level}:${f.code}`);

describe('Stage 10 · C — rules', () => {
  it('worked examples and boundaries', () => {
    expect(codes({})).toEqual([]);
    expect(codes({ loanLtvBps: 6999 })).toEqual([]);
    expect(codes({ loanLtvBps: 7000 })).toEqual(['WARN:LTV_NEAR_MAX']); // exactly 5 points under
    expect(codes({ amountPaise: 3_000_000n })).toEqual([]); // exactly 3 ×
    expect(codes({ amountPaise: 3_000_001n })).toEqual(['WARN:UNUSUAL_AMOUNT']);
    expect(codes({ everLoans: 0, pastCount: 0, pastAvgPaise: null, amountPaise: 50_000_000n })).toEqual([]);
    expect(codes({ everLoans: 0, pastCount: 0, pastAvgPaise: null, amountPaise: 50_000_100n })).toEqual(['WARN:FIRST_LOAN_LARGE']);
    expect(codes({ recentRequests: 2 })).toEqual([]);
    expect(codes({ recentRequests: 3 })).toEqual(['WARN:MANY_RECENT']);
    expect(codes({ otherOverdueDays: 30 })).toEqual([]);
    expect(codes({ otherOverdueDays: 31 })).toEqual(['WARN:OTHER_LOAN_OVERDUE']);
    expect(codes({ expiredIds: ['PAN'], mismatches: ['NAME:PAN'] })).toEqual(['STOP:ID_EXPIRED', 'WARN:DOCUMENT_MISMATCH']);
  });
});

let t: TestDb;
beforeAll(async () => { t = await createTestDb(); });
afterAll(async () => { await t.drop(); });

describe('Stage 10 · C — at submit', () => {
  it('WARN needs a reason (kept on the request); STOP is refused even with one', async () => {
    const db = t.db;
    const [md, ops, appraiser] = await Promise.all([makeStaff(db, { roles: ['MD'] }), makeStaff(db, { roles: ['OPERATIONS'] }), makeStaff(db, { roles: ['APPRAISER'] })]);
    const hoId = (await seedBranch(db, 'HO')).id;
    const scheme = await insertTestScheme(db, (await seedConcern(db, 'GRC')).id);
    await updateSetting(db, md.actor, 'appraisal.maxRateAgeDays', 1);
    await updateSetting(db, md.actor, 'approval.limits', { ohMaxPaise: '20000000' });
    await updateSetting(db, md.actor, 'loan.series', [{ concernCode: 'GRC', loanType: 'GOLD', prefix: 'GRC', nextNumber: 1, padding: 4 }]);
    await publishFinalAgreementForTests(db, md.actor);
    const c = await seedCustomer(db, hoId, 'Kumar Selvam');
    const appraise = async () => (await seedCompletedAppraisal(db, { customerId: c.id, branchId: hoId, appraiserId: appraiser.id, eligibility: { schemes: [offer(scheme.schemeId, { code: 'S' })], bestFitRule: null, bestFit: null } })).id;
    // The full eligible amount at 70 %: within 5 points of the 75 % maximum.
    const choice = { ...scheme, amountPaise: '10000000', checklist: [] };
    const a1 = await appraise();
    await expect(submitGoldLoanRequest(db, ops.actor, { appraisalId: a1, ...choice })).rejects.toThrow(/70.00 % is within 5.00 % of the scheme maximum 75.00 %.*Give a reason/);
    await expect(submitGoldLoanRequest(db, ops.actor, { appraisalId: a1, ...choice, copilotReason: 'ok' })).rejects.toBeInstanceOf(ValidationError);
    const r = await submitGoldLoanRequest(db, ops.actor, { appraisalId: a1, ...choice, copilotReason: 'Regular customer, good repayment' });
    const [row] = await db.select().from(requests).where(eq(requests.id, r.requestId));
    expect(goldLoanRequestDataSchema.parse(row!.data).copilot).toEqual({ findings: [expect.objectContaining({ code: 'LTV_NEAR_MAX' })], reason: 'Regular customer, good repayment' });
    // An expired PAN: refused even with a reason.
    await db.insert(documents).values({ customerId: c.id, type: 'PAN', category: 'IDENTITY', s3Key: `vault/customers/${c.id}/pan.jpg`, sha256: 'b'.repeat(64), mime: 'image/jpeg', sizeBytes: 10, uploadedBy: ops.id, expiryDate: '2020-01-01' });
    await expect(submitGoldLoanRequest(db, ops.actor, { appraisalId: await appraise(), ...choice, copilotReason: 'Regular customer, good repayment' })).rejects.toThrow(/Identity document expired: PAN/);
  });
});
