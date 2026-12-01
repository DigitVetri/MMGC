import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { publishFinalAgreementForTests } from './test-support/final-agreement';
import { createTestDb, insertTestScheme, TEST_SCHEME_CONFIG_V2, type TestDb } from '@mmgc/db/testing';
import { and, appraisals, auditLog, documents, eq, requests, schemeVersions, schemes, sql, staff, type Db } from '@mmgc/db';
import { addDays, todayIST, type AppraisalEligibilitySnapshot } from '@mmgc/domain';
import { ConflictError, ForbiddenError, NotFoundError, StaleEditError, ValidationError, getSetting, updateSetting } from '@mmgc/platform';
import { makeStaff, seedBranch, seedConcern } from '@mmgc/platform/testing';
import {
  cancelGoldLoanRequest, findJourneyCustomer, journeyRateCheck, getJourneyAppraisal, goldLoanChecklist, journeyDocumentsOnFile, journeySchemeTerms, listJourneyAppraisals, normaliseCidInput,
  resubmitGoldLoanRequest, submitGoldLoanRequest,
} from './index';
import { dayLabel } from './appraisal';
import { offer, seedApprovedRate, seedCompletedAppraisal, seedCustomer } from './journey-test-seed';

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
  // Required, no default: an MD sets it (1 day here). The NOT_SET case has a database of its own.
  await updateSetting(db, md.actor, 'appraisal.maxRateAgeDays', 1);
  // I2: booking needs a loan number series for the concern (checked at submit); test value.
  await updateSetting(db, md.actor, 'loan.series', [{ concernCode: 'GRC', loanType: 'GOLD', prefix: 'GRC', nextNumber: 1, padding: 4 }]);
  await publishFinalAgreementForTests(db, md.actor); // decision Q4: submit and booking need a FINAL agreement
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
const completed = (over: Partial<AppraisalEligibilitySnapshot> = {}, customerId = customer.id, rateDate?: string) =>
  seedCompletedAppraisal(db, { customerId, branchId: hoId, appraiserId: appraiser.id, eligibility: eligibility(over), rateDate });
const statusOf = async (id: string) => (await db.select({ s: appraisals.status }).from(appraisals).where(eq(appraisals.id, id)))[0]!.s;
const submit = (appraisalId: string, over: Record<string, unknown> = {}) => submitGoldLoanRequest(db, ops.actor, {
  appraisalId, ...schemeA, amountPaise: '9000000', checklist: [], ...over,
});
async function errorOf(p: Promise<unknown>): Promise<ValidationError> {
  const e = await p.then(() => null, (x: unknown) => x);
  expect(e).toBeInstanceOf(ValidationError);
  return e as ValidationError;
}

describe('booking set-up checked at submit (final review I2)', () => {
  it('a concern with no loan number series is refused before the request goes for approval; nothing is used', async () => {
    const other = await seedConcern(db, 'NOSR');
    const s = await insertTestScheme(db, other.id);
    const { id } = await seedCompletedAppraisal(db, {
      customerId: customer.id, branchId: hoId, appraiserId: appraiser.id,
      eligibility: { schemes: [offer(s.schemeId, { code: 'N' })], bestFitRule: null, bestFit: null },
    });
    const e = await errorOf(submitGoldLoanRequest(db, ops.actor, { appraisalId: id, ...s, amountPaise: '9000000', checklist: [] }));
    expect(e.message).toMatch(/no loan number series for NOSR gold loans/);
    expect(await statusOf(id)).toBe('COMPLETED');
    expect(wf.raiseRequest).not.toHaveBeenCalled();
  });
  it('N2 / m4 (decision Q4): with DRAFT agreements only, submit is refused as booking would be; nothing is used, nothing raised', async () => {
    const s = await insertTestScheme(db, concernId);
    const { id } = await seedCompletedAppraisal(db, {
      customerId: customer.id, branchId: hoId, appraiserId: appraiser.id,
      eligibility: { schemes: [offer(s.schemeId, { code: 'D' })], bestFitRule: null, bestFit: null },
    });
    // Take the FINAL versions away (test only, past the append-only guard); the seeded DRAFTs stay.
    await db.execute(sql`ALTER TABLE document_template_versions DISABLE TRIGGER USER`);
    await db.execute(sql`DELETE FROM document_template_versions WHERE is_draft = false AND id NOT IN (SELECT agreement_template_id FROM loans WHERE agreement_template_id IS NOT NULL)`);
    await db.execute(sql`ALTER TABLE document_template_versions ENABLE TRIGGER USER`);
    try {
      wf.raiseRequest.mockClear();
      const e = await errorOf(submitGoldLoanRequest(db, ops.actor, { appraisalId: id, ...s, amountPaise: '9000000', checklist: [] }));
      expect(e.message).toBe('The MD must publish a final loan agreement first, with the customer name, loan number, amount, jewel list and scheme terms.');
      expect(await statusOf(id)).toBe('COMPLETED');
      expect(wf.raiseRequest).not.toHaveBeenCalled();
    } finally {
      await publishFinalAgreementForTests(db, md.actor);
    }
  });
});

describe('gold rate checks at submit (same rules as booking)', () => {
  it('refuses while the MD has not set appraisal.maxRateAgeDays (required, no default)', async () => {
    // A database of its own: settings are append-only, and the rest of this file runs with the setting set.
    const t2 = await createTestDb();
    try {
      const d2 = t2.db;
      const ops2 = await makeStaff(d2, { roles: ['OPERATIONS'] });
      const appraiser2 = await makeStaff(d2, { roles: ['APPRAISER'] });
      const ho2 = (await seedBranch(d2, 'HO')).id;
      const s = await insertTestScheme(d2, (await seedConcern(d2, 'GRC')).id);
      const c = await seedCustomer(d2, ho2, 'Selvi Arumugam');
      const { id } = await seedCompletedAppraisal(d2, {
        customerId: c.id, branchId: ho2, appraiserId: appraiser2.id,
        eligibility: { schemes: [offer(s.schemeId, { code: 'S' })], bestFitRule: null, bestFit: null },
      });
      const e = await submitGoldLoanRequest(d2, ops2.actor, { appraisalId: id, ...s, amountPaise: '9000000', checklist: [] }).then(() => null, (x: unknown) => x);
      expect(e).toBeInstanceOf(ValidationError);
      expect((e as Error).message).toMatch(/oldest gold rate/);
      expect((await d2.select({ s: appraisals.status }).from(appraisals).where(eq(appraisals.id, id)))[0]!.s).toBe('COMPLETED');
      expect(await journeyRateCheck(d2, todayIST(), todayIST())).toEqual({ state: 'NOT_SET', maxRateAgeDays: null, lastDay: null, revisedPurities: [] });
      expect(wf.raiseRequest).not.toHaveBeenCalled();
    } finally {
      await t2.drop();
    }
  }, 60_000); // clones a database of its own
  it('refuses an appraisal valued at a rate older than appraisal.maxRateAgeDays', async () => {
    const today = todayIST();
    const { id: old } = await completed({}, customer.id, addDays(today, -2));
    const tooOld = (await errorOf(submit(old))).message;
    expect(tooOld).toMatch(/Appraise the gold again/);
    // M8: the day in words, as everywhere else ("27 Nov 2026"), never an ISO date.
    expect(tooOld).toContain(`the gold rate of ${dayLabel(addDays(today, -2))}`);
    const { id: ok } = await completed({}, customer.id, addDays(today, -1));
    await submit(ok);
    expect(await journeyRateCheck(db, addDays(today, -1), today)).toEqual({ state: 'LAST_DAY', maxRateAgeDays: 1, lastDay: today, revisedPurities: [] });
    expect(await journeyRateCheck(db, today, today)).toMatchObject({ state: 'OK', lastDay: addDays(today, 1) });
    expect(await journeyRateCheck(db, addDays(today, -2), today)).toMatchObject({ state: 'TOO_OLD' });
  });
  it('refuses when the pinned rate is no longer the approved rate of its date (a later approval revised it)', async () => {
    const day = addDays(todayIST(), -1);
    const { id } = await completed({}, customer.id, day);
    expect(await journeyRateCheck(db, day, todayIST(), id)).toMatchObject({ state: 'LAST_DAY', revisedPurities: [] });
    await seedApprovedRate(db, day, md.id, { fresh: true, ratePaisePerGram: 730_000n });
    expect((await errorOf(submit(id))).message).toMatch(/no longer the approved rate/);
    expect(await statusOf(id)).toBe('COMPLETED');
    // The screen's note says so too (never "can be booked until …" on a revised rate).
    expect(await journeyRateCheck(db, day, todayIST(), id)).toMatchObject({ state: 'REVISED', revisedPurities: [916] });
    // Without the appraisal only the age is checked; too old is reported before a revision.
    expect(await journeyRateCheck(db, day, todayIST())).toMatchObject({ state: 'LAST_DAY', revisedPurities: [] });
    expect(await journeyRateCheck(db, day, addDays(todayIST(), 1), id)).toMatchObject({ state: 'TOO_OLD', revisedPurities: [] });
  });
  it('refuses a scheme version that is not the scheme’s latest (controller decision)', async () => {
    const s = await insertTestScheme(db, concernId);
    const { id } = await completed({ schemes: [offer(s.schemeId, { code: 'S1' })], bestFitRule: null, bestFit: null });
    await db.insert(schemeVersions).values({ schemeId: s.schemeId, version: 2, config: TEST_SCHEME_CONFIG_V2 });
    expect((await errorOf(submit(id, s))).message).toBe('This scheme changed after the appraisal; check eligibility again.');
  });
});

describe('submitGoldLoanRequest', () => {
  it('two submits on one appraisal at once: one request, the other is told it is already used', async () => {
    const { id } = await completed();
    const results = await Promise.allSettled([submit(id), submit(id)]);
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    const rejected = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect(String(rejected.reason)).toMatch(/already used/);
    expect(wf.raiseRequest).toHaveBeenCalledTimes(1);
  });
  it('refuses an appraisal still held by an open request (freed while its request was sent back), naming the request', async () => {
    const { id } = await completed();
    const [held] = await db.insert(requests).values({
      ref: `REQ${String(Math.floor(Math.random() * 900_000) + 100_000)}`, type: 'GOLD_LOAN', chainVersion: 2, customerId: customer.id, branchId: hoId,
      status: 'RETURNED', appraisalId: id, amountPaise: 9_000_000n, raisedBy: ops.id, data: {},
    }).returning();
    const e = await errorOf(submit(id));
    expect(e.message).toBe(`This appraisal is still on request ${held!.ref}. Open that request to send it again, or cancel it first.`);
    expect(wf.raiseRequest).not.toHaveBeenCalled();
    expect(await statusOf(id)).toBe('COMPLETED');
    expect((await getJourneyAppraisal(db, ops.actor, id)).openRequest).toEqual({ id: held!.id, ref: held!.ref });
  });
  it('audits the appraisal being taken by the request (COMPLETED → USED)', async () => {
    const { id } = await completed();
    await submit(id);
    const [row] = await db.select().from(auditLog).where(and(eq(auditLog.action, 'appraisal.used_by_request'), eq(auditLog.entityId, id)));
    expect(row).toMatchObject({ actorStaffId: ops.id, entityType: 'appraisal' });
    expect(row!.before).toEqual({ status: 'COMPLETED' });
    expect(row!.after).toEqual({ status: 'USED', requestId: '11111111-1111-4111-8111-111111111111', ref: 'REQ000001' });
  });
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
    expect(await resubmitGoldLoanRequest(db, ops.actor, { requestId: r.id, expectedVersion: 1, ...schemeA, amountPaise: '7000000', checklist })).toEqual({ requestId: r.id, ref: r.ref });
    expect(wf.resubmitRequest).toHaveBeenCalledWith(db, ops.actor, expect.objectContaining({
      requestId: r.id, expectedVersion: 1, amountPaise: '7000000', data: expect.objectContaining({ appraisalId: id, amountPaise: '7000000' }),
    }));
  });
  it('resubmit repeats the gold rate checks', async () => {
    const { id } = await completed({}, customer.id, addDays(todayIST(), -2));
    await db.update(appraisals).set({ status: 'USED' }).where(eq(appraisals.id, id));
    const r = await returnedRequest(id);
    const checklist = [{ itemCode: 'AADHAAR', status: 'WITH_US' }, { itemCode: 'PHOTO', status: 'WITH_US' }];
    expect((await errorOf(resubmitGoldLoanRequest(db, ops.actor, { requestId: r.id, expectedVersion: 1, ...schemeA, amountPaise: '7000000', checklist }))).message)
      .toMatch(/Appraise the gold again/);
    expect(wf.resubmitRequest).not.toHaveBeenCalled();
  });
  it('resubmit refuses a scheme version an MD has replaced since the appraisal', async () => {
    const s = await insertTestScheme(db, concernId);
    const { id } = await completed({ schemes: [offer(s.schemeId, { code: 'S2' })], bestFitRule: null, bestFit: null });
    await db.update(appraisals).set({ status: 'USED' }).where(eq(appraisals.id, id));
    const r = await returnedRequest(id);
    await db.insert(schemeVersions).values({ schemeId: s.schemeId, version: 2, config: TEST_SCHEME_CONFIG_V2 });
    const checklist = [{ itemCode: 'AADHAAR', status: 'WITH_US' }, { itemCode: 'PHOTO', status: 'WITH_US' }];
    const e = await errorOf(resubmitGoldLoanRequest(db, ops.actor, { requestId: r.id, expectedVersion: 1, ...s, amountPaise: '7000000', checklist }));
    expect(e.message).toBe('This scheme changed after the appraisal; check eligibility again.');
    expect(e.fieldErrors).toEqual({ schemeId: 'This scheme has a newer version' });
    expect(wf.resubmitRequest).not.toHaveBeenCalled();
  });
  describe('choosing another appraisal of the same customer (product owner, 30 Nov)', () => {
    const checklist = [{ itemCode: 'AADHAAR', status: 'WITH_US' }, { itemCode: 'PHOTO', status: 'WITH_US' }];
    /** A returned request on a USED appraisal, and a second COMPLETED appraisal of the same customer. */
    async function world(newOver: Partial<AppraisalEligibilitySnapshot> = {}, newRateDate?: string) {
      const old = await completed();
      await db.update(appraisals).set({ status: 'USED' }).where(eq(appraisals.id, old.id));
      const r = await returnedRequest(old.id);
      const next = await completed(newOver, customer.id, newRateDate);
      return { old: old.id, r, next: next.id };
    }
    const resubmitTo = (requestId: string, appraisalId: string, over: Record<string, unknown> = {}) =>
      resubmitGoldLoanRequest(db, ops.actor, { requestId, expectedVersion: 1, appraisalId, ...schemeA, amountPaise: '7000000', checklist, ...over });

    it('sends the request again on the new appraisal: checked like a submit, handed to the workflow to swap (old freed, new USED, one transaction)', async () => {
      const w = await world();
      expect(await resubmitTo(w.r.id, w.next)).toEqual({ requestId: w.r.id, ref: w.r.ref });
      expect(wf.resubmitRequest).toHaveBeenCalledWith(db, ops.actor, expect.objectContaining({
        requestId: w.r.id, expectedVersion: 1, appraisalId: w.next, amountPaise: '7000000', data: expect.objectContaining({ appraisalId: w.next }),
      }));
    });
    it('keeping the same appraisal does not ask the workflow to swap', async () => {
      const w = await world();
      await resubmitTo(w.r.id, w.old);
      expect(wf.resubmitRequest.mock.calls[0]![2]).not.toHaveProperty('appraisalId');
    });
    it('the amount is checked against the new appraisal’s eligibility', async () => {
      const w = await world({ schemes: [offer(schemeA.schemeId, { code: 'A', eligiblePaise: '5000000' })], bestFitRule: null, bestFit: null });
      const e = await errorOf(resubmitTo(w.r.id, w.next));
      expect(e.fieldErrors).toEqual({ amountPaise: 'Enter an amount up to the eligible amount' });
      expect(wf.resubmitRequest).not.toHaveBeenCalled();
    });
    it('the new appraisal’s gold rate and scheme version are checked as on submit', async () => {
      const stale = await world({}, addDays(todayIST(), -2));
      expect((await errorOf(resubmitTo(stale.r.id, stale.next))).message).toMatch(/Appraise the gold again/);
      const s = await insertTestScheme(db, concernId);
      const changed = await world({ schemes: [offer(s.schemeId, { code: 'S3' })], bestFitRule: null, bestFit: null });
      await db.insert(schemeVersions).values({ schemeId: s.schemeId, version: 2, config: TEST_SCHEME_CONFIG_V2 });
      expect((await errorOf(resubmitTo(changed.r.id, changed.next, s))).message).toBe('This scheme changed after the appraisal; check eligibility again.');
      expect(wf.resubmitRequest).not.toHaveBeenCalled();
    });
    it('refuses an appraisal of another customer, one not completed, one with an open request, or one outside the branch', async () => {
      const w = await world();
      const other = await completed({}, (await seedCustomer(db, hoId, 'Other Customer')).id);
      expect((await errorOf(resubmitTo(w.r.id, other.id))).fieldErrors).toEqual({ appraisalId: 'Choose a completed appraisal of this customer' });
      const [draft] = await db.insert(appraisals).values({ customerId: customer.id, branchId: hoId, requestedBy: ops.id }).returning();
      expect((await errorOf(resubmitTo(w.r.id, draft!.id))).fieldErrors).toEqual({ appraisalId: 'Choose a completed appraisal' });
      const busy = await world();
      expect((await errorOf(resubmitTo(w.r.id, busy.old))).fieldErrors).toEqual({ appraisalId: 'Choose a completed appraisal' });
      // Freed (COMPLETED) but still on another returned request.
      await db.update(appraisals).set({ status: 'COMPLETED' }).where(eq(appraisals.id, busy.old));
      expect((await errorOf(resubmitTo(w.r.id, busy.old))).message).toMatch(new RegExp(`request ${busy.r.ref}`));
      const b2 = (await seedBranch(db, 'B2')).id;
      const far = await seedCompletedAppraisal(db, { customerId: customer.id, branchId: b2, appraiserId: appraiser.id, eligibility: eligibility() });
      expect((await errorOf(resubmitTo(w.r.id, far.id))).fieldErrors).toEqual({ appraisalId: 'Choose a completed appraisal of this customer' });
      expect(wf.resubmitRequest).not.toHaveBeenCalled();
    });

    /**
     * Track C's resubmitRequest as its contract states it (one transaction: the request locked, expectedVersion checked,
     * RETURNED only, the old appraisal freed and the new one marked USED). The real one is wired at integration (G).
     */
    function workflowAsContracted() {
      wf.resubmitRequest.mockImplementation(async (d: Db, _a: unknown, inp: { requestId: string; expectedVersion: number; appraisalId?: string }) =>
        d.transaction(async (tx) => {
          const [r] = await tx.select().from(requests).where(eq(requests.id, inp.requestId)).for('update');
          if (r!.version !== inp.expectedVersion) throw new StaleEditError();
          if (r!.status !== 'RETURNED') throw new ConflictError('Only a request that was sent back can be resubmitted.');
          const next = inp.appraisalId ?? r!.appraisalId!;
          if (next !== r!.appraisalId) {
            const [a] = await tx.select().from(appraisals).where(eq(appraisals.id, next)).for('update');
            if (a!.status !== 'COMPLETED') throw new ValidationError('Choose a completed appraisal that is not used by another loan.');
            await tx.update(appraisals).set({ status: 'COMPLETED' }).where(eq(appraisals.id, r!.appraisalId!));
            await tx.update(appraisals).set({ status: 'USED' }).where(eq(appraisals.id, next));
          }
          await tx.update(requests).set({
            status: 'PENDING', version: r!.version + 1, appraisalId: next, currentStep: 'APPRAISER_CHECK', assigneeRole: 'APPRAISER', stepStartedAt: new Date(),
          }).where(eq(requests.id, r!.id));
          return {};
        }));
    }
    it('a double tap sends it once: the second is refused as already changed, before the workflow', async () => {
      workflowAsContracted();
      const w = await world();
      await resubmitTo(w.r.id, w.next);
      const e = await resubmitTo(w.r.id, w.next).then(() => null, (x: unknown) => x);
      expect(e).toBeInstanceOf(StaleEditError);
      expect(wf.resubmitRequest).toHaveBeenCalledTimes(1);
      expect([await statusOf(w.old), await statusOf(w.next)]).toEqual(['COMPLETED', 'USED']);
    });
    it('two sends at the same moment: one goes through, the other is refused; the appraisals end swapped exactly once', async () => {
      workflowAsContracted();
      const w = await world();
      const results = await Promise.allSettled([resubmitTo(w.r.id, w.next), resubmitTo(w.r.id, w.next)]);
      expect(results.map((x) => x.status).sort()).toEqual(['fulfilled', 'rejected']);
      expect((results.find((x) => x.status === 'rejected') as PromiseRejectedResult).reason).toBeInstanceOf(ConflictError);
      expect([await statusOf(w.old), await statusOf(w.next)]).toEqual(['COMPLETED', 'USED']);
      const [r] = await db.select().from(requests).where(eq(requests.id, w.r.id));
      expect(r).toMatchObject({ status: 'PENDING', version: 2, appraisalId: w.next });
    });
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
    // Both run in ONE transaction (integration), so they get the transaction, not the pool (real-C test: gold-loan-real-c).
    expect(wf.cancelRequest.mock.calls[0]!.slice(1)).toEqual([ops.actor, { requestId: r.id, expectedVersion: 1, reason: 'Customer changed mind' }]);
    const [{ version }] = await db.select({ version: appraisals.version }).from(appraisals).where(eq(appraisals.id, id)) as [{ version: number }];
    expect(freeAppraisalMock.mock.calls[0]!.slice(1)).toEqual([ops.actor, { appraisalId: id, expectedVersion: version, to: 'COMPLETED' }]);
    expect(freeAppraisalMock.mock.calls[0]![0]).toBe(wf.cancelRequest.mock.calls[0]![0]); // the same transaction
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
    // A completed appraisal whose request was returned and freed (the workflow's appraisal swap): not offered again.
    const busy = await completed({}, c.id);
    const [req] = await db.insert(requests).values({
      ref: `REQ${String(Math.floor(Math.random() * 900_000) + 100_000)}`, type: 'GOLD_LOAN', chainVersion: 2, customerId: c.id, branchId: hoId,
      status: 'RETURNED', appraisalId: busy.id, amountPaise: 100n, raisedBy: ops.id, data: {},
    }).returning();
    const rows = (await listJourneyAppraisals(db, ops.actor, c.id)).filter((r) => r.id !== busy.id);
    expect((await listJourneyAppraisals(db, ops.actor, c.id)).find((r) => r.id === busy.id)?.openRequest).toEqual({ id: req!.id, ref: req!.ref });
    expect(rows.map((r) => [r.id, r.status, r.waiting, r.jewelCount])).toEqual([
      [done.id, 'COMPLETED', false, 2], [taken!.id, 'DRAFT', false, 0], [waiting!.id, 'DRAFT', true, 0],
    ]);
    expect(rows[2]).toMatchObject({ requestedByName: expect.any(String), appraiserName: null });
    expect(rows[0]).toMatchObject({ totalNetMg: 20_000, metalValuePaise: 14_400_000n, openRequest: null });
  });
  it('reads one appraisal with its frozen snapshots', async () => {
    const { id } = await completed();
    const a = await getJourneyAppraisal(db, ops.actor, id);
    expect(a).toMatchObject({ status: 'COMPLETED', jewelCount: 2, valuation: { totalNetMg: 20_000, metalValuePaise: '14400000' } });
    expect(a.eligibility?.bestFit?.schemeId).toBe(schemeA.schemeId);
    expect(a.openRequest).toBeNull();
    await expect(getJourneyAppraisal(db, opsB2.actor, id)).rejects.toThrow(NotFoundError);
    await expect(getJourneyAppraisal(db, ops.actor, 'nope')).rejects.toThrow(NotFoundError);
  });
  it('gives the amount limits and tenure of the offered scheme versions', async () => {
    const terms = await journeySchemeTerms(db, [schemeA, schemeB, { schemeId: schemeA.schemeId, schemeVersion: 9 }]);
    expect(terms).toEqual([
      { ...schemeA, active: true, latestVersion: 1, minAmountPaise: null, maxAmountPaise: null, tenure: { unit: 'MONTHS', count: 12 } },
      { ...schemeB, active: true, latestVersion: 1, minAmountPaise: 2_000_000n, maxAmountPaise: 8_000_000n, tenure: { unit: 'MONTHS', count: 12 } },
    ]);
    expect(await journeySchemeTerms(db, [])).toEqual([]);
  });
  it('tells which offered versions an MD has replaced since (latestVersion)', async () => {
    const s = await insertTestScheme(db, concernId);
    await db.insert(schemeVersions).values({ schemeId: s.schemeId, version: 2, config: TEST_SCHEME_CONFIG_V2 });
    expect((await journeySchemeTerms(db, [s])).map((x) => [x.schemeVersion, x.latestVersion])).toEqual([[1, 2]]);
  });
});
