// Stage 5 · B — smoke test of the main path (lean mode; the full review comes at the end of Stage 5): the OH approves one
// lender loan and rejects the other → Accounts 1 prepares from bank X, X is marked unavailable → refused, cancel, prepare
// from bank Y → Accounts 2 checks → TAKEOVER_PAYOUT posted, money at risk opened, takeover PAID; the hourly watch
// escalates once per level; the tile counts it.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { takeoverPapersWithUs } from './test-support/checklist';
import { customers, documents, eq, goldRates, moneyAtRisk, payouts, requests, sql, takeovers } from '@mmgc/db';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { TAKEOVER_OPERATIONS_DV, addDays, todayIST } from '@mmgc/domain';
import { addBankAccount } from '@mmgc/ledger';
import { TwoPersonViolation, ValidationError, updateSetting } from '@mmgc/platform';
import { makeStaff, seedConcern, saveStage5TestSettings, type TestStaff } from '@mmgc/platform/testing';
import { addLender, approveLender } from './lenders';
import { recordLenderAccount, verifyLenderAccount } from './lender-accounts';
import { addLenderLoan, getTakeover, startTakeover, submitTakeover } from './takeover';
import { decideTakeoverLines, takeoverApprovalSummary } from './approval-summary';
import { approveBackdatedPayout, approvedOverpayPaise, cancelLenderPayout, checkLenderPayout, prepareLenderPayout } from './lender-payouts';
import { requestOverpayApproval } from './shortfall';
import { decideStep } from '@mmgc/workflow';
import { setBankAccountUnavailable } from './bank-accounts';
import { moneyAtRiskTile } from './money-at-risk';
import { raiseApprovalLapses, runMoneyAtRiskWatch } from './money-at-risk-watch';
import { actionItems, documentJobs } from '@mmgc/db';
import { addTemplateVersion, latestFinalTemplate, loadBranding, renderTakeoverAck } from '@mmgc/pdf';
import { takeoverAckData } from './ack';

let t: TestDb;
let ops: TestStaff; let oh: TestStaff; let md: TestStaff; let acc1: TestStaff; let acc2: TestStaff;
let concernId: string;

beforeAll(async () => {
  t = await createTestDb();
  ops = await makeStaff(t.db, { roles: ['OPERATIONS'] });
  oh = await makeStaff(t.db, { roles: ['OH'] });
  md = await makeStaff(t.db, { roles: ['MD'] });
  acc1 = await makeStaff(t.db, { roles: ['ACCOUNTS'] });
  acc2 = await makeStaff(t.db, { roles: ['ACCOUNTS'] });
  concernId = (await seedConcern(t.db, 'GRC')).id;
  await t.db.insert(goldRates).values({ rateDate: todayIST(), purity: 916, ratePaisePerGram: 750_000n, status: 'APPROVED', decidedBy: md.id, decidedAt: new Date() });
  await saveStage5TestSettings(t.db, md.id);
  await updateSetting(t.db, md.actor, 'takeover.operations', { ...TAKEOVER_OPERATIONS_DV, paymentCutoff: '23:59' }, 'test: any hour');
});
afterAll(async () => { await t.drop(); });

describe('track B main path', () => {
  it('approve lines → prepare → unavailable account refused → switch → check → money at risk → watch → tile', async () => {
    const [c] = await t.db.insert(customers).values({ cid: `CID9${String(Date.now() % 10_000_000).padStart(7, '0')}`, branchId: ops.actor.branchId, fullName: 'Kavitha B', nameNormalised: 'kavitha b', riskFlags: [] }).returning();
    const { lenderId } = await addLender(t.db, ops.actor, { kind: 'BANK', name: 'Valley Bank', branchName: 'Main', town: 'Salem', contactPhone: null, isSource: true, isNewLender: false, usualReleaseHours: 2 });
    await approveLender(t.db, oh.actor, { lenderId, version: 1 });
    const { accountId: lenderAccountId } = await recordLenderAccount(t.db, acc1.actor, { kind: 'BANK', lenderId, holderName: 'Valley Bank', ifsc: 'SBIN0001234', accountNumber: '123456789012', bankName: 'SBI', proofFileKey: `lender-accounts/${lenderId}/${crypto.randomUUID()}.jpg` });
    await verifyLenderAccount(t.db, acc2.actor, { accountId: lenderAccountId });

    const { takeoverId } = await startTakeover(t.db, ops.actor, { customerId: c!.id, branchId: ops.actor.branchId, concernId, expectedOutcome: 'LOAN', referralPartnerId: null, switchReasonCode: null, switchReasonNote: null });
    const line = (no: string) => ({ takeoverId, lenderId, lenderLoanNo: no, loanDate: '2026-10-01', rateBpsPerMonth: 150, grossMg: 20_000, netMg: 19_000, itemCount: 2, closingPaise: '5000000', lenderChargesPaise: '50000', jewels: [] });
    const l1 = await addLenderLoan(t.db, ops.actor, line('VB-1'));
    const l2 = await addLenderLoan(t.db, ops.actor, line('VB-2'));
    const tk = await getTakeover(t.db, ops.actor, takeoverId);
    const { requestId } = await submitTakeover(t.db, ops.actor, { takeoverId, version: tk.version });

    const summary = await takeoverApprovalSummary(t.db, oh.actor, requestId);
    expect(summary.kycVerified).toBe(true);
    expect(summary.takeover.lines).toHaveLength(2);
    const [r] = await t.db.select().from(requests).where(eq(requests.id, requestId));
    const decided = await decideTakeoverLines(t.db, oh.actor, { requestId, expectedVersion: r!.version, decision: 'APPROVE', reason: null,
      lines: [{ lenderLoanId: l1.lenderLoanId, approved: true }, { lenderLoanId: l2.lenderLoanId, approved: false }] });
    expect(decided).toEqual({ approved: 1, rejected: 1 });
    expect((await t.db.select().from(takeovers).where(eq(takeovers.id, takeoverId)))[0]!.status).toBe('APPROVED');
    // DV 5.072: no lender paid within the validity → the OH is told once (not before; not twice).
    expect(await raiseApprovalLapses(t.db, new Date(), 1)).toBe(0);
    expect(await raiseApprovalLapses(t.db, new Date(Date.now() + 2 * 86_400_000), 1)).toBe(1);
    expect(await raiseApprovalLapses(t.db, new Date(Date.now() + 3 * 86_400_000), 1)).toBe(0);

    const x = await addBankAccount(t.db, md.actor, { name: 'Bank X', bankName: 'SBI', last4: '1111' });
    const y = await addBankAccount(t.db, md.actor, { name: 'Bank Y', bankName: 'HDFC', last4: '2222' });
    const prep = (sourceAccountId: string, reference: string, paidOn: string | null = null) => prepareLenderPayout(t.db, acc1.actor, {
      lenderLoanId: l1.lenderLoanId, mode: 'BANK', sourceAccountId, lenderAccountId, amountPaise: '5050000', reference, paidOn,
    });
    // SL 5#6: the takeover papers (checklist) must be with MMGC before any lender is paid.
    await expect(prep(x.id, 'UTR-X-0')).rejects.toThrow('still missing');
    await takeoverPapersWithUs(t.db, c!.id, ops.id);
    // Overpay above the tolerance (lower of ₹1,000 / 1 %) is refused.
    await expect(prepareLenderPayout(t.db, acc1.actor, { lenderLoanId: l1.lenderLoanId, mode: 'BANK', sourceAccountId: x.id, lenderAccountId, amountPaise: '5100501', reference: 'U0' }))
      .rejects.toBeInstanceOf(ValidationError);
    // SL 5#14: the raiser asks for approval of the day's figure; once approved, Accounts may pay up to it (not above).
    await expect(requestOverpayApproval(t.db, ops.actor, { lenderLoanId: l1.lenderLoanId, dayFigurePaise: '5060000', reason: 'Lender figure today' })).rejects.toThrow('within');
    const ov = await requestOverpayApproval(t.db, ops.actor, { lenderLoanId: l1.lenderLoanId, dayFigurePaise: '5100501', reason: 'Lender figure today' });
    await expect(requestOverpayApproval(t.db, ops.actor, { lenderLoanId: l1.lenderLoanId, dayFigurePaise: '5100501', reason: 'Again' })).rejects.toThrow('already waiting');
    for (let n = 0; n < 3; n++) {
      const [q] = await t.db.select().from(requests).where(eq(requests.id, ov.requestId));
      if (q!.status !== 'PENDING') break;
      const who = q!.currentStep === 'OH_APPROVAL' ? oh : md;
      await decideStep(t.db, who.actor, { requestId: q!.id, expectedVersion: q!.version, decision: 'APPROVE', reason: null });
    }
    expect((await t.db.select().from(requests).where(eq(requests.id, ov.requestId)))[0]!.status).toBe('COMPLETED');
    expect(await approvedOverpayPaise(t.db, l1.lenderLoanId)).toBe(5_100_501n);
    await expect(prepareLenderPayout(t.db, acc1.actor, { lenderLoanId: l1.lenderLoanId, mode: 'BANK', sourceAccountId: x.id, lenderAccountId, amountPaise: '5100502', reference: 'U0' }))
      .rejects.toThrow('more than approved');
    const first = await prep(x.id, 'UTR-X-1');
    await setBankAccountUnavailable(t.db, acc1.actor, { accountId: x.id, unavailable: true, reason: 'Frozen by the bank' });
    await expect(checkLenderPayout(t.db, acc2.actor, { payoutId: first.payoutId, version: 1 })).rejects.toBeInstanceOf(ValidationError);
    await cancelLenderPayout(t.db, acc1.actor, { payoutId: first.payoutId, version: 1, reason: 'Bank X frozen' });
    await expect(prep(x.id, 'UTR-X-2')).rejects.toBeInstanceOf(ValidationError);
    // DV 5.139: dated back at most backdateMaxDays (1); an OH approves the date before the check.
    await expect(prep(y.id, 'UTR-Y-0', addDays(todayIST(), -3))).rejects.toThrow('at most');
    const second = await prep(y.id, 'UTR-Y-1', addDays(todayIST(), -1));

    // The preparer's proof (stored directly here; the upload route is covered by the web layer).
    const [p] = await t.db.select().from(payouts).where(eq(payouts.id, second.payoutId));
    const [doc] = await t.db.insert(documents).values({ customerId: c!.id, type: 'PAYMENT_PROOF', category: 'PAYMENT', s3Key: `vault/customers/${c!.id}/payout-proofs/${p!.requestId}/${crypto.randomUUID()}.png`, sha256: crypto.randomUUID().replace(/-/g, '').padEnd(64, '0'), mime: 'image/png', sizeBytes: 10, uploadedBy: acc1.id }).returning();
    await t.db.update(payouts).set({ proofDocumentId: doc!.id, version: 2 }).where(eq(payouts.id, second.payoutId));

    await expect(checkLenderPayout(t.db, acc2.actor, { payoutId: second.payoutId, version: 2 })).rejects.toThrow('OH must approve');
    await expect(approveBackdatedPayout(t.db, acc2.actor, { payoutId: second.payoutId, version: 2 })).rejects.toThrow();
    await approveBackdatedPayout(t.db, oh.actor, { payoutId: second.payoutId, version: 2 });
    await expect(checkLenderPayout(t.db, acc1.actor, { payoutId: second.payoutId, version: 3 })).rejects.toBeInstanceOf(TwoPersonViolation);
    const done = await checkLenderPayout(t.db, acc2.actor, { payoutId: second.payoutId, version: 3 });
    expect((await t.db.execute(sql`SELECT business_date::text AS d FROM ledger_transactions WHERE source_type = 'payout' AND source_id = ${second.payoutId}`)).rows[0]).toEqual({ d: addDays(todayIST(), -1) });
    const [m] = await t.db.select().from(moneyAtRisk).where(eq(moneyAtRisk.takeoverId, takeoverId));
    expect(m!.id).toBe(done.moneyAtRiskId);
    expect(m!.amountPaise).toBe(5_050_000n);
    // Money at risk counts from the back-dated day (back-out interest, overdue alerts).
    expect(todayIST(m!.openedAt)).toBe(addDays(todayIST(), -1));
    expect((await t.db.select().from(takeovers).where(eq(takeovers.id, takeoverId)))[0]!.status).toBe('PAID');
    // DV 5.090: the customer's acknowledgement is queued once every approved lender is paid; it renders from the MD's wording.
    const jobs = await t.db.select().from(documentJobs).where(eq(documentJobs.sourceId, takeoverId));
    expect(jobs.map((j) => j.kind)).toEqual(['TAKEOVER_ACK']);
    await expect(addTemplateVersion(t.db, md.actor, { kind: 'TAKEOVER_ACK', language: 'en', body: '## Acknowledgement\n\nMMGC paid {{amountPaid}} for {{customerName}}.', isDraft: false, expectedVersion: 0 })).rejects.toThrow();
    await addTemplateVersion(t.db, md.actor, { kind: 'TAKEOVER_ACK', language: 'en', body: '## Acknowledgement of payment\n\nI, {{customerName}}, confirm that MMGC paid {{amountPaid}} to:\n\n{{lenderTable}}', isDraft: false, expectedVersion: 0 });
    const ack = await takeoverAckData(t.db, takeoverId);
    expect(ack.data.totalPaise).toBe(5_050_000n);
    const pdf = await renderTakeoverAck(ack.data, await latestFinalTemplate(t.db, 'TAKEOVER_ACK', 'en'), { language: 'en', draft: false, branding: await loadBranding(t.db) });
    expect(new TextDecoder().decode(pdf.slice(0, 4))).toBe('%PDF');

    const later = new Date(Date.now() + 30 * 3_600_000);
    const w1 = await runMoneyAtRiskWatch(t.db, later);
    // The escalation, and DV 5.100's lender delay to the MDs (gold not collected 30 h after payment).
    expect(w1.raised).toBe(2);
    expect((await runMoneyAtRiskWatch(t.db, later)).raised).toBe(0);
    const kinds = (await t.db.select({ kind: actionItems.kind }).from(actionItems).where(eq(actionItems.entityId, takeoverId))).map((a) => a.kind);
    expect(kinds).toContain('takeover.lenderDelay');
    expect(kinds).not.toContain('takeover.lawyerLetter');
    const [m2] = await t.db.select().from(moneyAtRisk).where(eq(moneyAtRisk.takeoverId, takeoverId));
    // Money at risk counts from the back-dated payment (yesterday midday): 42–66 h open here, by the hour the test runs.
    expect(m2!.escalationLevel).toBeGreaterThanOrEqual(3);

    const tile = await moneyAtRiskTile(t.db, md.actor, later);
    expect(tile.count).toBe(1);
    expect(tile.totalPaise).toBe(5_050_000n);
    expect(tile.countByAgeGroup[2]).toBe(1);
  });
});
