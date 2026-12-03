// Stage 6 · E2 — recovery cases on a real database: nothing opens until the rules are set; only the role they name; the
// scope takes in the customer's other loans; steps in order, not too soon, notices with their delivery (the DB checks the
// order and the days too); the valuation before its step; the sale waits for E2b; a redeemed loan closes its case.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { actionItems, customerCreditEntries, eq, goldLots, loans, recoveryCases, recoverySales, sql } from '@mmgc/db';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { LTV_BAND_PRESETS, addDays, custodyPhotoS3Key, todayIST } from '@mmgc/domain';
import { proposeGoldRate } from '@mmgc/lending';
import { latestRevaluation, revalueNow } from './revaluation';
import { custodyConsistencyViolations, receiveHandover } from '@mmgc/custody';
import { bookedLoan, engineVsLedger, setupPaymentsWorld, trialBalanceZero, type PaymentsWorld } from '@mmgc/lending/testing/payments-world';
import { ConflictError, ForbiddenError, ValidationError, newDeviceId, updateSetting } from '@mmgc/platform';
import { makeStaff, type TestStaff } from '@mmgc/platform/testing';
import {
  approveRecoverySale, listRecoveryCases, recordRecoverySale, liveRecoveryCaseOf, openRecoveryCase, recordRecoveryStep, recordRecoveryValuation, recoveryCaseDetail, runRecoveryWatch,
} from './recovery';
import { handOverToBuyer } from './recovery-delivery';

let t: TestDb;
let w: PaymentsWorld;
let appraiser: TestStaff;
let a: string;
let b: string;
const day = (n: number) => addDays(todayIST(), n);
const s = (kind: string, minDaysAfterPrevious = 0) => ({ kind, name: null, minDaysAfterPrevious });

beforeAll(async () => {
  t = await createTestDb();
  w = await setupPaymentsWorld(t.db);
  appraiser = await makeStaff(t.db, { roles: ['APPRAISER'], name: 'Appraiser One' });
  ({ loanId: a } = await bookedLoan(t.db, w, { daysAgo: 400 }));
  ({ loanId: b } = await bookedLoan(t.db, w, { daysAgo: 300 }));
});
afterAll(async () => { await t.drop(); });

describe('recovery cases (PDF §10.1 step 8)', () => {
  it('refused until every recovery rule is set', async () => {
    await expect(openRecoveryCase(t.db, w.oh.actor, { loanId: a, reason: 'Unpaid a year' })).rejects.toThrow(/recovery\.process/);
    await updateSetting(t.db, w.md.actor, 'recovery.process', { steps: [s('FIRST_NOTICE'), s('FINAL_NOTICE', 15), s('VALUATION'), s('MD_APPROVAL'), s('SALE'), s('CLOSE')] });
    await updateSetting(t.db, w.md.actor, 'recovery.opening', { by: 'OH', scope: 'ALL_LOANS' });
    await updateSetting(t.db, w.md.actor, 'recovery.noticeDelivery', ['REGISTERED_POST_AD', 'WHATSAPP']);
    await updateSetting(t.db, w.md.actor, 'recovery.valuation', { valuers: 'BOTH', reservePriceBps: 9000 });
  });

  it('only the OH (per the rules) opens; ALL_LOANS takes in the customer\'s other gold loan', async () => {
    await expect(openRecoveryCase(t.db, w.md.actor, { loanId: a, reason: 'Unpaid a year' })).rejects.toBeInstanceOf(ForbiddenError);
    const r = await openRecoveryCase(t.db, w.oh.actor, { loanId: a, reason: 'Unpaid a year' });
    expect(r.cases.map((c) => [c.ref, c.loanId])).toEqual([['REC000001', a], ['REC000002', b]]);
    await expect(openRecoveryCase(t.db, w.oh.actor, { loanId: a, reason: 'Again please' })).rejects.toBeInstanceOf(ConflictError);
    expect((await liveRecoveryCaseOf(t.db, a))?.ref).toBe('REC000001');
    const it = (await t.db.select().from(actionItems).where(eq(actionItems.kind, 'collection.recoveryStep'))).filter((i) => !i.doneAt);
    expect(it).toHaveLength(2);
  });

  it('steps in order, with the delivery for a notice, not sooner than the process allows (and the DB agrees)', async () => {
    const [c] = (await listRecoveryCases(t.db, w.md.actor, { live: true })).filter((x) => x.loanId === a);
    await expect(recordRecoveryStep(t.db, w.oh.actor, { caseId: c!.id, kind: 'FIRST_NOTICE', doneOn: day(-20) })).rejects.toBeInstanceOf(ValidationError);
    await expect(recordRecoveryStep(t.db, w.oh.actor, { caseId: c!.id, kind: 'FIRST_NOTICE', doneOn: day(-20), delivery: 'SPEED_POST' })).rejects.toBeInstanceOf(ValidationError);
    await recordRecoveryStep(t.db, w.oh.actor, { caseId: c!.id, kind: 'FIRST_NOTICE', doneOn: day(-20), delivery: 'REGISTERED_POST_AD', reference: 'RA123456789IN' });
    await expect(recordRecoveryStep(t.db, w.oh.actor, { caseId: c!.id, kind: 'VALUATION', doneOn: day(-1) })).rejects.toBeInstanceOf(ConflictError);
    await expect(recordRecoveryStep(t.db, w.oh.actor, { caseId: c!.id, kind: 'FINAL_NOTICE', doneOn: day(-6), delivery: 'WHATSAPP' })).rejects.toThrow(/Not before/);
    await expect(t.db.execute(sql`INSERT INTO recovery_steps (case_id, seq, kind, done_on, recorded_by) VALUES (${c!.id}, 2, 'FINAL_NOTICE', ${day(-6)}, ${w.oh.id})`))
      .rejects.toMatchObject({ cause: { message: expect.stringMatching(/too soon/) } });
    await expect(t.db.execute(sql`INSERT INTO recovery_steps (case_id, seq, kind, done_on, recorded_by) VALUES (${c!.id}, 2, 'SALE', ${day(-1)}, ${w.oh.id})`))
      .rejects.toMatchObject({ cause: { message: expect.stringMatching(/order/) } });
    await recordRecoveryStep(t.db, w.oh.actor, { caseId: c!.id, kind: 'FINAL_NOTICE', doneOn: day(-5), delivery: 'WHATSAPP' });
    await expect(t.db.execute(sql`UPDATE recovery_steps SET done_on = done_on - 1 WHERE case_id = ${c!.id}`)).rejects.toThrow();
  });

  it('the valuation step needs both valuations (per the rules); the reserve price is 90 % of the lower one', async () => {
    const [c] = (await listRecoveryCases(t.db, w.md.actor, { live: true })).filter((x) => x.loanId === a);
    await expect(recordRecoveryStep(t.db, w.oh.actor, { caseId: c!.id, kind: 'VALUATION', doneOn: day(-1) })).rejects.toThrow(/valuation first/);
    await recordRecoveryValuation(t.db, w.oh.actor, { caseId: c!.id, valuerKind: 'APPRAISER', valuerStaffId: appraiser.id, valuePaise: '10000000', valuedOn: day(-2) });
    await expect(recordRecoveryValuation(t.db, w.oh.actor, { caseId: c!.id, valuerKind: 'INDEPENDENT', valuerName: '', valuePaise: '9500000', valuedOn: day(-2) })).rejects.toBeInstanceOf(ValidationError);
    await recordRecoveryValuation(t.db, w.oh.actor, { caseId: c!.id, valuerKind: 'INDEPENDENT', valuerName: 'S. Rajan, valuer', valuePaise: '9500000', valuedOn: day(-2) });
    await recordRecoveryStep(t.db, w.oh.actor, { caseId: c!.id, kind: 'VALUATION', doneOn: day(-1) });
    const d = await recoveryCaseDetail(t.db, w.md.actor, c!.id);
    expect(d).toMatchObject({ reservePaise: 8_550_000n, laterStep: false, next: { kind: 'MD_APPROVAL' } });
    expect(d!.steps.map((x) => x.kind)).toEqual(['FIRST_NOTICE', 'FINAL_NOTICE', 'VALUATION']);
    await expect(recordRecoveryStep(t.db, w.oh.actor, { caseId: c!.id, kind: 'MD_APPROVAL', doneOn: day(0) })).rejects.toThrow(/approving the sale/);
  });

  it('the sale needs both MDs (per the rules): one approval waits for the other; then the case waits at the sale', async () => {
    const [c] = (await listRecoveryCases(t.db, w.md.actor, { live: true })).filter((x) => x.loanId === a);
    await expect(approveRecoverySale(t.db, w.md.actor, { caseId: c!.id })).rejects.toThrow(/in Settings/);
    await updateSetting(t.db, w.md.actor, 'recovery.saleApproval', 'BOTH_MDS');
    await expect(approveRecoverySale(t.db, w.oh.actor, { caseId: c!.id })).rejects.toBeInstanceOf(ForbiddenError);
    expect(await approveRecoverySale(t.db, w.md.actor, { caseId: c!.id, note: 'Notices proved' })).toEqual({ approvals: 1, needed: 2, stepRecorded: false });
    await expect(approveRecoverySale(t.db, w.md.actor, { caseId: c!.id })).rejects.toThrow(/other MD/);
    const mdItems = (await t.db.select().from(actionItems).where(eq(actionItems.kind, 'collection.recoveryStep'))).filter((i) => i.entityId === c!.id && i.assigneeRole === 'MD');
    expect(mdItems).toHaveLength(1);
    expect(await approveRecoverySale(t.db, w.md2.actor, { caseId: c!.id })).toEqual({ approvals: 2, needed: 2, stepRecorded: true });
    const d = await recoveryCaseDetail(t.db, w.oh.actor, c!.id);
    expect(d).toMatchObject({ next: { kind: 'SALE' }, laterStep: true });
    expect(d!.saleApprovals.map((x) => x.name)).toEqual(['MD One', 'MD Two']);
  });

  it('the customer redeems the other loan: its case closes as REDEEMED and its step item with it', async () => {
    await t.db.execute(sql`ALTER TABLE loans DISABLE TRIGGER USER`);
    await t.db.execute(sql`UPDATE loans SET status = 'CLOSED' WHERE id = ${b}`);
    await t.db.execute(sql`ALTER TABLE loans ENABLE TRIGGER USER`);
    expect((await runRecoveryWatch(t.db)).redeemed).toBe(1);
    const [cb] = await t.db.select().from(recoveryCases).where(eq(recoveryCases.loanId, b));
    expect(cb!.status).toBe('REDEEMED');
    await expect(t.db.execute(sql`UPDATE recovery_cases SET reason = 'x' WHERE id = ${cb!.id}`)).rejects.toMatchObject({ cause: { message: expect.stringMatching(/does not change/) } });
    const open = (await t.db.select().from(actionItems).where(eq(actionItems.kind, 'collection.recoveryStep'))).filter((i) => !i.doneAt && i.entityId === cb!.id);
    expect(open).toHaveLength(0);
  });

  it('the sale: refused outside the rules; at ₹2,00,000 it closes the loan, holds the surplus as credit, the gold leaves the loan', async () => {
    const [c] = (await listRecoveryCases(t.db, w.md.actor, { live: true })).filter((x) => x.loanId === a);
    const base = { caseId: c!.id, method: 'AUCTION', buyerName: 'R. Jewellers', connectedBuyer: false, bidders: 3, pricePaise: '20000000', proceedsAccountId: w.bankAccountId };
    await expect(recordRecoverySale(t.db, w.oh.actor, base)).rejects.toThrow(/in Settings/);
    await updateSetting(t.db, w.md.actor, 'recovery.saleRules', { methods: ['AUCTION', 'OWN_STOCK'], minBidders: 3, connectedBuyers: 'NEVER' });
    await updateSetting(t.db, w.md.actor, 'recovery.proceedsOrder', 'PENAL_INTEREST_PRINCIPAL');
    await updateSetting(t.db, w.md.actor, 'recovery.afterSale', { surplusRefundDays: 7, shortfall: 'MD_DECIDES' });
    await expect(recordRecoverySale(t.db, w.oh.actor, { ...base, method: 'QUOTES' })).rejects.toThrow(/do not allow/);
    await expect(recordRecoverySale(t.db, w.oh.actor, { ...base, bidders: 2 })).rejects.toThrow(/At least 3/);
    await expect(recordRecoverySale(t.db, w.oh.actor, { ...base, connectedBuyer: true })).rejects.toThrow(/may not buy/);
    await expect(recordRecoverySale(t.db, w.oh.actor, { ...base, pricePaise: '8549900' })).rejects.toThrow(/reserve price/);
    const r = await recordRecoverySale(t.db, w.oh.actor, base);
    expect(r.closed).toBe(true);
    expect(r.shortfallPaise).toBe(0n);
    expect(r.split.principalPaise).toBe(9_000_000n);
    expect(r.split.principalPaise + r.split.interestPaise + r.split.penalPaise + r.surplusPaise).toBe(20_000_000n);
    const [l] = await t.db.select().from(loans).where(eq(loans.id, a));
    expect(l!.status).toBe('CLOSED');
    const [credit] = await t.db.select().from(customerCreditEntries).where(eq(customerCreditEntries.sourceId, r.saleId));
    expect(credit).toMatchObject({ source: 'RECOVERY_SURPLUS', deltaPaise: r.surplusPaise });
    const [lot] = await t.db.select().from(goldLots).where(eq(goldLots.id, l!.goldLotId!));
    expect(lot).toMatchObject({ ownerKind: 'STOCK', status: 'FOR_SALE' });
    const [sale] = await t.db.select().from(recoverySales).where(eq(recoverySales.id, r.saleId));
    expect(sale).toMatchObject({ status: 'AWAITING_DELIVERY', reservePaise: 8_550_000n, bidders: 3 });
    expect(await trialBalanceZero(t.db)).toBe(true);
    await expect(t.db.execute(sql`UPDATE recovery_sales SET price_paise = 1 WHERE id = ${r.saleId}`)).rejects.toMatchObject({ cause: { message: expect.stringMatching(/does not change/) } });
    // DV 4.158: the gold goes to the buyer by a custody hand-over — the holder starts it, another person on another phone
    // weighs, photographs the buyer's signed receipt with the gold and records it; the lot is RELEASED, the sale DELIVERED.
    const holder = { ...w.ops.actor, roles: [...w.ops.actor.roles, 'APPRAISER' as const], deviceId: newDeviceId() };
    const receiver = { ...w.oh.actor, deviceId: newDeviceId() };
    const geo = { status: 'OK' as const, lat: 11.66, lng: 78.15, accuracyM: 10 };
    await expect(t.db.execute(sql`INSERT INTO custody_events (lot_id, seq, kind) SELECT id, last_event_seq + 1, 'RELEASE_TO_BUYER' FROM gold_lots WHERE id = ${lot!.id}`)).rejects.toThrow();
    const { handoverId } = await handOverToBuyer(t.db, holder, { saleId: r.saleId, receiverStaffId: w.oh.id, geo });
    await expect(handOverToBuyer(t.db, holder, { saleId: r.saleId, receiverStaffId: w.oh.id, geo })).rejects.toThrow();
    const got = await receiveHandover(t.db, receiver, {
      handoverId, weighedGrossGrams: (lot!.referenceGrossMg / 1000).toFixed(3), photoKeys: [custodyPhotoS3Key(lot!.id, handoverId, crypto.randomUUID(), 'image/jpeg')], geo,
    });
    expect(got.status).toBe('RECEIVED');
    expect((await t.db.select().from(goldLots).where(eq(goldLots.id, lot!.id)))[0]).toMatchObject({ status: 'RELEASED', location: 'EXTERNAL_BUYER' });
    expect((await t.db.select().from(recoverySales).where(eq(recoverySales.id, r.saleId)))[0]!.status).toBe('DELIVERED');
    expect(await custodyConsistencyViolations(t.db)).toEqual([]);
    await expect(handOverToBuyer(t.db, holder, { saleId: r.saleId, receiverStaffId: w.oh.id, geo })).rejects.toThrow(/not waiting/);
    // The case waits for its last step; closing it marks it SOLD.
    const d = await recoveryCaseDetail(t.db, w.oh.actor, c!.id);
    expect(d!.next?.kind).toBe('CLOSE');
    await recordRecoveryStep(t.db, w.oh.actor, { caseId: c!.id, kind: 'CLOSE', doneOn: day(0), note: 'Surplus held for the customer' });
    expect((await t.db.select().from(recoveryCases).where(eq(recoveryCases.id, c!.id)))[0]!.status).toBe('SOLD');
  });

  it('a shortfall: the price applied penal → interest → principal, the loan stays open owing the rest; the MDs are told', async () => {
    const { loanId: cLoan } = await bookedLoan(t.db, w, { daysAgo: 100 });
    await updateSetting(t.db, w.md.actor, 'recovery.process', { steps: [s('FIRST_NOTICE'), s('VALUATION'), s('MD_APPROVAL'), s('SALE'), s('SURPLUS_OR_SHORTFALL'), s('CLOSE')] });
    await updateSetting(t.db, w.md.actor, 'recovery.valuation', { valuers: 'APPRAISER', reservePriceBps: 9000 });
    await updateSetting(t.db, w.md.actor, 'recovery.saleApproval', 'ONE_MD');
    const { cases } = await openRecoveryCase(t.db, w.oh.actor, { loanId: cLoan, reason: 'Sample shortfall' });
    const id = cases[0]!.id;
    await recordRecoveryStep(t.db, w.oh.actor, { caseId: id, kind: 'FIRST_NOTICE', doneOn: day(0), delivery: 'WHATSAPP' });
    await recordRecoveryValuation(t.db, w.oh.actor, { caseId: id, valuerKind: 'APPRAISER', valuerStaffId: appraiser.id, valuePaise: '5000000', valuedOn: day(0) });
    await recordRecoveryStep(t.db, w.oh.actor, { caseId: id, kind: 'VALUATION', doneOn: day(0) });
    await approveRecoverySale(t.db, w.md.actor, { caseId: id });
    const r = await recordRecoverySale(t.db, w.oh.actor, { caseId: id, method: 'OWN_STOCK', buyerName: 'n/a', connectedBuyer: false, bidders: 1, pricePaise: '5000000' });
    expect(r.closed).toBe(false);
    expect(r.surplusPaise).toBe(0n);
    expect(r.split.principalPaise).toBe(5_000_000n - r.split.interestPaise - r.split.penalPaise);
    expect(r.shortfallPaise).toBeGreaterThan(4_000_000n);
    const [l] = await t.db.select().from(loans).where(eq(loans.id, cLoan));
    expect(l!.status).toBe('OPEN');
    const [sale] = await t.db.select().from(recoverySales).where(eq(recoverySales.id, r.saleId));
    expect(sale).toMatchObject({ status: 'IN_STOCK', buyerName: 'MMGC (own stock)' });
    const short = (await t.db.select().from(actionItems).where(eq(actionItems.kind, 'collection.recoveryShortfall'))).filter((i) => i.entityId === id);
    expect(short.map((i) => i.assigneeRole)).toEqual(['MD']);
    expect(await trialBalanceZero(t.db)).toBe(true);
    const ev = await engineVsLedger(t.db, cLoan);
    expect(ev.engine.principalPaise).toBe(ev.ledger.principalPaise);
    expect((await recoveryCaseDetail(t.db, w.oh.actor, id))!.next?.kind).toBe('SURPLUS_OR_SHORTFALL');
    // The sold gold no longer secures the loan left owing: revaluation does not count it (value unknown, no LTV).
    await proposeGoldRate(t.db, w.md.actor, { rateDate: todayIST(), purity: 916, ratePaisePerGram: '600000' });
    await updateSetting(t.db, w.md.actor, 'ltv.bands', LTV_BAND_PRESETS.PO_FIVE);
    await updateSetting(t.db, w.md.actor, 'risk.ltvBasis', { owed: 'PRINCIPAL_ONLY', sellingDeductionBps: 0 });
    await updateSetting(t.db, w.md.actor, 'risk.ltvScope', 'EACH_LOAN');
    await revalueNow(t.db, w.md.actor, [cLoan, a]);
    expect(await latestRevaluation(t.db, cLoan)).toMatchObject({ valueKnown: false, ltvBps: null });
  });
});
