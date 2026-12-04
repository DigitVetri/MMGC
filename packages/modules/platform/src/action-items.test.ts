import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { actionItems, and, auditLog, branches, eq } from '@mmgc/db';
import { ACTION_ITEM_KINDS, STAGE3B_ACTION_ITEM_KINDS, STAGE4_ACTION_ITEM_KINDS, STAGE5_ACTION_ITEM_KINDS, completeActionItem, completeActionItemsByDedupeKey, createActionItem, listMyActionItems } from './action-items';
import { ValidationError } from './errors';
import { latestJobRun, recordJobRun } from './job-runs';
import { makeStaff, type TestStaff } from './testing/fixtures';

let t: TestDb;
let compliance: TestStaff;
let ops: TestStaff;
let otherBranch: string;
beforeAll(async () => {
  t = await createTestDb();
  compliance = await makeStaff(t.db, { roles: ['COMPLIANCE'] });
  ops = await makeStaff(t.db, { roles: ['OPERATIONS'] });
  const [b] = await t.db.insert(branches).values({ code: 'B2', name: 'B2' }).returning();
  otherBranch = b!.id;
});
afterAll(async () => { await t.drop(); });

describe('action items', () => {
  it('reaches the named person or everyone with the role, oldest first', async () => {
    await createActionItem(t.db, { kind: 'documents.mismatch', assigneeRole: 'COMPLIANCE', href: '/customers/CID0001', params: { cid: 'CID0001' } });
    await createActionItem(t.db, { kind: 'customer360.mention', assigneeStaffId: ops.id, params: { by: 'Ravi' } });
    const mine = await listMyActionItems(t.db, compliance.actor);
    expect(mine.map((i) => i.kind)).toEqual(['documents.mismatch']);
    expect(mine[0]!.params).toEqual({ cid: 'CID0001' });
    expect((await listMyActionItems(t.db, ops.actor)).map((i) => i.kind)).toEqual(['customer360.mention']);
  });
  it('a role item for one branch reaches branch staff there, and all-branch roles everywhere', async () => {
    await createActionItem(t.db, { kind: 'documents.expiry', assigneeRole: 'OPERATIONS', branchId: otherBranch, dedupeKey: 'branch-test-1' });
    expect((await listMyActionItems(t.db, ops.actor)).map((i) => i.kind)).not.toContain('documents.expiry');
    await createActionItem(t.db, { kind: 'import.postCommitDifferences', assigneeRole: 'COMPLIANCE', branchId: otherBranch });
    expect((await listMyActionItems(t.db, compliance.actor)).map((i) => i.kind)).toContain('import.postCommitDifferences');
  });
  it('raises one open item per dedupe key, and a new one after it is done', async () => {
    const first = await createActionItem(t.db, { kind: 'documents.expiry', assigneeRole: 'COMPLIANCE', dedupeKey: 'documents.expiry:d1' });
    expect(first).not.toBeNull();
    expect(await createActionItem(t.db, { kind: 'documents.expiry', assigneeRole: 'COMPLIANCE', dedupeKey: 'documents.expiry:d1' })).toBeNull();
    expect(await completeActionItemsByDedupeKey(t.db, 'documents.expiry:d1')).toBe(1);
    expect(await createActionItem(t.db, { kind: 'documents.expiry', assigneeRole: 'COMPLIANCE', dedupeKey: 'documents.expiry:d1' })).not.toBeNull();
  });
  it('only someone it reaches can mark it done', async () => {
    const item = await createActionItem(t.db, { kind: 'customer360.mention', assigneeStaffId: ops.id });
    expect(await completeActionItem(t.db, compliance.actor, item!.id)).toBe(false);
    expect(await completeActionItem(t.db, ops.actor, item!.id)).toBe(true);
    expect((await listMyActionItems(t.db, ops.actor)).map((i) => i.id)).not.toContain(item!.id);
  });
  it('refuses a kind that is not "<namespace>.<key>" or an href that leaves the app', async () => {
    await expect(createActionItem(t.db, { kind: 'bad', assigneeRole: 'MD' })).rejects.toThrow();
    await expect(createActionItem(t.db, { kind: 'customer360.mention', assigneeRole: 'MD', href: '//evil.example' })).rejects.toThrow();
    // Every kind must be declared in the registry (it says whether a person may close it by hand).
    await expect(createActionItem(t.db, { kind: 'customers.somethingNew', assigneeRole: 'MD' })).rejects.toThrow(/not registered/);
  });
});

describe('Stage 3a item kinds (integration)', () => {
  it('every kind the 3a modules raise is registered; workflow, waiting and ledger items close only when the system sees them done', () => {
    const kinds3a = {
      'appraisal.waiting': false, 'appraisal.completed': true, 'appraisal.duplicatePhoto': true,
      'workflow.stepPending': false, 'workflow.stepOverdue': false, 'workflow.escalated': false, 'workflow.escalationBlocked': false,
      'workflow.returned': false, 'ledger.reversalRequested': false, 'payout.loanDocumentsFailed': false,
    } as const;
    for (const [kind, manualDone] of Object.entries(kinds3a)) {
      expect(Object.hasOwn(ACTION_ITEM_KINDS, kind), kind).toBe(true);
      expect(ACTION_ITEM_KINDS[kind as keyof typeof ACTION_ITEM_KINDS].manualDone, kind).toBe(manualDone);
    }
  });
});

describe('Stage 4 item kinds (plan §3.7)', () => {
  it('every custody / insurance kind is registered; only the location reminder, the audit report and a moved audit lot are dismissible', () => {
    const kinds4 = {
      'custody.handoverPending': false, 'custody.handoverOverdue': false, 'custody.toLocker': false, 'custody.counterOverdue': false,
      'custody.lotFrozen': false, 'custody.unfreezeToDecide': false, 'custody.transitOverdue': false, 'custody.syncConflict': false,
      'custody.locationUnavailable': true, 'custody.auditDue': false, 'custody.auditToCountersign': false, 'custody.auditOverdue': false,
      'custody.auditReport': true, 'custody.auditLotMoved': true, 'custody.settingsMissing': false, 'custody.openingToRegister': false, 'custody.openingToConfirm': false, 'insurance.exceedsCover': false,
      'insurance.expiring': false, 'insurance.noPolicy': false, 'insurance.checkBlocked': false,
    } as const;
    expect([...STAGE4_ACTION_ITEM_KINDS].sort()).toEqual(Object.keys(kinds4).sort());
    for (const [kind, manualDone] of Object.entries(kinds4)) expect(ACTION_ITEM_KINDS[kind as keyof typeof ACTION_ITEM_KINDS].manualDone, kind).toBe(manualDone);
  });
});

describe('Stage 3b item kinds (plan §2, adapted to Stage 4)', () => {
  it('every servicing / purchase / EMI / policy kind is registered; credit held, top-up offers and the daily report are dismissible', () => {
    const kinds3b = {
      'payments.backdateApproved': false, 'payments.creditHeld': true, 'closing.pledgeReleaseNeeded': false, 'renewal.due': false,
      'renewal.topUpOffer': true, 'purchase.consentToConfirm': false, 'emi.overdue': false, 'policies.dailyReport': true, 'documents.generationFailed': false,
      // H (product owner 3 Dec): one MD assigned an imported loan's scheme — a note every MD reads and closes.
      'payments.importedSchemeAssigned': true,
    } as const;
    expect([...STAGE3B_ACTION_ITEM_KINDS].sort()).toEqual(Object.keys(kinds3b).sort());
    for (const [kind, manualDone] of Object.entries(kinds3b)) expect(ACTION_ITEM_KINDS[kind as keyof typeof ACTION_ITEM_KINDS].manualDone, kind).toBe(manualDone);
    // Stage 4 replaced the plan's servicing.handbackPending (custody.handoverPending) and vehicle.insuranceExpiring (documents.expiry).
    expect(Object.keys(ACTION_ITEM_KINDS)).not.toContain('servicing.handbackPending');
  });
});

describe('closing by hand (I5)', () => {
  it('only kinds declared dismissible can be marked done by hand; every manual close is audited', async () => {
    expect(Object.entries(ACTION_ITEM_KINDS).filter(([, k]) => k.manualDone).map(([kind]) => kind).sort())
      // customers.qrPhotoNotStored (N3): a reminder to upload the photo by hand after an S3 failure, closed by the person.
      // appraisal.completed (3a): the hand-back to Operations; it also closes itself when the appraisal is used, reopened
      // or cancelled, but a customer who walks away leaves nothing to clear it. appraisal.duplicatePhoto (3a): Compliance's
      // review of a photo seen on another customer's jewel — no system condition clears it; the person closes it (audited).
      // custody.auditLotMoved (Stage 4, decision 1 Dec): the branch OH checks where a sampled lot that moved after planning
      // is now, then closes it — no system condition says the check was done.
      .toEqual([
        'appraisal.completed', 'appraisal.duplicatePhoto', 'custody.auditLotMoved', 'custody.auditReport', 'custody.locationUnavailable', 'customer360.complaintOverdue',
        'customer360.mention', 'customers.qrPhotoNotStored', 'documents.rejected',
        // Stage 3b: reminders a person acts on and dismisses (credit held, an opt-in top-up offer, the daily policy report).
        'payments.creditHeld', 'policies.dailyReport', 'renewal.topUpOffer',
        // H: the note to every MD that an imported loan's scheme was assigned (one MD alone, product owner 3 Dec).
        'payments.importedSchemeAssigned',
        // H: the note to every MD that one MD set a gold rate alone (product owner 3 Dec).
        'settings.goldRateSet',
        // Stage 5: the recovery hand-off note (until Stage 6) and the unavailable-bank-account notice to Accounts.
        'takeover.recoveryHandOff', 'ledger.bankAccountUnavailable',
        // Stage 5 (DV 5.072 / 5.100): the lapsed-approval and lawyer's-letter alerts — no system condition says they were acted on.
        'takeover.approvalLapsed', 'takeover.lawyerLetter',
        // Stage 6: notices a person reads and closes — the collection head's copy of a band task, the top-band alert, the
        // morning list of band changes, yesterday's unfinished list.
        'risk.bandTaskCopy', 'risk.topBand', 'risk.bandChanges', 'collection.carriedOver',
        // C: broken-promise copies, the many-promises notice, Accounts' payment trace.
        'collection.promiseBrokenCopy', 'collection.manyPromises', 'collection.paymentTrace',
        // D: the end-of-day unsent notice.
        'reminders.unsent',
        // E1: the margin-call deadline-near and lapsed notices.
        'collection.marginNear', 'collection.marginLapsed', 'collection.recoveryShortfall',
        // Stage 7 · B: the institution's weight differs from ours — the OH checks and closes it.
        'funding.pledgeWeightDifference',
        // Stage 7 · B2: an institution's notice — the MDs read it and close it.
        'funding.pledgeNotice',
        // Stage 7 · B2d: a member disputes their statement — the MDs look into it and close it (no system condition says it is settled).
        'funding.ipmStatementDisputed',
        // Stage 7 · C: the morning's optimiser recommendations — read and closed by the Banker.
        'funding.optimiserRecommendations',
        // Stage 7 · D3: a maturity flag (read and closed) and a death's claim (the MD closes it once taken; settlement is not built yet).
        'funding.investmentMaturing', 'funding.investorDeath',
        // Stage 7 · E: a funding shortfall — the Banker closes it once the money is raised.
        'funding.shortfall',
        // Stage 11 · C: a failed WhatsApp message — Collection follows up by phone and closes it.
        'whatsapp.failed',
      ].sort());
    const mention = await createActionItem(t.db, { kind: 'customer360.mention', assigneeStaffId: ops.id, entityType: 'customer', entityId: null });
    expect(await completeActionItem(t.db, ops.actor, mention!.id)).toBe(true);
    const [audit] = await t.db.select().from(auditLog).where(and(eq(auditLog.action, 'actionItem.completed'), eq(auditLog.entityId, mention!.id)));
    expect(audit).toMatchObject({ actorStaffId: ops.id, entityType: 'action_item' });
    expect(audit!.after).toMatchObject({ kind: 'customer360.mention' });
  });

  it('security, system and compliance alerts close only when their condition clears', async () => {
    for (const kind of ['security.auditChainBroken', 'security.backupFailed', 'security.repeatedLocks', 'documents.mismatch', 'documents.expiry', 'import.postCommitDifferences'] as const) {
      const item = await createActionItem(t.db, { kind, assigneeRole: 'COMPLIANCE' });
      await expect(completeActionItem(t.db, compliance.actor, item!.id), kind).rejects.toThrow(ValidationError);
      const [row] = await t.db.select().from(actionItems).where(eq(actionItems.id, item!.id));
      expect(row!.doneAt, kind).toBeNull();
    }
  });

  it('the list says which items a person may close', async () => {
    const staff = await makeStaff(t.db, { roles: ['OPERATIONS'] });
    await createActionItem(t.db, { kind: 'documents.rejected', assigneeStaffId: staff.id });
    await createActionItem(t.db, { kind: 'documents.expiry', assigneeStaffId: staff.id });
    const mine = await listMyActionItems(t.db, staff.actor);
    expect(Object.fromEntries(mine.map((i) => [i.kind, i.manualDone]))).toEqual({ 'documents.rejected': true, 'documents.expiry': false });
  });
});

describe('job runs', () => {
  it('records runs and returns the latest one per job', async () => {
    expect(await latestJobRun(t.db, 'audit.verify')).toBeNull();
    await recordJobRun(t.db, { job: 'audit.verify', startedAt: new Date('2026-11-01T00:00:00Z'), ok: true, info: { brokenSeq: null } });
    await recordJobRun(t.db, { job: 'audit.verify', startedAt: new Date('2026-11-02T00:00:00Z'), ok: false, info: { brokenSeq: '5' } });
    const last = await latestJobRun(t.db, 'audit.verify');
    expect(last!.ok).toBe(false);
    expect(last!.info).toEqual({ brokenSeq: '5' });
  });
});

describe('Stage 5 item kinds (plan §3.7)', () => {
  it('every takeover kind is registered; only the recovery hand-off, unavailable-account, lapsed-approval and lawyer-letter notices are dismissible', () => {
    const kinds5 = { 'takeover.settingsMissing': false, 'takeover.receiptToConfirm': false, 'takeover.lenderToApprove': false, 'lenders.accountToVerify': false, 'takeover.confirmWithLender': false, 'takeover.transferFailed': false, 'takeover.collectionDue': false, 'takeover.collectionMismatch': false, 'takeover.reappraisalDue': false, 'takeover.conversionDue': false, 'takeover.conversionToConfirm': false, 'takeover.shortfall': false, 'takeover.lenderDelay': false, 'takeover.moneyAtRiskOverdue': false, 'takeover.backOutDue': false, 'takeover.lossToDecide': false, 'takeover.recoveryHandOff': true, 'takeover.fundingRepaymentDue': false, 'takeover.fundingRepaymentLate': false, 'takeover.fundingHandOverReady': false, 'takeover.openingToConfirm': false, 'ledger.bankAccountUnavailable': true, 'takeover.backOutGoldReturn': false, 'takeover.fundingExcessRefund': false, 'takeover.approvalLapsed': true, 'takeover.lawyerLetter': true } as const;
    expect([...STAGE5_ACTION_ITEM_KINDS].sort()).toEqual(Object.keys(kinds5).sort());
    for (const [kind, manualDone] of Object.entries(kinds5)) expect(ACTION_ITEM_KINDS[kind as keyof typeof ACTION_ITEM_KINDS].manualDone, kind).toBe(manualDone);
    expect(STAGE5_ACTION_ITEM_KINDS).toHaveLength(26);
  });
});
