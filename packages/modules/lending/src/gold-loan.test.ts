import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDb, insertTestScheme, TEST_SCHEME_CONFIG_V2, type TestDb } from '@mmgc/db/testing';
import { appraisals, documents, eq, requests, schemes, staff, type Db } from '@mmgc/db';
import type { AppraisalEligibilitySnapshot } from '@mmgc/domain';
import { ForbiddenError, NotFoundError, ValidationError, getSetting, updateSetting } from '@mmgc/platform';
import { makeStaff, seedBranch, seedConcern } from '@mmgc/platform/testing';
import {
  cancelGoldLoanRequest, findJourneyCustomer, getJourneyAppraisal, goldLoanChecklist, journeyDocumentsOnFile, journeySchemeTerms, listJourneyAppraisals, normaliseCidInput,
  resubmitGoldLoanRequest, submitGoldLoanRequest,
} from './index';
import { offer, seedCompletedAppraisal, seedCustomer } from './journey-test-seed';

// Workflow (track C) and freeAppraisal (track B) are stubs on this branch: the journey is tested against their
// contract signatures with controlled fakes.
const wf = vi.hoisted(() => ({ raiseRequest: vi.fn(), resubmitRequest: vi.fn(), cancelRequest: vi.fn() }));
vi.mock('@mmgc/workflow', async (orig) => ({ ...(await orig<typeof import('@mmgc/workflow')>()), ...wf }));
const freeAppraisalMock = vi.hoisted(() => vi.fn());
vi.mock('./appraisal', async (orig) => ({ ...(await orig<typeof import('./appraisal')>()), freeAppraisal: freeAppraisalMock }));

let t: TestDb;
let db: Db;
let md: Awaited<ReturnType<typeof makeStaff>>;
let ops: Awaited<ReturnType<typeof makeStaff>>;
let opsB2: Awaited<ReturnType<typeof makeStaff>>;
let appraiser: Awaited<ReturnType<typeof makeStaff>>;
let hoId: string;
let concernId: string;
let schemeA: { schemeId: string; schemeVersion: number };
let schemeB: { schemeId: string; schemeVersion: number };
let customer: { id: string; cid: string };

beforeAll(async () => {
  t = await createTestDb();
  db = t.db;
  md = await makeStaff(db, { roles: ['MD'] });
  ops = await makeStaff(db, { roles: ['OPERATIONS'] });
  appraiser = await makeStaff(db, { roles: ['APPRAISER'] });
  opsB2 = await makeStaff(db, { roles: ['OPERATIONS'] });
  const b2 = await seedBranch(db, 'B2');
  await db.update(staff).set({ branchId: b2.id }).where(eq(staff.id, opsB2.id));
  opsB2.actor = { ...opsB2.actor, branchId: b2.id };
  hoId = (await seedBranch(db, 'HO')).id;
  concernId = (await seedConcern(db, 'GRC')).id;
  schemeA = await insertTestScheme(db, concernId);
  schemeB = await insertTestScheme(db, concernId, { ...TEST_SCHEME_CONFIG_V2, minAmountPaise: '2000000', maxAmountPaise: '8000000' });
  customer = await seedCustomer(db, hoId, 'Kumaravel Ramasamy');
});
afterAll(async () => { await t.drop(); });
beforeEach(() => {
  wf.raiseRequest.mockReset().mockResolvedValue({ requestId: '11111111-1111-4111-8111-111111111111', ref: 'REQ000001', status: 'PENDING', currentStep: 'APPRAISER_CHECK', round: 1, version: 1 });
  wf.resubmitRequest.mockReset().mockResolvedValue({});
  wf.cancelRequest.mockReset().mockResolvedValue({});
  freeAppraisalMock.mockReset().mockResolvedValue(undefined);
});

const eligibility = (over: Partial<AppraisalEligibilitySnapshot> = {}): AppraisalEligibilitySnapshot => ({
  schemes: [
    offer(schemeA.schemeId, { code: 'A', eligiblePaise: '10000000' }),
    offer(schemeB.schemeId, { code: 'B', eligiblePaise: '8000000' }),
  ],
  bestFitRule: 'HIGHEST_ELIGIBLE_AMOUNT',
  bestFit: { schemeId: schemeA.schemeId, schemeVersion: 1, reason: { code: 'HIGHEST_ELIGIBLE_AMOUNT', params: { amount: '₹1,00,000' } } },
  ...over,
});
const completed = (over: Partial<AppraisalEligibilitySnapshot> = {}, customerId = customer.id) =>
  seedCompletedAppraisal(db, { customerId, branchId: hoId, appraiserId: appraiser.id, eligibility: eligibility(over) });
const statusOf = async (id: string) => (await db.select({ s: appraisals.status }).from(appraisals).where(eq(appraisals.id, id)))[0]!.s;
const submit = (appraisalId: string, over: Record<string, unknown> = {}) => submitGoldLoanRequest(db, ops.actor, {
  appraisalId, ...schemeA, amountPaise: '9000000', checklist: [], ...over,
});
async function errorOf(p: Promise<unknown>): Promise<ValidationError> {
  const e = await p.then(() => null, (x: unknown) => x);
  expect(e).toBeInstanceOf(ValidationError);
  return e as ValidationError;
}

describe('submitGoldLoanRequest', () => {
  it('marks the appraisal USED and raises a GOLD_LOAN request with the checked data, in one transaction', async () => {
    const { id } = await completed();
    expect(await submit(id)).toEqual({ requestId: '11111111-1111-4111-8111-111111111111', ref: 'REQ000001' });
    expect(await statusOf(id)).toBe('USED');
    expect(wf.raiseRequest).toHaveBeenCalledTimes(1);
    const [, actor, input] = wf.raiseRequest.mock.calls[0]!;
    expect(actor).toBe(ops.actor);
    expect(input).toEqual({
      type: 'GOLD_LOAN', customerId: customer.id, amountPaise: '9000000', appraisalId: id, loanId: null,
      data: { appraisalId: id, concernId, ...schemeA, schemeChoiceReason: null, amountPaise: '9000000', eligiblePaise: '10000000', checklist: [] },
    });
  });
  it('rolls the appraisal back to COMPLETED when raising the request fails', async () => {
    const { id } = await completed();
    wf.raiseRequest.mockRejectedValueOnce(new ValidationError('No chain'));
    await expect(submit(id)).rejects.toThrow('No chain');
    expect(await statusOf(id)).toBe('COMPLETED');
  });
  it('a scheme other than the recommended one needs a reason', async () => {
    const { id } = await completed();
    const e = await errorOf(submit(id, { ...schemeB, amountPaise: '5000000' }));
    expect(e.fieldErrors).toHaveProperty('schemeChoiceReason');
    await submit(id, { ...schemeB, amountPaise: '5000000', schemeChoiceReason: '  Customer wants the lower limit  ' });
    expect(wf.raiseRequest.mock.calls[0]![2].data).toMatchObject({ schemeChoiceReason: 'Customer wants the lower limit', eligiblePaise: '8000000' });
  });
  it('without a best-fit rule (MD has not chosen one) any eligible scheme is taken without a reason', async () => {
    const { id } = await completed({ bestFitRule: null, bestFit: null });
    await submit(id, { ...schemeB, amountPaise: '5000000' });
    expect(wf.raiseRequest.mock.calls[0]![2].data.schemeChoiceReason).toBeNull();
  });
  it('the amount must be within the eligible amount and the scheme’s minimum and maximum', async () => {
    const { id } = await completed();
    expect((await errorOf(submit(id, { amountPaise: '10000001' }))).fieldErrors).toHaveProperty('amountPaise');
    const reason = { ...schemeB, schemeChoiceReason: 'Lower rate' };
    expect((await errorOf(submit(id, { ...reason, amountPaise: '1999999' }))).message).toMatch(/minimum/);
    await expect(submit(id, { amountPaise: '0' })).rejects.toThrow(ValidationError);
    await expect(submit(id, { amountPaise: '90,000' })).rejects.toThrow(ValidationError);
    expect(await statusOf(id)).toBe('COMPLETED');
  });
  it('refuses a scheme that was not offered, is not eligible, was switched off, or is not bookable', async () => {
    const other = await insertTestScheme(db, concernId);
    const { id } = await completed({
      schemes: [offer(schemeA.schemeId, { eligible: false, reasons: ['LTV_EXCEEDED'], eligiblePaise: '0' }), offer(schemeB.schemeId)],
      bestFitRule: null, bestFit: null,
    });
    expect((await errorOf(submit(id, other))).message).toMatch(/not offered/);
    expect((await errorOf(submit(id))).message).toMatch(/not eligible/);
    await db.update(schemes).set({ active: false }).where(eq(schemes.id, schemeB.schemeId));
    expect((await errorOf(submit(id, { ...schemeB, amountPaise: '5000000' }))).message).toMatch(/switched off/);
    await db.update(schemes).set({ active: true }).where(eq(schemes.id, schemeB.schemeId));
    const v1 = await insertTestScheme(db, concernId, {
      interestMethod: 'MONTHLY', rateBps: 300, monthCounting: 'DAYS_30', partMonth: 'PRO_RATA', minimumDays: 15, graceDays: 7, penalRateBps: 0,
      penalBasis: 'OVERDUE_INTEREST', rounding: 'PAISA', tenureMonths: 12, maxLtvBps: 7500, loanPerGramPaise: { '916': '500000' }, emiMethod: null,
    });
    const { id: id2 } = await completed({ schemes: [offer(v1.schemeId)], bestFitRule: null, bestFit: null });
    expect((await errorOf(submit(id2, v1))).message).toMatch(/needs an MD/);
  });
  it('the appraisal must be COMPLETED (not draft, used or cancelled) and in the actor’s branch', async () => {
    const { id } = await completed();
    await submit(id);
    expect((await errorOf(submit(id))).message).toMatch(/already used/);
    const [draft] = await db.insert(appraisals).values({ customerId: customer.id, branchId: hoId }).returning();
    expect((await errorOf(submit(draft!.id))).message).toMatch(/not finished/);
    const { id: id3 } = await completed();
    await expect(submitGoldLoanRequest(db, opsB2.actor, { appraisalId: id3, ...schemeA, amountPaise: '100', checklist: [] })).rejects.toThrow(NotFoundError);
    const collector = await makeStaff(db, { roles: ['COLLECTION'] });
    await expect(submitGoldLoanRequest(db, collector.actor, { appraisalId: id3, ...schemeA, amountPaise: '100', checklist: [] })).rejects.toThrow(ForbiddenError);
  });
  describe('documents checklist (settings documents.checklists → GOLD_LOAN)', () => {
    beforeAll(async () => {
      const current = await getSetting(db, 'documents.checklists');
      await updateSetting(db, md.actor, 'documents.checklists', [...current, {
        requestType: 'GOLD_LOAN', label: 'Gold loan',
        items: [
          { code: 'AADHAAR', label: 'Aadhaar', documentType: 'AADHAAR', required: true },
          { code: 'PHOTO', label: 'Photo', documentType: 'PHOTO', required: true },
          { code: 'BILL', label: 'Purchase bill', documentType: null, required: false },
        ],
      }]);
    });
    it('is read from settings', async () => {
      expect((await goldLoanChecklist(db))?.items.map((i) => i.code)).toEqual(['AADHAAR', 'PHOTO', 'BILL']);
    });
    it('every required item must be with us (or already on file); unsent items count as not marked', async () => {
      const { id } = await completed();
      const e = await errorOf(submit(id, { checklist: [{ itemCode: 'AADHAAR', status: 'WITH_CUSTOMER' }] }));
      expect(Object.keys(e.fieldErrors ?? {}).sort()).toEqual(['checklist.AADHAAR', 'checklist.PHOTO']);
      await db.insert(documents).values({
        customerId: customer.id, type: 'PHOTO', category: 'IDENTITY', s3Key: `vault/customers/${customer.id}/photo.jpg`, sha256: 'c'.repeat(64),
        mime: 'image/jpeg', sizeBytes: 10, uploadedBy: ops.id,
      });
      expect(await journeyDocumentsOnFile(db, ops.actor, customer.id)).toEqual(['PHOTO']);
      await submit(id, { checklist: [{ itemCode: 'AADHAAR', status: 'WITH_US', note: ' original seen ' }] });
      expect(wf.raiseRequest.mock.calls[0]![2].data.checklist).toEqual([
        { itemCode: 'AADHAAR', status: 'WITH_US', note: 'original seen' },
        { itemCode: 'PHOTO', status: 'NOT_MARKED', note: null },
        { itemCode: 'BILL', status: 'NOT_MARKED', note: null },
      ]);
    });
    it('refuses unknown or repeated items', async () => {
      const { id } = await completed();
      const base = [{ itemCode: 'AADHAAR', status: 'WITH_US' }, { itemCode: 'PHOTO', status: 'WITH_US' }];
      expect((await errorOf(submit(id, { checklist: [...base, { itemCode: 'PAN', status: 'WITH_US' }] }))).message).toMatch(/changed/);
      expect((await errorOf(submit(id, { checklist: [...base, base[0]] }))).message).toMatch(/twice/);
    });
  });
});

describe('resubmit and cancel', () => {
  async function returnedRequest(appraisalId: string, status: 'RETURNED' | 'PENDING' = 'RETURNED') {
    const [r] = await db.insert(requests).values({
      ref: `REQ${String(Math.floor(Math.random() * 900_000) + 100_000)}`, type: 'GOLD_LOAN', chainVersion: 2, customerId: customer.id, branchId: hoId,
      status, appraisalId, amountPaise: 9_000_000n, raisedBy: ops.id, data: {},
      ...(status === 'PENDING' ? { currentStep: 'APPRAISER_CHECK', assigneeRole: 'APPRAISER' as const, stepStartedAt: new Date() } : {}),
    }).returning();
    return r!;
  }
  it('resubmits a RETURNED request with a re-checked choice on the same appraisal', async () => {
    const { id } = await completed();
    await db.update(appraisals).set({ status: 'USED' }).where(eq(appraisals.id, id));
    const r = await returnedRequest(id);
    const checklist = [{ itemCode: 'AADHAAR', status: 'WITH_US' }, { itemCode: 'PHOTO', status: 'WITH_US' }];
    await expect(resubmitGoldLoanRequest(db, ops.actor, { requestId: r.id, expectedVersion: 1, ...schemeA, amountPaise: '10000001', checklist })).rejects.toThrow(ValidationError);
    expect(await resubmitGoldLoanRequest(db, ops.actor, { requestId: r.id, expectedVersion: 1, ...schemeA, amountPaise: '7000000', checklist })).toEqual({ requestId: r.id });
    expect(wf.resubmitRequest).toHaveBeenCalledWith(db, ops.actor, expect.objectContaining({
      requestId: r.id, expectedVersion: 1, amountPaise: '7000000', data: expect.objectContaining({ appraisalId: id, amountPaise: '7000000' }),
    }));
  });
  it('only a RETURNED request can be resubmitted, in the actor’s branch', async () => {
    const { id } = await completed();
    await db.update(appraisals).set({ status: 'USED' }).where(eq(appraisals.id, id));
    const r = await returnedRequest(id, 'PENDING');
    const input = { requestId: r.id, expectedVersion: 1, ...schemeA, amountPaise: '100', checklist: [] };
    expect((await errorOf(resubmitGoldLoanRequest(db, ops.actor, input))).message).toMatch(/sent back/);
    await expect(resubmitGoldLoanRequest(db, opsB2.actor, input)).rejects.toThrow(NotFoundError);
  });
  it('cancelling frees the appraisal for reuse', async () => {
    const { id } = await completed();
    await db.update(appraisals).set({ status: 'USED' }).where(eq(appraisals.id, id));
    const r = await returnedRequest(id);
    await expect(cancelGoldLoanRequest(db, ops.actor, { requestId: r.id, expectedVersion: 1, reason: 'x' })).rejects.toThrow(ValidationError);
    await cancelGoldLoanRequest(db, ops.actor, { requestId: r.id, expectedVersion: 1, reason: 'Customer changed mind' });
    expect(wf.cancelRequest).toHaveBeenCalledWith(db, ops.actor, { requestId: r.id, expectedVersion: 1, reason: 'Customer changed mind' });
    const [{ version }] = await db.select({ version: appraisals.version }).from(appraisals).where(eq(appraisals.id, id)) as [{ version: number }];
    expect(freeAppraisalMock).toHaveBeenCalledWith(db, ops.actor, { appraisalId: id, expectedVersion: version, to: 'COMPLETED' });
  });
});

describe('journey reads', () => {
  it('finds the customer by CID in the actor’s branch', async () => {
    expect(normaliseCidInput('cid 101')).toBe('CID0101');
    expect(normaliseCidInput('187')).toBe('CID0187');
    expect(normaliseCidInput('Kumar')).toBeNull();
    expect(await findJourneyCustomer(db, ops.actor, customer.cid.toLowerCase())).toMatchObject({ id: customer.id, fullName: 'Kumaravel Ramasamy', branchName: 'HO branch' });
    expect(await findJourneyCustomer(db, ops.actor, customer.id)).toMatchObject({ cid: customer.cid });
    await expect(findJourneyCustomer(db, opsB2.actor, customer.cid)).rejects.toThrow(NotFoundError);
    await expect(findJourneyCustomer(db, ops.actor, 'Kumar')).rejects.toThrow(ValidationError);
    await expect(findJourneyCustomer(db, ops.actor, 'CID9999')).rejects.toThrow(NotFoundError);
  });
  it('lists the customer’s waiting, in-progress and completed appraisals', async () => {
    const c = await seedCustomer(db, hoId, 'Appraisal Lister');
    const [waiting] = await db.insert(appraisals).values({ customerId: c.id, branchId: hoId, requestedBy: ops.id }).returning();
    const [taken] = await db.insert(appraisals).values({ customerId: c.id, branchId: hoId, requestedBy: ops.id, appraiserStaffId: appraiser.id }).returning();
    const done = await completed({}, c.id);
    const rows = await listJourneyAppraisals(db, ops.actor, c.id);
    expect(rows.map((r) => [r.id, r.status, r.waiting, r.jewelCount])).toEqual([
      [done.id, 'COMPLETED', false, 2], [taken!.id, 'DRAFT', false, 0], [waiting!.id, 'DRAFT', true, 0],
    ]);
    expect(rows[2]).toMatchObject({ requestedByName: expect.any(String), appraiserName: null });
    expect(rows[0]).toMatchObject({ totalNetMg: 20_000, metalValuePaise: 14_400_000n });
  });
  it('reads one appraisal with its frozen snapshots', async () => {
    const { id } = await completed();
    const a = await getJourneyAppraisal(db, ops.actor, id);
    expect(a).toMatchObject({ status: 'COMPLETED', jewelCount: 2, valuation: { totalNetMg: 20_000, metalValuePaise: '14400000' } });
    expect(a.eligibility?.bestFit?.schemeId).toBe(schemeA.schemeId);
    await expect(getJourneyAppraisal(db, opsB2.actor, id)).rejects.toThrow(NotFoundError);
    await expect(getJourneyAppraisal(db, ops.actor, 'nope')).rejects.toThrow(NotFoundError);
  });
  it('gives the amount limits and tenure of the offered scheme versions', async () => {
    const terms = await journeySchemeTerms(db, [schemeA, schemeB, { schemeId: schemeA.schemeId, schemeVersion: 9 }]);
    expect(terms).toEqual([
      { ...schemeA, active: true, minAmountPaise: null, maxAmountPaise: null, tenure: { unit: 'MONTHS', count: 12 } },
      { ...schemeB, active: true, minAmountPaise: 2_000_000n, maxAmountPaise: 8_000_000n, tenure: { unit: 'MONTHS', count: 12 } },
    ]);
    expect(await journeySchemeTerms(db, [])).toEqual([]);
  });
});
