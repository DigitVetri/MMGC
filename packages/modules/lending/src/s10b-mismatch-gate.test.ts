// Stage 10 · B — a gold-loan request and an uncleared document mismatch: BLOCK refuses; WARN_ONLY keeps the codes on the request.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { publishFinalAgreementForTests } from './test-support/final-agreement';
import { createTestDb, insertTestScheme, type TestDb } from '@mmgc/db/testing';
import { documents, eq, requests } from '@mmgc/db';
import { ConflictError, updateSetting } from '@mmgc/platform';
import { makeStaff, seedBranch, seedConcern } from '@mmgc/platform/testing';
import { goldLoanRequestDataSchema } from '@mmgc/domain';
import { submitGoldLoanRequest } from './index';
import { offer, seedCompletedAppraisal, seedCustomer } from './journey-test-seed';

let t: TestDb;
beforeAll(async () => { t = await createTestDb(); });
afterAll(async () => { await t.drop(); });

describe('Stage 10 · B — mismatch gate at submit', () => {
  it('BLOCK refuses; WARN_ONLY stores the codes', async () => {
    const db = t.db;
    const [md, ops, appraiser] = await Promise.all([makeStaff(db, { roles: ['MD'] }), makeStaff(db, { roles: ['OPERATIONS'] }), makeStaff(db, { roles: ['APPRAISER'] })]);
    const hoId = (await seedBranch(db, 'HO')).id;
    const scheme = await insertTestScheme(db, (await seedConcern(db, 'GRC')).id);
    await updateSetting(db, md.actor, 'appraisal.maxRateAgeDays', 1);
    await updateSetting(db, md.actor, 'approval.limits', { ohMaxPaise: '20000000' });
    await updateSetting(db, md.actor, 'loan.series', [{ concernCode: 'GRC', loanType: 'GOLD', prefix: 'GRC', nextNumber: 1, padding: 4 }]);
    await publishFinalAgreementForTests(db, md.actor);
    const c = await seedCustomer(db, hoId, 'Kumar Selvam');
    await db.insert(documents).values({
      customerId: c.id, type: 'PAN', category: 'IDENTITY', s3Key: `vault/customers/${c.id}/pan.jpg`, sha256: 'a'.repeat(64), mime: 'image/jpeg', sizeBytes: 10, uploadedBy: ops.id,
      extracted: { name: 'RAJA MANI' },
    });
    const appraise = async () => (await seedCompletedAppraisal(db, { customerId: c.id, branchId: hoId, appraiserId: appraiser.id, eligibility: { schemes: [offer(scheme.schemeId, { code: 'S' })], bestFitRule: null, bestFit: null } })).id;
    const choice = { ...scheme, amountPaise: '9000000', checklist: [] };
    await updateSetting(db, md.actor, 'kyc.mismatchAction', { mode: 'BLOCK_UNTIL_CLEARED' });
    await expect(submitGoldLoanRequest(db, ops.actor, { appraisalId: await appraise(), ...choice })).rejects.toBeInstanceOf(ConflictError);
    await updateSetting(db, md.actor, 'kyc.mismatchAction', { mode: 'WARN_ONLY' });
    const id = await appraise();
    await expect(submitGoldLoanRequest(db, ops.actor, { appraisalId: id, ...choice })).rejects.toThrow(/Documents do not match: NAME:PAN/); // Stage 10 · C
    const r = await submitGoldLoanRequest(db, ops.actor, { appraisalId: id, ...choice, copilotReason: 'Nickname on PAN, checked' });
    const [row] = await db.select().from(requests).where(eq(requests.id, r.requestId));
    expect(goldLoanRequestDataSchema.parse(row!.data).documentMismatches).toEqual(['NAME:PAN']);
    expect(goldLoanRequestDataSchema.parse(row!.data).copilot).toEqual({ findings: [expect.objectContaining({ code: 'DOCUMENT_MISMATCH', level: 'WARN' })], reason: 'Nickname on PAN, checked' });
  });
});
