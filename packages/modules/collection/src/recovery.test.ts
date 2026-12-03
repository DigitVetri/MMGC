// Stage 6 · E2 — recovery cases on a real database: nothing opens until the rules are set; only the role they name; the
// scope takes in the customer's other loans; steps in order, not too soon, notices with their delivery (the DB checks the
// order and the days too); the valuation before its step; the sale waits for E2b; a redeemed loan closes its case.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { actionItems, eq, recoveryCases, sql } from '@mmgc/db';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { addDays, todayIST } from '@mmgc/domain';
import { bookedLoan, setupPaymentsWorld, type PaymentsWorld } from '@mmgc/lending/testing/payments-world';
import { ConflictError, ForbiddenError, ValidationError, updateSetting } from '@mmgc/platform';
import { makeStaff, type TestStaff } from '@mmgc/platform/testing';
import {
  approveRecoverySale, listRecoveryCases, liveRecoveryCaseOf, openRecoveryCase, recordRecoveryStep, recordRecoveryValuation, recoveryCaseDetail, runRecoveryWatch,
} from './recovery';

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
    await updateSetting(t.db, w.md.actor, 'recovery.process', { steps: [s('FIRST_NOTICE'), s('FINAL_NOTICE', 15), s('VALUATION'), s('MD_APPROVAL'), s('SALE', 7), s('CLOSE')] });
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
});
