import { createHash } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  actionItems, and, appraisals, approvals, auditLog, custodyEvents, custodyLocations, count, customerChecklistItems, customerEvents, customers, desc, documents, eq, goldLots, jewels, kycSecrets, ledgerAccounts, ledgerEntries,
  ledgerTransactions, loanDocumentJobs, loanEvents, loanGoldRates, loans, payouts, requestHistory, requests, schemeVersions, settings, sql, goldRates,
  isCheckViolation, isRaisedException,
} from '@mmgc/db';
import { TEST_SCHEME_CONFIG_V2_MMGC, createTestDb, insertTestScheme, type TestDb } from '@mmgc/db/testing';
import { addDays, todayIST } from '@mmgc/domain';
import {
  ConflictError, ForbiddenError, NotFoundError, SettingNotSetError, SettingUnreadableError, StaleEditError, TwoPersonViolation, ValidationError, updateSetting,
  withIdempotency,
} from '@mmgc/platform';
import { addTemplateVersion, agreementForBooking, currentTemplate } from '@mmgc/pdf';
import { makeStaff } from '@mmgc/platform/testing';
import {
  assertCashAllowed, attachPayoutProof, cancelPayout, checkPayout, ensurePayoutCashAccount, getPayoutProofFile, listPayouts, listPayoutsToCheck, listPayoutsToPrepare,
  discardUncommittedProof, preparePayout, uploadPayoutLotPhoto, uploadPayoutProof,
} from './index';
import { BOOK_DATE, RATE_DATE, goldLoanAtPayout, setupPayoutWorld, type PayoutWorld } from './test-support/payout-world';
import { bookedGoldLoan } from './payout-completion';
import { SCHEME_RULE_MISSING_AT_PAYOUT } from './booking';

// Track C's real completePayoutStep (integration: the contract-time shim is gone). `control.failCheck` makes the
// PAYOUT_CHECK step fail, to prove the whole booking rolls back.
const control = vi.hoisted(() => ({ failCheck: false }));
vi.mock('@mmgc/workflow', async (importOriginal) => {
  const real = await importOriginal<typeof import('@mmgc/workflow')>();
  return {
    ...real,
    completePayoutStep: async (...args: Parameters<typeof real.completePayoutStep>) => {
      if (control.failCheck && args[2].kind === 'PAYOUT_CHECK') throw new Error('workflow step failed');
      return real.completePayoutStep(...args);
    },
  };
});

let t: TestDb;
let w: PayoutWorld;
beforeAll(async () => {
  t = await createTestDb();
  w = await setupPayoutWorld(t.db);
});
afterAll(async () => { await t.drop(); });
beforeEach(() => { control.failCheck = false; });

const cash = (requestId: string, version: number, over: Record<string, unknown> = {}) => ({
  requestId, expectedVersion: version, purpose: 'LOAN_DISBURSAL', mode: 'CASH', sourceAccountId: w.cashAccountId, ...over,
});
/** A proof document as uploadPayoutProof stores it: linked to its request by the key prefix. */
const randomHex = () => [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, '0')).join('');
const proofDoc = async (requestId: string, customerId = w.customerId, uploadedBy = w.acc1.id, sha256?: string) =>
  (await t.db.insert(documents).values({
    customerId, type: 'PAYMENT_PROOF', category: 'PAYMENT', s3Key: `vault/customers/${customerId}/payout-proofs/${requestId}/${crypto.randomUUID()}.png`, sha256: sha256 ?? randomHex(),
    mime: 'image/png', sizeBytes: 10, uploadedBy,
  }).returning())[0]!.id;
const payoutOf = async (requestId: string) => (await t.db.select().from(payouts).where(eq(payouts.requestId, requestId)).orderBy(desc(payouts.createdAt)))[0]!;
const requestOf = async (id: string) => (await t.db.select().from(requests).where(eq(requests.id, id)))[0]!;
const tableCounts = async () => {
  const [l] = await t.db.select({ n: count() }).from(loans);
  const [g] = await t.db.select({ n: count() }).from(goldLots);
  const [x] = await t.db.select({ n: count() }).from(ledgerTransactions);
  const [e] = await t.db.select({ n: count() }).from(ledgerEntries);
  const [v] = await t.db.select({ n: count() }).from(loanEvents);
  return { loans: l!.n, lots: g!.n, txns: x!.n, lines: e!.n, events: v!.n };
};
/** Prepares a CASH payout for a fresh request and returns both. */
const prepared = async (opts: Parameters<typeof goldLoanAtPayout>[2] = {}) => {
  const r = await goldLoanAtPayout(t.db, w, opts);
  const { payoutId } = await preparePayout(t.db, w.acc1.actor, cash(r.requestId, r.version));
  return { ...r, payoutId, payout: await payoutOf(r.requestId) };
};

describe('assertCashAllowed (hard block, fail closed)', () => {
  it('allows cash below the limit, refuses at or above it, ignores bank / UPI', async () => {
    await assertCashAllowed(t.db, 1_999_999n, 'CASH');
    await expect(assertCashAllowed(t.db, 2_000_000n, 'CASH')).rejects.toBeInstanceOf(ValidationError);
    await assertCashAllowed(t.db, 50_000_000n, 'BANK');
    await assertCashAllowed(t.db, 50_000_000n, 'UPI');
  });
  it('an unreadable stored limit blocks cash (never falls back to the default)', async () => {
    const db2 = await createTestDb();
    try {
      await db2.db.insert(settings).values({ key: 'cash.limits', version: 1, value: { loanCashBlockAtPaise: 'oops' } });
      await expect(assertCashAllowed(db2.db, 1n, 'CASH')).rejects.toBeInstanceOf(SettingUnreadableError);
    } finally {
      await db2.drop();
    }
  });
});

describe('preparePayout', () => {
  it('Accounts prepares a cash payout: PREPARED, the step decided (approvals row), the request moves to the check, audited', async () => {
    const r = await goldLoanAtPayout(t.db, w);
    const { payoutId } = await preparePayout(t.db, w.acc1.actor, cash(r.requestId, r.version, { reference: 'RCPT-1' }));
    const p = await payoutOf(r.requestId);
    expect(p).toMatchObject({
      id: payoutId, status: 'PREPARED', purpose: 'LOAN_DISBURSAL', beneficiaryType: 'CUSTOMER', customerId: w.customerId, amountPaise: 1_500_000n,
      mode: 'CASH', preparedBy: w.acc1.id, checkedBy: null, sourceAccountId: w.cashAccountId, reference: 'RCPT-1',
    });
    const req = await requestOf(r.requestId);
    expect(req.currentStep).toBe('PAYOUT_CHECK');
    const [ap] = await t.db.select().from(approvals).where(eq(approvals.requestId, r.requestId));
    expect(ap).toMatchObject({ stepCode: 'PAYOUT_PREPARE', decidedBy: w.acc1.id, raiserStaffId: w.ops.id, decision: 'APPROVED' });
    const [a] = await t.db.select().from(auditLog).where(eq(auditLog.entityId, payoutId));
    expect(a!.action).toBe('payout.prepared');
  });
  it('needs payout.prepare (OH and Operations cannot prepare)', async () => {
    const r = await goldLoanAtPayout(t.db, w);
    await expect(preparePayout(t.db, w.oh.actor, cash(r.requestId, r.version))).rejects.toBeInstanceOf(ForbiddenError);
    await expect(preparePayout(t.db, w.ops.actor, cash(r.requestId, r.version))).rejects.toBeInstanceOf(ForbiddenError);
  });
  it('the raiser never prepares their own request (service and DB)', async () => {
    const both = await makeStaff(t.db, { roles: ['OPERATIONS', 'ACCOUNTS'] });
    const r = await goldLoanAtPayout(t.db, w, { raisedBy: both.id });
    await expect(preparePayout(t.db, both.actor, cash(r.requestId, r.version))).rejects.toBeInstanceOf(TwoPersonViolation);
    await expect(t.db.insert(approvals).values({
      requestId: r.requestId, round: 1, stepCode: 'PAYOUT_PREPARE', stepKind: 'PAYOUT_PREPARE', decision: 'APPROVED', decidedBy: both.id, raiserStaffId: w.ops.id,
    })).rejects.toSatisfy(isCheckViolation);
  });
  it('cash at or above the limit is refused by the service and by the DB trigger; nothing is written', async () => {
    const r = await goldLoanAtPayout(t.db, w, { amountPaise: 2_000_000n });
    await expect(preparePayout(t.db, w.acc1.actor, cash(r.requestId, r.version))).rejects.toThrow(/Cash payouts must be below/);
    expect(await t.db.select().from(payouts).where(eq(payouts.requestId, r.requestId))).toEqual([]);
    expect((await requestOf(r.requestId)).currentStep).toBe('PAYOUT_PREPARE');
    await expect(t.db.insert(payouts).values({
      requestId: r.requestId, purpose: 'LOAN_DISBURSAL', beneficiaryType: 'CUSTOMER', customerId: w.customerId, branchId: w.branchId,
      amountPaise: 2_000_000n, mode: 'CASH', sourceAccountId: w.cashAccountId, preparedBy: w.acc1.id,
    })).rejects.toSatisfy(isRaisedException);
    // The same amount by bank is fine.
    await preparePayout(t.db, w.acc1.actor, {
      ...cash(r.requestId, r.version), mode: 'BANK', reference: 'UTR123456', sourceAccountId: w.bankAccountId, beneficiaryKycSecretId: w.bankSecretId,
    });
  });
  it('mode rules: bank needs a UTR and the customer’s bank account; UPI needs a UPI id; the source matches the mode', async () => {
    const r = await goldLoanAtPayout(t.db, w);
    const base = cash(r.requestId, r.version);
    const fieldOf = async (input: object) => {
      const e = await preparePayout(t.db, w.acc1.actor, input).catch((x: unknown) => x);
      expect(e).toBeInstanceOf(ValidationError);
      return Object.keys((e as ValidationError).fieldErrors);
    };
    expect(await fieldOf({ ...base, mode: 'BANK', sourceAccountId: w.bankAccountId })).toEqual(expect.arrayContaining(['reference', 'beneficiaryKycSecretId']));
    expect(await fieldOf({ ...base, mode: 'UPI', sourceAccountId: w.bankAccountId, reference: 'UPI12345' })).toContain('beneficiaryUpiSecretId');
    expect(await fieldOf({ ...base, mode: 'CASH', beneficiaryUpiSecretId: w.upiSecretId })).toContain('beneficiaryUpiSecretId');
    expect(await fieldOf({ ...base, mode: 'CASH', sourceAccountId: w.bankAccountId })).toContain('sourceAccountId');
    expect(await fieldOf({ ...base, mode: 'UPI', sourceAccountId: w.cashAccountId, reference: 'UPI12345', beneficiaryUpiSecretId: w.upiSecretId })).toContain('sourceAccountId');
    // Another customer's bank account is refused (service; the DB trigger repeats it).
    const [other] = await t.db.execute<{ id: string }>(sql`INSERT INTO customers (cid, branch_id, full_name, name_normalised) VALUES ('CID90000001', ${w.branchId}, 'Other', 'other') RETURNING id`).then((x) => x.rows);
    const [sec] = await t.db.execute<{ id: string }>(sql`INSERT INTO kyc_secrets (customer_id, kind, ciphertext, last4, lookup_hash) VALUES (${other!.id}, 'BANK_ACCOUNT', 'v2.y', '1111', ${'f'.repeat(64)}) RETURNING id`).then((x) => x.rows);
    expect(await fieldOf({ ...base, mode: 'BANK', sourceAccountId: w.bankAccountId, reference: 'UTR999999', beneficiaryKycSecretId: sec!.id })).toContain('beneficiaryKycSecretId');
    expect(await t.db.select().from(payouts).where(eq(payouts.requestId, r.requestId))).toEqual([]);
  });
  it('refuses a stale screen, a request not at the prepare step, and a second prepare', async () => {
    const r = await goldLoanAtPayout(t.db, w);
    await expect(preparePayout(t.db, w.acc1.actor, cash(r.requestId, r.version + 1))).rejects.toBeInstanceOf(StaleEditError);
    await preparePayout(t.db, w.acc1.actor, cash(r.requestId, r.version));
    const now = await requestOf(r.requestId);
    await expect(preparePayout(t.db, w.acc2.actor, cash(r.requestId, now.version))).rejects.toBeInstanceOf(ConflictError);
  });
  it('the funding hook can refuse (Stage 7); nothing is written', async () => {
    const r = await goldLoanAtPayout(t.db, w);
    await expect(preparePayout(t.db, w.acc1.actor, cash(r.requestId, r.version), async () => ({ ok: false, message: 'No funds in the branch.' }))).rejects.toThrow('No funds in the branch.');
    expect(await t.db.select().from(payouts).where(eq(payouts.requestId, r.requestId))).toEqual([]);
  });
});

describe('checkPayout = booking (one transaction)', () => {
  it('a different person checks: the loan is booked, pinned, posted and the request completes', async () => {
    const p = await prepared();
    await expect(checkPayout(t.db, w.acc1.actor, { payoutId: p.payoutId, expectedVersion: p.payout.version })).rejects.toBeInstanceOf(TwoPersonViolation);
    const booked = bookedGoldLoan(await checkPayout(t.db, w.acc2.actor, { payoutId: p.payoutId, expectedVersion: p.payout.version }));
    expect(booked.subHead).toMatch(/^GRC\d{4}$/);
    expect(booked.lotNo).toMatch(/^LOT\d{6}$/);

    const paid = await payoutOf(p.requestId);
    expect(paid).toMatchObject({ status: 'PAID', checkedBy: w.acc2.id, loanId: booked.loanId, ledgerTransactionId: booked.ledgerTransactionId });
    const [loan] = await t.db.select().from(loans).where(eq(loans.id, booked.loanId));
    expect(loan).toMatchObject({
      customerId: w.customerId, concernId: w.concernId, type: 'GOLD', subHead: booked.subHead, status: 'OPEN', principalPaise: 1_500_000n,
      source: 'NATIVE', schemeId: w.scheme.schemeId, schemeVersion: w.scheme.schemeVersion, appraisalId: p.appraisalId, goldLotId: booked.goldLotId,
      loanDate: BOOK_DATE, roiBpsPerMonth: 300,
    });
    expect(loan!.agreementTemplateId).not.toBeNull();
    expect(await t.db.select().from(loanGoldRates).where(eq(loanGoldRates.loanId, booked.loanId))).toEqual([{ loanId: booked.loanId, purity: 916, goldRateId: w.rateId }]);
    const [lot] = await t.db.select().from(goldLots).where(eq(goldLots.id, booked.goldLotId));
    expect(lot).toMatchObject({ ownerKind: 'LOAN', customerId: w.customerId, status: 'UNDER_LOAN', referenceGrossMg: 14_500, referenceNetMg: 14_000, location: 'COUNTER' });
    expect(lot!.referencePhotoKeys).toEqual([expect.stringMatching(/^vault\/appraisals\//)]);
    const js = await t.db.select().from(jewels).where(eq(jewels.appraisalId, p.appraisalId));
    expect(js.every((j) => j.goldLotId === booked.goldLotId)).toBe(true);

    const [ev] = await t.db.select().from(loanEvents).where(eq(loanEvents.loanId, booked.loanId));
    expect(ev).toMatchObject({ id: booked.disbursalEventId, seq: 1, kind: 'DISBURSAL', eventDate: BOOK_DATE, principalPaise: 1_500_000n });
    expect(ev!.payload).toEqual({ requestId: p.requestId, payoutId: p.payoutId, mode: 'CASH', ledgerTransactionId: booked.ledgerTransactionId });
    const lines = await t.db
      .select({ code: ledgerAccounts.code, side: ledgerEntries.side, amount: ledgerEntries.amountPaise, loanId: ledgerEntries.loanId })
      .from(ledgerEntries).innerJoin(ledgerAccounts, eq(ledgerAccounts.id, ledgerEntries.accountId))
      .where(eq(ledgerEntries.transactionId, booked.ledgerTransactionId)).orderBy(ledgerEntries.lineNo);
    expect(lines).toEqual([
      { code: 'LOAN_PRINCIPAL:GRC:GOLD', side: 'DR', amount: 1_500_000n, loanId: booked.loanId },
      { code: 'CASH:HO', side: 'CR', amount: 1_500_000n, loanId: booked.loanId },
    ]);
    const [txn] = await t.db.select().from(ledgerTransactions).where(eq(ledgerTransactions.id, booked.ledgerTransactionId));
    expect(txn).toMatchObject({ kind: 'DISBURSAL', businessDate: BOOK_DATE, loanId: booked.loanId, sourceType: 'payout', sourceId: p.payoutId, postedBy: w.acc2.id });

    const req = await requestOf(p.requestId);
    expect(req).toMatchObject({ status: 'COMPLETED', loanId: booked.loanId, currentStep: null });
    const aps = await t.db.select().from(approvals).where(eq(approvals.requestId, p.requestId)).orderBy(approvals.decidedAt);
    expect(aps.map((a) => [a.stepCode, a.decidedBy])).toEqual([['PAYOUT_PREPARE', w.acc1.id], ['PAYOUT_CHECK', w.acc2.id]]);
    const items = await t.db.select().from(customerChecklistItems).where(eq(customerChecklistItems.loanId, booked.loanId));
    expect(items.map((i) => [i.itemCode, i.status]).sort()).toEqual([['AADHAAR', 'WITH_US'], ['PHOTO', 'NOT_MARKED']]);
    const [ce] = await t.db.select().from(customerEvents).where(and(eq(customerEvents.entityId, booked.loanId), eq(customerEvents.kind, 'LOAN_BOOKED')));
    expect(ce!.summary).toMatchObject({ subHead: booked.subHead, lotNo: booked.lotNo });
    const audits = await t.db.select({ action: auditLog.action }).from(auditLog).where(sql`${auditLog.entityId} IN (${booked.loanId}, ${p.payoutId})`).orderBy(auditLog.seq);
    expect(audits.map((a) => a.action)).toEqual(['payout.prepared', 'loan.booked', 'payout.checked']);
    // The loan pins the agreement version agreementForBooking gives for the customer's language, in the booking.
    const [cust] = await t.db.select({ lang: customers.preferredLanguage }).from(customers).where(eq(customers.id, w.customerId));
    expect(loan!.agreementTemplateId).toBe((await agreementForBooking(t.db, cust!.lang))!.id);
    // D-7: the documents are not generated inside the check (no PDF / storage work in the money transaction); the
    // booking writes their outbox row and the worker (or the action's after-commit run) generates them.
    expect(await t.db.select().from(documents).where(eq(documents.loanId, booked.loanId))).toHaveLength(0);
    expect(await t.db.select().from(loanDocumentJobs).where(eq(loanDocumentJobs.loanId, booked.loanId)))
      .toEqual([expect.objectContaining({ loanId: booked.loanId, attempts: 0, doneAt: null })]);
  });
  it('Stage 4: booking records the lot\'s INTAKE at the branch COUNTER, held by the appraiser of record (Q6), and raises custody.toLocker — before its audit row', async () => {
    const p = await prepared();
    const booked = bookedGoldLoan(await checkPayout(t.db, { ...w.acc2.actor, deviceId: 'device-cccccccccccccccc' }, { payoutId: p.payoutId, expectedVersion: p.payout.version }));
    const [a] = await t.db.select({ appraiser: appraisals.appraiserStaffId }).from(appraisals).where(eq(appraisals.id, p.appraisalId));
    const [lot] = await t.db.select().from(goldLots).where(eq(goldLots.id, booked.goldLotId));
    const [counter] = await t.db.select().from(custodyLocations).where(and(eq(custodyLocations.branchId, lot!.branchId), eq(custodyLocations.kind, 'COUNTER')));
    expect(lot).toMatchObject({ location: 'COUNTER', locationId: counter!.id, holderStaffId: a!.appraiser, lastEventSeq: 1, frozen: false });
    const events = await t.db.select().from(custodyEvents).where(eq(custodyEvents.lotId, booked.goldLotId));
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      seq: 1, kind: 'INTAKE', fromKind: 'CUSTOMER', toKind: 'LOCATION', toLocationId: counter!.id, toStaffId: a!.appraiser, weightSource: 'APPRAISAL',
      weighedGrossMg: 14_500, referenceGrossMg: 14_500, referenceNetMg: 14_000, differenceMg: 0, withinTolerance: true, recordedBy: w.acc2.id,
      deviceId: 'device-cccccccccccccccc', photoKeys: lot!.referencePhotoKeys,
    });
    const items = await t.db.select().from(actionItems).where(eq(actionItems.dedupeKey, `custody.toLocker:${booked.goldLotId}`));
    expect(items).toMatchObject([{ kind: 'custody.toLocker', assigneeStaffId: a!.appraiser, href: `/custody/lots/${booked.goldLotId}`, params: { lotNo: booked.lotNo } }]);
    // The booking's audit row stays the last row written (the INTAKE and the item come before it).
    const [last] = await t.db.select({ action: auditLog.action, at: auditLog.at }).from(auditLog).where(eq(auditLog.entityId, booked.loanId)).orderBy(desc(auditLog.seq)).limit(1);
    expect(last!.action).toBe('loan.booked');
    expect(events[0]!.createdAt.getTime()).toBeLessThanOrEqual(last!.at.getTime());
  });
  it('I6: a replayed check (same idempotency key, in its transaction) returns the stored result and books nothing twice', async () => {
    const p = await prepared();
    const key = crypto.randomUUID();
    const once = () => withIdempotency(t.db, w.acc2.actor, key, 'payout.check',
      (tx) => checkPayout(tx, w.acc2.actor, { payoutId: p.payoutId, expectedVersion: p.payout.version }), { payloadHash: 'a'.repeat(64) });
    const first = await once();
    const second = await once();
    expect(second).toEqual(first);
    expect(await t.db.select().from(loans).where(eq(loans.appraisalId, p.appraisalId))).toHaveLength(1);
    expect(await t.db.select().from(ledgerTransactions).where(and(eq(ledgerTransactions.kind, 'DISBURSAL'), eq(ledgerTransactions.sourceId, p.payoutId)))).toHaveLength(1);
    expect(await t.db.select().from(loanDocumentJobs).where(eq(loanDocumentJobs.loanId, bookedGoldLoan(first).loanId))).toHaveLength(1);
  });
  it('OH may check (payout.check + loans.book); Operations and the raiser may not', async () => {
    const p = await prepared();
    await expect(checkPayout(t.db, w.ops.actor, { payoutId: p.payoutId, expectedVersion: p.payout.version })).rejects.toBeInstanceOf(ForbiddenError);
    const booked = bookedGoldLoan(await checkPayout(t.db, w.oh.actor, { payoutId: p.payoutId, expectedVersion: p.payout.version }));
    expect((await payoutOf(p.requestId)).checkedBy).toBe(w.oh.id);
    expect(booked.loanId).toBeTruthy();
    const raiserOh = await makeStaff(t.db, { roles: ['OH'] });
    const q = await prepared({ raisedBy: raiserOh.id });
    await expect(checkPayout(t.db, raiserOh.actor, { payoutId: q.payoutId, expectedVersion: q.payout.version })).rejects.toBeInstanceOf(TwoPersonViolation);
  });
  it('the DB refuses checker = preparer and a PAID bank payout without proof', async () => {
    const p = await prepared();
    await expect(t.db.update(payouts).set({ checkedBy: w.acc1.id, checkedAt: new Date() }).where(eq(payouts.id, p.payoutId))).rejects.toSatisfy(isCheckViolation);
    // PAYOUT_CHECK approval by the preparer is refused by the approvals trigger (differentFrom PAYOUT_PREPARE).
    await expect(t.db.insert(approvals).values({
      requestId: p.requestId, round: 1, stepCode: 'PAYOUT_CHECK', stepKind: 'PAYOUT_CHECK', decision: 'APPROVED', decidedBy: w.acc1.id, raiserStaffId: w.ops.id,
    })).rejects.toSatisfy(isRaisedException);
  });
  it('bank / UPI: the check needs the payment proof; attach it, then check', async () => {
    const r = await goldLoanAtPayout(t.db, w, { amountPaise: 5_000_000n });
    await preparePayout(t.db, w.acc1.actor, {
      ...cash(r.requestId, r.version), mode: 'UPI', reference: 'UPI998877', sourceAccountId: w.bankAccountId, beneficiaryUpiSecretId: w.upiSecretId,
    });
    let p = await payoutOf(r.requestId);
    const before = await tableCounts();
    await expect(checkPayout(t.db, w.acc2.actor, { payoutId: p.id, expectedVersion: p.version })).rejects.toThrow(/payment proof/);
    expect(await tableCounts()).toEqual(before);
    const [other] = await t.db.execute<{ id: string }>(sql`INSERT INTO customers (cid, branch_id, full_name, name_normalised)
      VALUES ('CID90000002', ${w.branchId}, 'Someone Else', 'someone else') RETURNING id`).then((x) => x.rows);
    const othersProof = await proofDoc(r.requestId, other!.id);
    const otherRequest = await goldLoanAtPayout(t.db, w);
    const otherRequestsProof = await proofDoc(otherRequest.requestId);
    await expect(attachPayoutProof(t.db, w.acc1.actor, { payoutId: p.id, expectedVersion: p.version, proofDocumentId: otherRequestsProof })).rejects.toBeInstanceOf(ValidationError);
    await expect(attachPayoutProof(t.db, w.acc1.actor, { payoutId: p.id, expectedVersion: p.version, proofDocumentId: othersProof })).rejects.toBeInstanceOf(ValidationError);
    await attachPayoutProof(t.db, w.acc1.actor, { payoutId: p.id, expectedVersion: p.version, proofDocumentId: await proofDoc(r.requestId) });
    p = await payoutOf(r.requestId);
    const booked = bookedGoldLoan(await checkPayout(t.db, w.acc2.actor, { payoutId: p.id, expectedVersion: p.version }));
    const [txn] = await t.db.select({ code: ledgerAccounts.code }).from(ledgerEntries)
      .innerJoin(ledgerAccounts, eq(ledgerAccounts.id, ledgerEntries.accountId))
      .where(and(eq(ledgerEntries.transactionId, booked.ledgerTransactionId), eq(ledgerEntries.side, 'CR')));
    expect(txn!.code).toBe('BANK:MAIN');
    // A PAID payout never changes.
    await expect(t.db.update(payouts).set({ reference: 'CHANGED' }).where(eq(payouts.id, p.id))).rejects.toSatisfy(isRaisedException);
  });
  it('the cash limit is checked again at the check (service) and at PAID (DB trigger)', async () => {
    const p = await prepared({ amountPaise: 1_000_000n });
    await updateSetting(t.db, w.md.actor, 'cash.limits', { receiptBlockAtPaise: '20000000', loanCashBlockAtPaise: '1000000' });
    try {
      const before = await tableCounts();
      await expect(checkPayout(t.db, w.acc2.actor, { payoutId: p.payoutId, expectedVersion: p.payout.version })).rejects.toThrow(/Cash payouts must be below/);
      expect(await tableCounts()).toEqual(before);
      expect((await payoutOf(p.requestId)).status).toBe('PREPARED');
      // The DB repeats it on the PAID update even if the service were bypassed.
      await expect(t.db.update(payouts).set({ version: 99 }).where(eq(payouts.id, p.payoutId))).rejects.toSatisfy(isRaisedException);
    } finally {
      await updateSetting(t.db, w.md.actor, 'cash.limits', { receiptBlockAtPaise: '20000000', loanCashBlockAtPaise: '2000000' });
    }
  });
  it('any failure after booking rolls everything back: no loan, lot, posting or event; payout still PREPARED', async () => {
    const p = await prepared();
    const before = await tableCounts();
    control.failCheck = true;
    await expect(checkPayout(t.db, w.acc2.actor, { payoutId: p.payoutId, expectedVersion: p.payout.version })).rejects.toThrow('workflow step failed');
    expect(await tableCounts()).toEqual(before);
    expect(await payoutOf(p.requestId)).toMatchObject({ status: 'PREPARED', loanId: null, ledgerTransactionId: null });
    expect((await t.db.select().from(jewels).where(eq(jewels.appraisalId, p.appraisalId))).every((j) => j.goldLotId === null)).toBe(true);
    control.failCheck = false;
    await checkPayout(t.db, w.acc2.actor, { payoutId: p.payoutId, expectedVersion: p.payout.version });
  });
  it('two people checking at once: exactly one loan is booked', async () => {
    const p = await prepared();
    const acc3 = await makeStaff(t.db, { roles: ['ACCOUNTS'] });
    const res = await Promise.allSettled([w.acc2, acc3].map((s) => checkPayout(t.db, s.actor, { payoutId: p.payoutId, expectedVersion: p.payout.version })));
    expect(res.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(await t.db.select().from(loans).where(eq(loans.appraisalId, p.appraisalId))).toHaveLength(1);
  });
  it('a bank payout whose beneficiary account was replaced after prepare is refused at the check', async () => {
    const r = await goldLoanAtPayout(t.db, w, { amountPaise: 3_000_000n });
    const [sec] = await t.db.execute<{ id: string }>(sql`INSERT INTO kyc_secrets (customer_id, kind, ciphertext, last4, lookup_hash)
      VALUES (${w.customerId}, 'BANK_ACCOUNT', 'v2.z', '5555', ${'9'.repeat(64)}) RETURNING id`).then((x) => x.rows);
    await preparePayout(t.db, w.acc1.actor, {
      ...cash(r.requestId, r.version), mode: 'BANK', reference: 'UTR555555', sourceAccountId: w.bankAccountId, beneficiaryKycSecretId: sec!.id,
      proofDocumentId: await proofDoc(r.requestId),
    });
    const p = await payoutOf(r.requestId);
    await t.db.execute(sql`UPDATE kyc_secrets SET superseded_at = now() WHERE id = ${sec!.id}`);
    const before = await tableCounts();
    await expect(checkPayout(t.db, w.acc2.actor, { payoutId: p.id, expectedVersion: p.version })).rejects.toThrow(/bank account/);
    expect(await tableCounts()).toEqual(before);
  });
  it('security I-1: booking pins the latest FINAL agreement (customer’s language, else English), never a newer DRAFT', async () => {
    const body = '## Agreement\n\nLoan {{loanNo}} for {{customerName}}, amount {{principal}}.\n\n{{schemeTerms}}\n\n{{jewelTable}}';
    const latest = async (language: 'en' | 'ta') => (await currentTemplate(t.db, 'LOAN_AGREEMENT', language))?.language === language
      ? (await currentTemplate(t.db, 'LOAN_AGREEMENT', language))!.version : 0;
    const final = await addTemplateVersion(t.db, w.md.actor, { kind: 'LOAN_AGREEMENT', language: 'en', body, isDraft: false, expectedVersion: await latest('en') });
    await addTemplateVersion(t.db, w.md.actor, { kind: 'LOAN_AGREEMENT', language: 'en', body, isDraft: true, expectedVersion: await latest('en') });
    await addTemplateVersion(t.db, w.md.actor, { kind: 'LOAN_AGREEMENT', language: 'ta', body, isDraft: true, expectedVersion: await latest('ta') });
    for (const lang of ['en', 'ta'] as const) {
      await t.db.update(customers).set({ preferredLanguage: lang }).where(eq(customers.id, w.customerId));
      const p = await prepared();
      const booked = bookedGoldLoan(await checkPayout(t.db, w.acc2.actor, { payoutId: p.payoutId, expectedVersion: p.payout.version }));
      const [loan] = await t.db.select({ tpl: loans.agreementTemplateId }).from(loans).where(eq(loans.id, booked.loanId));
      expect(loan!.tpl).toBe(final.id);
    }
  });
  it('decision Q4: with no FINAL agreement (customer’s language or English) booking is refused; nothing is booked', async () => {
    const own = await createTestDb();
    try {
      const w2 = await setupPayoutWorld(own.db);
      // setupPayoutWorld published an English FINAL; take it away again (test-only, past the append-only guard) so only the
      // seeded DRAFT versions remain.
      const r = await goldLoanAtPayout(own.db, w2);
      const { payoutId } = await preparePayout(own.db, w2.acc1.actor, { ...cash(r.requestId, r.version), sourceAccountId: w2.cashAccountId });
      const p = (await own.db.select().from(payouts).where(eq(payouts.id, payoutId)))[0]!;
      await own.db.execute(sql`ALTER TABLE document_template_versions DISABLE TRIGGER USER`);
      await own.db.execute(sql`DELETE FROM document_template_versions WHERE is_draft = false AND id NOT IN (SELECT agreement_template_id FROM loans WHERE agreement_template_id IS NOT NULL)`);
      await own.db.execute(sql`ALTER TABLE document_template_versions ENABLE TRIGGER USER`);
      await expect(checkPayout(own.db, w2.acc2.actor, { payoutId, expectedVersion: p.version })).rejects.toThrow('The MD must publish a final loan agreement first, with the customer name, loan number, amount, jewel list and scheme terms.');
      expect(await own.db.select().from(loans)).toEqual([]);
      // Re-check N-3: and no payout is prepared meanwhile (no money leaves for a loan that cannot be booked).
      const r2 = await goldLoanAtPayout(own.db, w2);
      await expect(preparePayout(own.db, w2.acc1.actor, { ...cash(r2.requestId, r2.version), sourceAccountId: w2.cashAccountId }))
        .rejects.toThrow('The MD must publish a final loan agreement first, with the customer name, loan number, amount, jewel list and scheme terms.');
      expect(await own.db.select().from(payouts).where(eq(payouts.requestId, r2.requestId))).toEqual([]);
    } finally {
      await own.drop();
    }
  });
  it('decision Q5: a UPI payout goes only to the customer’s own saved UPI id; a replaced id is refused at the check', async () => {
    const r = await goldLoanAtPayout(t.db, w, { amountPaise: 3_000_000n });
    const upiPrepare = (over: Record<string, unknown>) => preparePayout(t.db, w.acc1.actor, {
      ...cash(r.requestId, r.version), mode: 'UPI', reference: `UPI${Math.floor(Math.random() * 1e8)}`, sourceAccountId: w.bankAccountId, ...over,
    });
    // A typed UPI id is not accepted any more; a bank account or another customer's UPI id is refused.
    await expect(upiPrepare({ beneficiaryUpi: 'someone@okaxis' })).rejects.toBeInstanceOf(ValidationError);
    await expect(upiPrepare({ beneficiaryUpiSecretId: w.bankSecretId })).rejects.toThrow(/current UPI id of this customer/);
    const [other] = await t.db.execute<{ id: string }>(sql`INSERT INTO customers (cid, branch_id, full_name, name_normalised)
      VALUES (${`CID9${Math.floor(Math.random() * 1e7)}`}, ${w.branchId}, 'Other', 'other') RETURNING id`).then((x) => x.rows);
    const [othersUpi] = await t.db.insert(kycSecrets).values({ customerId: other!.id, kind: 'UPI_ID', ciphertext: 'v2.o', last4: 'ther', upiHandle: 'ybl', lookupHash: '1'.repeat(64) }).returning();
    await expect(upiPrepare({ beneficiaryUpiSecretId: othersUpi!.id })).rejects.toThrow(/current UPI id of this customer/);
    const [mine] = await t.db.insert(kycSecrets).values({ customerId: w.customerId, kind: 'UPI_ID', ciphertext: 'v2.m', last4: '3210', upiHandle: 'ybl', lookupHash: '2'.repeat(64) }).returning();
    await upiPrepare({ beneficiaryUpiSecretId: mine!.id, proofDocumentId: await proofDoc(r.requestId) });
    const p = await payoutOf(r.requestId);
    expect(p.beneficiaryUpiSecretId).toBe(mine!.id);
    // The prepare queue offers the saved ids masked; the check panel shows the chosen one masked.
    expect((await listPayoutsToCheck(t.db, w.acc2.actor)).find((x) => x.id === p.id)!.beneficiaryUpi).toBe('••3210@ybl');
    // The UPI id is replaced after prepare: the check refuses; nothing is booked.
    await t.db.update(kycSecrets).set({ supersededAt: new Date() }).where(eq(kycSecrets.id, mine!.id));
    const before = await tableCounts();
    await expect(checkPayout(t.db, w.acc2.actor, { payoutId: p.id, expectedVersion: p.version })).rejects.toThrow(/UPI id changed after this payout was prepared/);
    expect(await tableCounts()).toEqual(before);
  });
  it('a stale screen is refused', async () => {
    const p = await prepared();
    await expect(checkPayout(t.db, w.acc2.actor, { payoutId: p.payoutId, expectedVersion: p.payout.version + 1 })).rejects.toBeInstanceOf(StaleEditError);
  });
});

describe('I-1 two-person rule on the payment proof (the checker never supplies the evidence they check)', () => {
  const upi = (requestId: string, version: number, over: Record<string, unknown> = {}) => ({
    ...cash(requestId, version), mode: 'UPI', reference: `UPI${Math.floor(Math.random() * 1e8)}`, sourceAccountId: w.bankAccountId, beneficiaryUpiSecretId: w.upiSecretId, ...over,
  });
  it('only the preparer attaches or replaces the proof; the checker cannot attach a proof and then check', async () => {
    const r = await goldLoanAtPayout(t.db, w, { amountPaise: 5_000_000n });
    await preparePayout(t.db, w.acc1.actor, upi(r.requestId, r.version));
    const p = await payoutOf(r.requestId);
    // The checker uploads a screenshot of their own choosing and tries to attach it: refused (service).
    const checkersProof = await proofDoc(r.requestId, w.customerId, w.acc2.id);
    await expect(attachPayoutProof(t.db, w.acc2.actor, { payoutId: p.id, expectedVersion: p.version, proofDocumentId: checkersProof }))
      .rejects.toBeInstanceOf(ForbiddenError);
    // Another Accounts person (not the preparer) cannot replace it either.
    const acc3 = await makeStaff(t.db, { roles: ['ACCOUNTS'] });
    await expect(attachPayoutProof(t.db, acc3.actor, { payoutId: p.id, expectedVersion: p.version, proofDocumentId: await proofDoc(r.requestId, w.customerId, acc3.id) }))
      .rejects.toBeInstanceOf(ForbiddenError);
    // The preparer cannot attach a proof someone else uploaded (the evidence is the preparer's own).
    await expect(attachPayoutProof(t.db, w.acc1.actor, { payoutId: p.id, expectedVersion: p.version, proofDocumentId: checkersProof }))
      .rejects.toBeInstanceOf(ValidationError);
    // DB backstop: the proof on a payout is always one the preparer uploaded.
    await expect(t.db.update(payouts).set({ proofDocumentId: checkersProof }).where(eq(payouts.id, p.id))).rejects.toSatisfy(isRaisedException);
    expect((await payoutOf(r.requestId)).proofDocumentId).toBeNull();
    // The preparer attaches their own proof; the other person checks.
    await attachPayoutProof(t.db, w.acc1.actor, { payoutId: p.id, expectedVersion: p.version, proofDocumentId: await proofDoc(r.requestId) });
    const q = await payoutOf(r.requestId);
    await checkPayout(t.db, w.acc2.actor, { payoutId: q.id, expectedVersion: q.version });
  });
  it('preparePayout refuses a proof uploaded by someone else', async () => {
    const r = await goldLoanAtPayout(t.db, w, { amountPaise: 5_000_000n });
    await expect(preparePayout(t.db, w.acc1.actor, upi(r.requestId, r.version, { proofDocumentId: await proofDoc(r.requestId, w.customerId, w.acc2.id) })))
      .rejects.toBeInstanceOf(ValidationError);
    expect(await t.db.select().from(payouts).where(eq(payouts.requestId, r.requestId))).toEqual([]);
  });
  it('checkPayout refuses when the checker uploaded the proof (service), and the DB refuses PAID in that case', async () => {
    const r = await goldLoanAtPayout(t.db, w, { amountPaise: 5_000_000n });
    await preparePayout(t.db, w.acc1.actor, upi(r.requestId, r.version, { proofDocumentId: await proofDoc(r.requestId) }));
    const p = await payoutOf(r.requestId);
    // Simulate a proof whose uploader is the checker (e.g. data written before this rule).
    await t.db.update(documents).set({ uploadedBy: w.acc2.id }).where(eq(documents.id, p.proofDocumentId!));
    const before = await tableCounts();
    await expect(checkPayout(t.db, w.acc2.actor, { payoutId: p.id, expectedVersion: p.version })).rejects.toBeInstanceOf(TwoPersonViolation);
    expect(await tableCounts()).toEqual(before);
    // Even with the service bypassed, the database refuses to mark it PAID by the uploader of its proof.
    const [txn] = await t.db.select({ id: ledgerTransactions.id }).from(ledgerTransactions).limit(1);
    await expect(t.db.update(payouts).set({ status: 'PAID', checkedBy: w.acc2.id, checkedAt: new Date(), ledgerTransactionId: txn!.id })
      .where(eq(payouts.id, p.id))).rejects.toSatisfy(isRaisedException);
  });
  it('M-3: the same UTR / UPI reference or the same proof file never evidences two live payouts', async () => {
    const a = await goldLoanAtPayout(t.db, w, { amountPaise: 5_000_000n });
    const hash = randomHex();
    await preparePayout(t.db, w.acc1.actor, upi(a.requestId, a.version, { reference: 'UTRSAME01', proofDocumentId: await proofDoc(a.requestId, w.customerId, w.acc1.id, hash) }));
    const b = await goldLoanAtPayout(t.db, w, { amountPaise: 5_000_000n });
    const e = await preparePayout(t.db, w.acc1.actor, upi(b.requestId, b.version, { reference: 'utrsame01' })).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ValidationError);
    expect(Object.keys((e as ValidationError).fieldErrors)).toEqual(['reference']);
    // The same screenshot re-uploaded for another request (same content hash) is refused too.
    await expect(preparePayout(t.db, w.acc1.actor, upi(b.requestId, b.version, { proofDocumentId: await proofDoc(b.requestId, w.customerId, w.acc1.id, hash) })))
      .rejects.toThrow(/already attached to another payout/);
    await preparePayout(t.db, w.acc1.actor, upi(b.requestId, b.version, { proofDocumentId: await proofDoc(b.requestId) }));
  });
  it('a proof upload while the payout waits for its check is the preparer’s only', async () => {
    const s3 = { send: vi.fn(async () => ({})) } as unknown as Parameters<typeof uploadPayoutProof>[1];
    const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
    const r = await goldLoanAtPayout(t.db, w, { amountPaise: 5_000_000n });
    await preparePayout(t.db, w.acc1.actor, upi(r.requestId, r.version));
    await expect(uploadPayoutProof(t.db, s3, w.acc2.actor, { requestId: r.requestId, file: { bytes: PNG, mime: 'image/png' } })).rejects.toBeInstanceOf(ForbiddenError);
    const { documentId } = await uploadPayoutProof(t.db, s3, w.acc1.actor, { requestId: r.requestId, file: { bytes: PNG, mime: 'image/png' } });
    expect(documentId).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe('bookGoldLoan refusals (inside the check)', () => {
  it('a gold rate superseded on the same date is stale; nothing is booked', async () => {
    const db2 = await createTestDb();
    try {
      const w2 = await setupPayoutWorld(db2.db);
      const r = await goldLoanAtPayout(db2.db, w2);
      await preparePayout(db2.db, w2.acc1.actor, { requestId: r.requestId, expectedVersion: r.version, purpose: 'LOAN_DISBURSAL', mode: 'CASH', sourceAccountId: w2.cashAccountId });
      const [p] = await db2.db.select().from(payouts).where(eq(payouts.requestId, r.requestId));
      await db2.db.insert(goldRates).values({
        rateDate: RATE_DATE, purity: 916, ratePaisePerGram: 710_000n, status: 'APPROVED', proposedBy: w2.acc1.id, decidedBy: w2.md.id,
        decidedAt: new Date(Date.now() + 60_000),
      });
      await expect(checkPayout(db2.db, w2.acc2.actor, { payoutId: p!.id, expectedVersion: p!.version })).rejects.toThrow(/no longer the approved rate/);
      expect(await db2.db.select().from(loans)).toEqual([]);
      expect(await db2.db.select().from(ledgerTransactions)).toEqual([]);
    } finally {
      await db2.drop();
    }
  });
  it('an appraisal rate older than appraisal.maxRateAgeDays is refused', async () => {
    const old = addDays(todayIST(), -5);
    const [rate] = await t.db.insert(goldRates).values({
      rateDate: old, purity: 916, ratePaisePerGram: 690_000n, status: 'APPROVED', proposedBy: w.acc1.id, decidedBy: w.md.id, decidedAt: new Date(),
    }).returning();
    const p = await prepared({ rateDate: old, rateId: rate!.id });
    await expect(checkPayout(t.db, w.acc2.actor, { payoutId: p.payoutId, expectedVersion: p.payout.version })).rejects.toThrow(/more than 3 day/);
  });
  it('booking is refused until an MD sets appraisal.maxRateAgeDays (required, no default)', async () => {
    const db2 = await createTestDb();
    try {
      const w2 = await setupPayoutWorld(db2.db, { maxRateAgeDays: null });
      const r = await goldLoanAtPayout(db2.db, w2);
      await preparePayout(db2.db, w2.acc1.actor, { requestId: r.requestId, expectedVersion: r.version, purpose: 'LOAN_DISBURSAL', mode: 'CASH', sourceAccountId: w2.cashAccountId });
      const [p] = await db2.db.select().from(payouts).where(eq(payouts.requestId, r.requestId));
      await expect(checkPayout(db2.db, w2.acc2.actor, { payoutId: p!.id, expectedVersion: p!.version })).rejects.toBeInstanceOf(SettingNotSetError);
    } finally {
      await db2.drop();
    }
  });
  it('a scheme version that is not bookable (v1, upgraded with assumed rules) is refused', async () => {
    const r = await goldLoanAtPayout(t.db, w);
    const [s] = await t.db.execute<{ id: string }>(sql`INSERT INTO schemes (code, name, concern_id, loan_type) VALUES ('OLDV1', 'Old', ${w.concernId}, 'GOLD') RETURNING id`).then((x) => x.rows);
    await t.db.insert(schemeVersions).values({ schemeId: s!.id, version: 1, config: { ratePerMonthBps: 200, dayCount: 'DAYS_30', partMonth: 'ROUND_UP', minimumDays: 15, graceDays: 0, penalRateBps: 0, penalOn: 'OUTSTANDING_PRINCIPAL', rounding: 'PAISA', tenureMonths: 12, loanPerGramPaise: { '916': '500000' }, maxLtvBps: 7500 } });
    const req = await requestOf(r.requestId);
    await t.db.update(requests).set({ data: { ...(req.data as object), schemeId: s!.id, schemeVersion: 1 } }).where(eq(requests.id, r.requestId));
    await preparePayout(t.db, w.acc1.actor, cash(r.requestId, r.version));
    const p = await payoutOf(r.requestId);
    await expect(checkPayout(t.db, w.acc2.actor, { payoutId: p.id, expectedVersion: p.version })).rejects.toBeInstanceOf(ValidationError);
  });
  it('AM-15 (H): a request approved under a version now missing the I-2 rule is refused at the check with the plain counter message', async () => {
    const r = await goldLoanAtPayout(t.db, w);
    const missing = await insertTestScheme(t.db, w.concernId, {
      ...TEST_SCHEME_CONFIG_V2_MMGC, partMonthAsFull: { thresholdDays: 1 }, partMonthCharge: 'ONE_MONTH_AT_MONTHLY_RATE', partMonthAppliesOn: 'ANY_SETTLEMENT', partMonthAfterByDays: null,
    });
    const req = await requestOf(r.requestId);
    await t.db.update(requests).set({ data: { ...(req.data as object), schemeId: missing.schemeId, schemeVersion: missing.schemeVersion } }).where(eq(requests.id, r.requestId));
    await preparePayout(t.db, w.acc1.actor, cash(r.requestId, r.version));
    const p = await payoutOf(r.requestId);
    await expect(checkPayout(t.db, w.acc2.actor, { payoutId: p.id, expectedVersion: p.version })).rejects.toThrow(SCHEME_RULE_MISSING_AT_PAYOUT);
  });
  it('a sub-head already used by an imported loan is skipped', async () => {
    const [series] = await t.db.select().from(settings).where(eq(settings.key, 'loan.series')).orderBy(desc(settings.version));
    expect(series).toBeTruthy();
    const next = Number((await t.db.execute<{ n: string }>(sql`SELECT next_value AS n FROM counters WHERE name = 'loan.series:GRC:GOLD'`)).rows[0]!.n);
    const taken = `GRC${String(next).padStart(4, '0')}`;
    const [batch] = await t.db.execute<{ id: string }>(sql`INSERT INTO import_batches (file_name, file_sha256, s3_key, mime, size_bytes, uploaded_by)
      VALUES ('a.xlsx', ${'b'.repeat(64)}, 'imports/a', 'x', 1, ${w.md.id}) RETURNING id`).then((x) => x.rows);
    await t.db.insert(loans).values({ customerId: w.customerId, concernId: w.concernId, type: 'GOLD', subHead: taken, principalPaise: 1n, source: 'IMPORT', importBatchId: batch!.id });
    const p = await prepared();
    const booked = bookedGoldLoan(await checkPayout(t.db, w.acc2.actor, { payoutId: p.payoutId, expectedVersion: p.payout.version }));
    expect(booked.subHead).toBe(`GRC${String(next + 1).padStart(4, '0')}`);
  });
});

describe('cancelPayout', () => {
  it('cancels a prepared payout with a reason; the request goes back to the prepare step', async () => {
    const p = await prepared();
    await expect(cancelPayout(t.db, w.acc1.actor, { payoutId: p.payoutId, expectedVersion: p.payout.version, reason: 'x' })).rejects.toBeInstanceOf(ValidationError);
    await cancelPayout(t.db, w.acc2.actor, { payoutId: p.payoutId, expectedVersion: p.payout.version, reason: 'Wrong account chosen' });
    expect(await payoutOf(p.requestId)).toMatchObject({ status: 'CANCELLED', cancelledBy: w.acc2.id, cancelReason: 'Wrong account chosen' });
    const req = await requestOf(p.requestId);
    expect(req).toMatchObject({ status: 'PENDING', currentStep: 'PAYOUT_PREPARE', assigneeRole: 'ACCOUNTS' });
    const [h] = await t.db.select().from(requestHistory).where(eq(requestHistory.requestId, p.requestId)).orderBy(desc(requestHistory.seq));
    expect(h).toMatchObject({ action: 'REASSIGNED', fromStep: 'PAYOUT_CHECK', toStep: 'PAYOUT_PREPARE' });
    await expect(cancelPayout(t.db, w.acc2.actor, { payoutId: p.payoutId, expectedVersion: p.payout.version + 1, reason: 'Again please' })).rejects.toBeInstanceOf(ConflictError);
  });
  it('D-1: a cancelled payout sends the request to a new round at the prepare step; it is prepared and checked again there', async () => {
    const p = await prepared();
    // An OH approved in round 1 (the approval steps' round).
    await t.db.insert(approvals).values({ requestId: p.requestId, round: 1, stepCode: 'OH_APPROVAL', stepKind: 'APPROVE', decision: 'APPROVED', decidedBy: w.oh.id, raiserStaffId: w.ops.id });
    await cancelPayout(t.db, w.acc2.actor, { payoutId: p.payoutId, expectedVersion: p.payout.version, reason: 'Wrong account chosen' });
    const req = await requestOf(p.requestId);
    expect(req).toMatchObject({ status: 'PENDING', round: 2, currentStep: 'PAYOUT_PREPARE' });
    const { payoutId } = await preparePayout(t.db, w.acc1.actor, cash(p.requestId, req.version));
    const again = await payoutOf(p.requestId);
    expect(again).toMatchObject({ id: payoutId, status: 'PREPARED', requestRound: 2 });
    // Whoever approved in the earlier round still may not check the payout (separation of duties across the new round).
    await expect(checkPayout(t.db, w.oh.actor, { payoutId, expectedVersion: again.version })).rejects.toBeInstanceOf(TwoPersonViolation);
    const booked = bookedGoldLoan(await checkPayout(t.db, w.acc2.actor, { payoutId, expectedVersion: again.version }));
    expect(booked.loanId).toBeTruthy();
    const aps = await t.db.select().from(approvals).where(eq(approvals.requestId, p.requestId)).orderBy(approvals.decidedAt);
    expect(aps.map((a) => [a.round, a.stepCode])).toEqual([[1, 'PAYOUT_PREPARE'], [1, 'OH_APPROVAL'], [2, 'PAYOUT_PREPARE'], [2, 'PAYOUT_CHECK']]);
  });
  it('a paid payout cannot be cancelled; Operations cannot cancel', async () => {
    const p = await prepared();
    await expect(cancelPayout(t.db, w.ops.actor, { payoutId: p.payoutId, expectedVersion: p.payout.version, reason: 'Nope nope' })).rejects.toBeInstanceOf(ForbiddenError);
    await checkPayout(t.db, w.acc2.actor, { payoutId: p.payoutId, expectedVersion: p.payout.version });
    await expect(cancelPayout(t.db, w.acc1.actor, { payoutId: p.payoutId, expectedVersion: p.payout.version + 1, reason: 'Too late' })).rejects.toBeInstanceOf(ConflictError);
  });
});

describe('queues and proof files', () => {
  it('lists requests to prepare (with bank accounts, last 4 only) and payouts to check', async () => {
    const r = await goldLoanAtPayout(t.db, w);
    const toPrepare = await listPayoutsToPrepare(t.db, w.acc1.actor);
    const row = toPrepare.find((x) => x.requestId === r.requestId)!;
    expect(row).toMatchObject({ ref: r.ref, amountPaise: 1_500_000n, raisedBy: w.ops.id });
    expect(row.bankAccounts).toEqual([{ id: w.bankSecretId, bankName: null, last4: '4321', ifsc: null }]);
    expect(row.upiIds).toEqual([{ id: w.upiSecretId, masked: '••umar@okaxis' }]); // decision Q5: saved ids only, masked
    expect(row.sourceAccounts.map((a) => a.code)).toEqual(expect.arrayContaining(['CASH:HO', 'BANK:MAIN']));
    await preparePayout(t.db, w.acc1.actor, cash(r.requestId, r.version));
    expect((await listPayoutsToPrepare(t.db, w.acc1.actor)).find((x) => x.requestId === r.requestId)).toBeUndefined();
    const toCheck = await listPayoutsToCheck(t.db, w.acc2.actor);
    expect(toCheck.find((x) => x.requestId === r.requestId)).toMatchObject({ preparedBy: w.acc1.id, preparedByName: 'Accounts One', sourceAccount: { code: 'CASH:HO' } });
    expect((await listPayouts(t.db, w.acc2.actor, { status: 'PREPARED' })).some((x) => x.requestId === r.requestId)).toBe(true);
    await expect(listPayouts(t.db, w.ops.actor, {})).rejects.toBeInstanceOf(ForbiddenError);
  });
  it('page reads create nothing; the branch cash account is created when a payout is prepared', async () => {
    const [b] = await t.db.execute<{ id: string }>(sql`INSERT INTO branches (code, name) VALUES ('B9', 'Branch 9') RETURNING id`).then((x) => x.rows);
    const r = await goldLoanAtPayout(t.db, w);
    await t.db.execute(sql`UPDATE requests SET branch_id = ${b!.id} WHERE id = ${r.requestId}`);
    const row = (await listPayoutsToPrepare(t.db, w.acc1.actor)).find((x) => x.requestId === r.requestId)!;
    expect(row.sourceAccounts.filter((a) => a.kind === 'CASH')).toEqual([]);
    expect(await t.db.select().from(ledgerAccounts).where(eq(ledgerAccounts.code, 'CASH:B9'))).toEqual([]);
    await expect(ensurePayoutCashAccount(t.db, w.ops.actor, r.requestId)).rejects.toBeInstanceOf(ForbiddenError);
    const { id } = await ensurePayoutCashAccount(t.db, w.acc1.actor, r.requestId);
    expect((await t.db.select().from(ledgerAccounts).where(eq(ledgerAccounts.id, id)))[0]).toMatchObject({ code: 'CASH:B9', kind: 'CASH', branchId: b!.id });
  });
  it('uploads a proof to the vault (type taken from the file itself, linked to its request) and serves it back to the checker', async () => {
    process.env.S3_BUCKET_FILES ??= 'test-files';
    const stored = new Map<string, Uint8Array>();
    let failPut = false;
    const s3 = {
      send: vi.fn(async (cmd: { constructor: { name: string }; input: { Key: string; Body?: Uint8Array } }) => {
        if (cmd.constructor.name === 'PutObjectCommand') {
          if (failPut) throw new Error('S3 down');
          stored.set(cmd.input.Key, cmd.input.Body!);
          return {};
        }
        return { Body: { transformToByteArray: async () => stored.get(cmd.input.Key)! } };
      }),
    } as unknown as Parameters<typeof uploadPayoutProof>[1];
    const PNG = new Uint8Array(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'));
    const r = await goldLoanAtPayout(t.db, w);
    await expect(uploadPayoutProof(t.db, s3, w.acc1.actor, { requestId: r.requestId, file: { bytes: new Uint8Array([1]), mime: 'text/plain' } })).rejects.toBeInstanceOf(ValidationError);
    // Bytes that are not an image or PDF are refused whatever the browser claimed.
    await expect(uploadPayoutProof(t.db, s3, w.acc1.actor, { requestId: r.requestId, file: { bytes: new Uint8Array([1, 2, 3]), mime: 'image/png' } })).rejects.toBeInstanceOf(ValidationError);
    const { documentId } = await uploadPayoutProof(t.db, s3, w.acc1.actor, { requestId: r.requestId, file: { bytes: PNG, mime: 'image/jpeg', name: 'utr.jpg' } });
    const [doc] = await t.db.select().from(documents).where(eq(documents.id, documentId));
    expect(doc).toMatchObject({ type: 'PAYMENT_PROOF', category: 'PAYMENT', customerId: w.customerId, mime: 'image/png', sizeBytes: PNG.byteLength });
    expect(doc!.s3Key).toBe(`vault/customers/${w.customerId}/payout-proofs/${r.requestId}/${documentId}.png`);
    await preparePayout(t.db, w.acc1.actor, {
      ...cash(r.requestId, r.version), mode: 'BANK', reference: 'UTR777777', sourceAccountId: w.bankAccountId, beneficiaryKycSecretId: w.bankSecretId, proofDocumentId: documentId,
    });
    const p = await payoutOf(r.requestId);
    const file = await getPayoutProofFile(t.db, s3, w.acc2.actor, p.id);
    expect([...file.bytes]).toEqual([...PNG]);
    await expect(getPayoutProofFile(t.db, s3, w.ops.actor, p.id)).rejects.toBeInstanceOf(ForbiddenError);
    // The proof shows the customer's account number (a restricted image): Accounts open it only for the payout they act
    // on — while it waits for its check — and every view is audited (Stage 2 re-check: a free view needs a per-item bound).
    const views = await t.db.select().from(auditLog).where(and(eq(auditLog.action, 'payout.proof_viewed'), eq(auditLog.entityId, p.id)));
    expect(views).toEqual([expect.objectContaining({ actorStaffId: w.acc2.id })]);
    // A storage failure leaves no document row behind.
    failPut = true;
    const before = (await t.db.select().from(documents).where(eq(documents.customerId, w.customerId))).length;
    await expect(uploadPayoutProof(t.db, s3, w.acc1.actor, { requestId: r.requestId, file: { bytes: PNG, mime: 'image/png' } })).rejects.toThrow('S3 down');
    expect((await t.db.select().from(documents).where(eq(documents.customerId, w.customerId))).length).toBe(before);
    await t.db.update(payouts).set({ status: 'CANCELLED', cancelledBy: w.acc2.id, cancelledAt: new Date(), cancelReason: 'test' }).where(eq(payouts.id, p.id));
    await expect(getPayoutProofFile(t.db, s3, w.acc2.actor, p.id)).rejects.toBeInstanceOf(NotFoundError);
  });
  it('D-4: optional whole-lot photos taken at the counter become the lot’s reference photos; only this payout’s own uploads', async () => {
    const puts: string[] = [];
    const s3 = { send: vi.fn(async (cmd: { input?: { Key?: string } }) => { if (cmd.input?.Key) puts.push(cmd.input.Key); return {}; }) } as unknown as Parameters<typeof uploadPayoutLotPhoto>[1];
    const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 10, 0, 0, 0, 10, 8, 6, 0, 0, 0, 0, 0, 0, 0]);
    const p = await prepared();
    // Only the payout's checkers upload; a PDF or non-image is refused.
    await expect(uploadPayoutLotPhoto(t.db, s3, w.ops.actor, { payoutId: p.payoutId, file: { bytes: PNG, mime: 'image/png' } })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(uploadPayoutLotPhoto(t.db, s3, w.acc1.actor, { payoutId: p.payoutId, file: { bytes: PNG, mime: 'image/png' } })).rejects.toBeInstanceOf(TwoPersonViolation); // the preparer
    await expect(uploadPayoutLotPhoto(t.db, s3, w.acc2.actor, { payoutId: p.payoutId, file: { bytes: new Uint8Array([1, 2, 3]), mime: 'image/png' } })).rejects.toBeInstanceOf(ValidationError);
    const { key } = await uploadPayoutLotPhoto(t.db, s3, w.acc2.actor, { payoutId: p.payoutId, file: { bytes: PNG, mime: 'image/png' } });
    expect(key).toMatch(new RegExp(`^vault/payouts/${p.payoutId}/lot/[0-9a-f-]{36}\\.png$`));
    expect(puts).toEqual([key]);
    // A key that is not this payout's lot upload is refused at the check; nothing is booked.
    await expect(checkPayout(t.db, w.acc2.actor, { payoutId: p.payoutId, expectedVersion: p.payout.version, referencePhotoKeys: ['vault/appraisals/x/1.jpg'] }))
      .rejects.toBeInstanceOf(ValidationError);
    // Security m2: the prefix alone is not enough (path tricks, other names, other extensions).
    for (const bad of [`vault/payouts/${p.payoutId}/lot/../../customers/${w.customerId}/x.png`, `vault/payouts/${p.payoutId}/lot/a.png`,
      `vault/payouts/${p.payoutId}/lot/${crypto.randomUUID()}.pdf`, `${key}x`]) {
      await expect(checkPayout(t.db, w.acc2.actor, { payoutId: p.payoutId, expectedVersion: p.payout.version, referencePhotoKeys: [bad] }))
        .rejects.toBeInstanceOf(ValidationError);
    }
    const booked = bookedGoldLoan(await checkPayout(t.db, w.acc2.actor, { payoutId: p.payoutId, expectedVersion: p.payout.version, referencePhotoKeys: [key] }));
    const [lot] = await t.db.select().from(goldLots).where(eq(goldLots.id, booked.goldLotId));
    expect(lot!.referencePhotoKeys).toEqual([key]);
  });
  it('security m3: a photo proof is stored without its camera metadata (GPS); the hash and size are of the stored file', async () => {
    const puts = new Map<string, Uint8Array>();
    const s3 = { send: vi.fn(async (cmd: { input: { Key: string; Body?: Uint8Array } }) => { if (cmd.input.Body) puts.set(cmd.input.Key, cmd.input.Body); return {}; }) } as unknown as Parameters<typeof uploadPayoutProof>[1];
    const exif = [...Buffer.from('Exif\0\0GPS-LAT-11.0168-LON-76.9558')];
    const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 0x00, exif.length + 2, ...exif, 0xff, 0xda, 0x00, 0x02, 0x11, 0x22, 0xff, 0xd9]);
    const r = await goldLoanAtPayout(t.db, w);
    const { documentId } = await uploadPayoutProof(t.db, s3, w.acc1.actor, { requestId: r.requestId, file: { bytes: JPEG, mime: 'image/jpeg' } });
    const [doc] = await t.db.select().from(documents).where(eq(documents.id, documentId));
    const stored = puts.get(doc!.s3Key)!;
    expect(Buffer.from(stored).includes('GPS-LAT')).toBe(false);
    expect(stored.byteLength).toBeLessThan(JPEG.byteLength);
    expect(doc!.sizeBytes).toBe(stored.byteLength);
    expect(doc!.sha256).toBe(createHash('sha256').update(stored).digest('hex'));
  });
  it('M-5 / security m12: an object whose row never committed (the caller’s transaction failed) is removed; a committed one is kept', async () => {
    const deleted: string[] = [];
    const s3 = { send: vi.fn(async (cmd: { constructor: { name: string }; input: { Delete?: { Objects: { Key: string }[] } } }) => {
      if (cmd.constructor.name === 'DeleteObjectsCommand') deleted.push(...cmd.input.Delete!.Objects.map((o) => o.Key));
      return {};
    }) } as unknown as Parameters<typeof uploadPayoutProof>[1];
    const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
    const r = await goldLoanAtPayout(t.db, w);
    let key: string | undefined;
    await expect(t.db.transaction(async (tx) => {
      await uploadPayoutProof(tx, s3, w.acc1.actor, { requestId: r.requestId, file: { bytes: PNG, mime: 'image/png' } }, { onStored: (k) => { key = k; } });
      throw new Error('commit failed');
    })).rejects.toThrow('commit failed');
    expect(key).toBeDefined();
    await discardUncommittedProof(t.db, s3, key!);
    expect(deleted).toEqual([key]);
    let kept: string | undefined;
    await uploadPayoutProof(t.db, s3, w.acc1.actor, { requestId: r.requestId, file: { bytes: PNG, mime: 'image/png' } }, { onStored: (k) => { kept = k; } });
    await discardUncommittedProof(t.db, s3, kept!);
    expect(deleted).toEqual([key]);
  });
  it('refuses a proof upload for a request that is not waiting for its payout', async () => {
    const s3 = { send: vi.fn(async () => ({})) } as unknown as Parameters<typeof uploadPayoutProof>[1];
    const r = await goldLoanAtPayout(t.db, w);
    await t.db.update(requests).set({ currentStep: 'OH_APPROVAL', assigneeRole: 'OH' }).where(eq(requests.id, r.requestId));
    const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    await expect(uploadPayoutProof(t.db, s3, w.acc1.actor, { requestId: r.requestId, file: { bytes: PNG, mime: 'image/png' } })).rejects.toBeInstanceOf(ConflictError);
  });

});

// Stage 8 · A: payments.checkerThresholds — strictly above the amount only the Accounts Head checks; at the amount anyone
// else may; the unchecked-payout watch raises Accounts at 1 h and the OH at 2 h, and both close when the payout is checked.
describe('Stage 8 · A — Accounts Head threshold and the unchecked watch', () => {
  it('= limit any second person; +1 paisa only the Accounts Head; watch items open and close', async () => {
    const { actionItems, staff: staffT } = await import('@mmgc/db');
    const { runPayoutUncheckedWatch } = await import('./payout-thresholds');
    const atLimit = await prepared();
    const above = await prepared();
    await updateSetting(t.db, w.md.actor, 'payments.checkerThresholds', { headChecksAbovePaise: atLimit.payout!.amountPaise.toString() });
    // Exactly at the limit: not above — acc2 (not the head) checks.
    bookedGoldLoan(await checkPayout(t.db, w.acc2.actor, { payoutId: atLimit.payoutId, expectedVersion: atLimit.payout!.version }));
    await updateSetting(t.db, w.md.actor, 'payments.checkerThresholds', { headChecksAbovePaise: (above.payout!.amountPaise - 1n).toString() });
    const later = await runPayoutUncheckedWatch(t.db, new Date(Date.now() + 3 * 3600_000));
    expect(later).toMatchObject({ head: expect.any(Number), oh: expect.any(Number) });
    const key = (lvl: string) => `payout.unchecked:${lvl}:${above.payoutId}`;
    const open = async () => (await t.db.select().from(actionItems).where(eq(actionItems.kind, 'payout.unchecked'))).filter((i) => !i.doneAt && i.dedupeKey !== null && [key('head'), key('oh')].includes(i.dedupeKey)).length;
    expect(await open()).toBe(2);
    await expect(checkPayout(t.db, w.acc2.actor, { payoutId: above.payoutId, expectedVersion: above.payout!.version })).rejects.toThrow(/checked by the Accounts Head/);
    await t.db.update(staffT).set({ isDepartmentHead: true }).where(eq(staffT.id, w.acc2.id));
    bookedGoldLoan(await checkPayout(t.db, w.acc2.actor, { payoutId: above.payoutId, expectedVersion: above.payout!.version }));
    expect(await open()).toBe(0);
    await t.db.update(staffT).set({ isDepartmentHead: false }).where(eq(staffT.id, w.acc2.id));
  });
});
