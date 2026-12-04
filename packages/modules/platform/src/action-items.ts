import { actionItems, and, asc, eq, inArray, isNull, or, sql, type DbOrTx } from '@mmgc/db';
import { recordAudit, toAuditJson } from './audit';
import { ValidationError } from './errors';
import type { Role } from '@mmgc/domain';
import { ALL_BRANCH_ROLES, type Actor } from './permissions';

export interface ActionItemInput {
  /** '<i18n namespace>.<key>' — shown as t(`${namespace}.actionItems.${key}`, params). E.g. 'documents.mismatch'. */
  kind: string;
  assigneeStaffId?: string | null;
  assigneeRole?: Role | null;
  /** With assigneeRole: only staff of this branch (all-branch roles always see it). */
  branchId?: string | null;
  entityType?: string | null;
  entityId?: string | null;
  /** In-app path, must start with a single '/'. */
  href?: string | null;
  /** i18n params; masked through toAuditJson. */
  params?: Record<string, string | number | boolean | null>;
  /** One open item per key, e.g. 'documents.expiry:<documentId>'. */
  dedupeKey?: string | null;
  dueAt?: Date | null;
}

export interface ActionItemRow {
  id: string;
  kind: string;
  href: string | null;
  params: Record<string, unknown>;
  entityType: string | null;
  entityId: string | null;
  dueAt: Date | null;
  createdAt: Date;
  /** A person may mark it done (ACTION_ITEM_KINDS); otherwise it closes when its condition clears. */
  manualDone: boolean;
}

/** The kind pattern (the DB check action_items_kind repeats it). */
export const ACTION_ITEM_KIND_PATTERN = /^[a-z0-9]+\.[A-Za-z0-9_.]+$/;

/**
 * Every My-actions item kind, and whether a person may close it by hand (I5). Reminders a person can act on and then
 * dismiss are manualDone; security, system and compliance alerts are not — they close only when the system sees their
 * condition clear (the document replaced, the mismatch gone, the check passing). A new kind must be added here.
 */
export const ACTION_ITEM_KINDS = {
  'customer360.mention': { manualDone: true },
  'customer360.complaintOverdue': { manualDone: true },
  'documents.rejected': { manualDone: true },
  'documents.expiry': { manualDone: false },
  'documents.mismatch': { manualDone: false },
  'import.postCommitDifferences': { manualDone: false },
  'customers.aadhaarQrMismatch': { manualDone: false },
  'customers.aadhaarQrNameOnly': { manualDone: false },
  'customers.aadhaarQrPossibleDuplicate': { manualDone: false },
  'customers.qrPhotoNotStored': { manualDone: true },
  'security.auditChainBroken': { manualDone: false },
  'security.backupFailed': { manualDone: false },
  'security.repeatedLocks': { manualDone: false },
  'security.unknownIpThrottled': { manualDone: false },
  'security.noAadhaarCertificate': { manualDone: false },
  // Stage 3a. Waiting appraisals close when taken / withdrawn / cancelled; the hand-back (completed) also closes when the
  // appraisal is used, reopened or cancelled, but the person may dismiss it (a customer who walks away clears nothing).
  'appraisal.waiting': { manualDone: false },
  'appraisal.completed': { manualDone: true },
  // Compliance reviews a photo seen on another customer's jewel; no system condition clears it (the close is audited).
  'appraisal.duplicatePhoto': { manualDone: true },
  // Approval steps: closed by the decision, the reassignment, the resubmit / cancel, or a run with nothing blocked.
  'workflow.stepPending': { manualDone: false },
  'workflow.stepOverdue': { manualDone: false },
  'workflow.escalated': { manualDone: false },
  'workflow.escalationBlocked': { manualDone: false },
  'workflow.returned': { manualDone: false },
  // Final review P-I2: an approved request a service must still carry out (closed by that service or a withdrawal).
  'workflow.toComplete': { manualDone: false },
  // Closed when the MD approves or rejects the reversal.
  'ledger.reversalRequested': { manualDone: false },
  // D-7: a booked loan's documents failed repeatedly; closes when they are generated (worker or "Generate documents again").
  'payout.loanDocumentsFailed': { manualDone: false },
  // Stage 4 (plan §3.7). Messages: custody.actionItems.* / insurance.actionItems.* (contract-owned blocks; params in the
  // contract report). Each closes when its condition clears; only the location reminder and the audit report are manual.
  'custody.handoverPending': { manualDone: false },
  'custody.handoverOverdue': { manualDone: false },
  'custody.toLocker': { manualDone: false },
  'custody.counterOverdue': { manualDone: false },
  /** Closes on unfreeze. */
  'custody.lotFrozen': { manualDone: false },
  'custody.unfreezeToDecide': { manualDone: false },
  'custody.transitOverdue': { manualDone: false },
  'custody.syncConflict': { manualDone: false },
  'custody.locationUnavailable': { manualDone: true },
  'custody.auditDue': { manualDone: false },
  'custody.auditToCountersign': { manualDone: false },
  'custody.auditOverdue': { manualDone: false },
  'custody.auditReport': { manualDone: true },
  /** A sampled lot moved since its audit was planned (decision 1 Dec): the branch OH checks where it is, then closes it. */
  'custody.auditLotMoved': { manualDone: true },
  /** Closes when the MD sets the setting. */
  'custody.settingsMissing': { manualDone: false },
  /** Q14: imported open gold loans whose gold is not registered yet. */
  'custody.openingToRegister': { manualDone: false },
  /** Final review I5: a registered opening lot waits for its second person (OH / Compliance); closes on confirm or reject. */
  'custody.openingToConfirm': { manualDone: false },
  'insurance.exceedsCover': { manualDone: false },
  'insurance.expiring': { manualDone: false },
  'insurance.noPolicy': { manualDone: false },
  'insurance.checkBlocked': { manualDone: false },
  // Stage 3b (plan §2 "Action-item kinds", adapted to Stage 4: the hand-back uses custody.handoverPending, and vehicle
  // insurance expiry uses Stage 2's documents.expiry). Messages: <namespace>.actionItems.<key> (contract-owned blocks).
  /** A: an approved back-dated payment is ready to post (closes when posted or the request closes). */
  'payments.backdateApproved': { manualDone: false },
  /** A: a customer holds credit (answer 1.2 CREDIT); a reminder to use it by an adjustment or refund it. */
  'payments.creditHeld': { manualDone: true },
  /** C: the lot is pledged out (Stage 7) — the Banker must bring it back before the release (closes on return). */
  'closing.pledgeReleaseNeeded': { manualDone: false },
  /** B: a loan is due for renewal (closes when renewed or closed). */
  'renewal.due': { manualDone: false },
  /** B: a customer can top up (opt-in offers only). */
  'renewal.topUpOffer': { manualDone: true },
  /** D: a consent photo waits for a second person to confirm it. */
  'purchase.consentToConfirm': { manualDone: false },
  /** E: an EMI instalment is overdue (closes when paid). */
  'emi.overdue': { manualDone: false },
  /** F: the daily auto-approval report (to the OH and every MD). */
  'policies.dailyReport': { manualDone: true },
  /** H (product owner 3 Dec): one MD assigned an imported loan's scheme; every MD is told (a note, closed by hand). */
  'payments.importedSchemeAssigned': { manualDone: true },
  /** H (product owner 3 Dec): one MD set a gold rate alone (live at once); every MD is told (a note, closed by hand). */
  'settings.goldRateSet': { manualDone: true },
  /** A 3b document (receipt, slip, addendum, consent form, foreclosure quote) failed repeatedly; closes when generated. */
  'documents.generationFailed': { manualDone: false },
  // Stage 5 (plan §3.7). Messages: <namespace>.actionItems.<key> — namespaces takeover (contract-owned file), lenders and
  // ledger (contract-owned actionItems blocks). The plan's lenderAccounts.* / takeoverFunding.* / bankAccounts.* kinds are
  // renamed: ACTION_ITEM_KIND_PATTERN needs a lower-case namespace.
  /** any track: a required takeover setting is unset (MD role; dedupe takeover.settingsMissing:<key>; closes when set). */
  'takeover.settingsMissing': { manualDone: false },
  /** A: an AI-read lender receipt waits for a person to confirm every figure. */
  'takeover.receiptToConfirm': { manualDone: false },
  /** A: a lender added as new — not checked waits for an OH / MD (not the adder). */
  'takeover.lenderToApprove': { manualDone: false },
  /** A: a lender's payment account waits for a second Accounts person to verify it. */
  'lenders.accountToVerify': { manualDone: false },
  /** B: after paying, Accounts confirm with the lender that the money arrived before the runner sets out (DV 5.084). */
  'takeover.confirmWithLender': { manualDone: false },
  /** B: a lender transfer failed (OH told; money at risk stays open; pay again with two people). */
  'takeover.transferFailed': { manualDone: false },
  /** C: the runner collects the gold from the lender. */
  'takeover.collectionDue': { manualDone: false },
  /** C: the collected weight differs beyond takeover.collectionTolerance (OH; plus custody.lotFrozen). */
  'takeover.collectionMismatch': { manualDone: false },
  /** C: the collected gold waits for re-appraisal (DV 5.116). */
  'takeover.reappraisalDue': { manualDone: false },
  /** C: the re-appraised takeover waits to be converted (loan / sale / funding). */
  'takeover.conversionDue': { manualDone: false },
  /** C: a no-cash conversion waits for its second person. */
  'takeover.conversionToConfirm': { manualDone: false },
  /** C: the gold is worth less than the payoff (takeover.shortfall). */
  'takeover.shortfall': { manualDone: false },
  /** B: a paid lender has not released the gold in time (OH, then MDs — DV 5.100). */
  'takeover.lenderDelay': { manualDone: false },
  /** B: money at risk reached an escalation level (one per level; closes on conversion). */
  'takeover.moneyAtRiskOverdue': { manualDone: false },
  /** C: a backed-out customer has not repaid (takeover.backOut). */
  'takeover.backOutDue': { manualDone: false },
  'takeover.backOutGoldReturn': { manualDone: false },
  'takeover.fundingExcessRefund': { manualDone: false },
  /** B: DV 5.072 an approval lapsed with no lender paid; DV 5.100 the lawyer's letter is due. */
  'takeover.approvalLapsed': { manualDone: true },
  'takeover.lawyerLetter': { manualDone: true },
  // ---- Stage 6 · live gold value (PDF §9.1; DV 6.009, 6.016–6.022)
  /** A loan (or customer, per risk.ltvScope) moved into a higher band: the collection task. Closed by the revaluation that
   *  moves it down, a logged action, or the loan closing — never by hand. */
  'risk.bandTask': { manualDone: false },
  /** DV 6.017: the collection department head's copy for the top two bands (a notice; the person closes it). */
  'risk.bandTaskCopy': { manualDone: true },
  /** PDF §9.1 / DV 6.020: a loan entered the top band — to the OH and the MDs (a notice). */
  'risk.topBand': { manualDone: true },
  /** A required risk setting (ltv.bands, risk.ltvBasis, risk.ltvScope) is not set: revaluation waits (MDs). */
  'risk.settingsMissing': { manualDone: false },
  /** DV 6.009: no gold rate approved by the set time — yesterday's rate stays (MDs). */
  'risk.rateMissing': { manualDone: false },
  /** DV 6.005: a live gold loan has no net weight — "value unknown", listed for correction (OH). */
  'risk.valueUnknown': { manualDone: false },
  /** DV 6.022: the morning list of band changes since yesterday (MDs and OH). */
  'risk.bandChanges': { manualDone: true },
  // Stage 6 · B: yesterday's list not finished → the collection head (DV 6.105); a notice they close.
  'collection.carriedOver': { manualDone: true },
  // C: a broken promise — the collector follows up (closes with the next log); copies to the head / OH by counts (notices).
  'collection.promiseBroken': { manualDone: false },
  'collection.promiseBrokenCopy': { manualDone: true },
  // C: too many promises in a month (DV 6.128) — a notice to the collection head.
  'collection.manyPromises': { manualDone: true },
  // C (DV 6.103): "says paid earlier" — Accounts trace the payment; they close it when done.
  'collection.paymentTrace': { manualDone: true },
  // D: no approved template for a kind × language — closes itself once an MD approves one.
  'reminders.templateMissing': { manualDone: false },
  // D (DV 6.063): reminders left unsent at day end — a notice to the collection head.
  'reminders.unsent': { manualDone: true },
  // E1: margin calls — the OH approves the notice (DV 6.136); the collector sends it; the deadline is near (a notice);
  // a call lapsed (to the OH and the MDs: decide the next step); the rules are not set (MDs; closes once they are).
  'collection.marginApprove': { manualDone: false },
  'collection.marginSend': { manualDone: false },
  'collection.marginNear': { manualDone: true },
  'collection.marginLapsed': { manualDone: true },
  'collection.marginSettings': { manualDone: false },
  // E2: a recovery case's next step can be recorded now (closes when it is recorded or the case closes).
  'collection.recoveryStep': { manualDone: false },
  // E2: a recovery sale left a shortfall — the MDs follow it up (legal action, write-off or their decision).
  'collection.recoveryShortfall': { manualDone: true },
  // Stage 7 · A: an IPM member's KYC waits for Compliance; their bank account for Accounts; KYC and the agreement are due
  // for their yearly re-check (DV 7.042); an institution or a rate card waits for an MD (closes when decided).
  'funding.ipmKycToVerify': { manualDone: false },
  'funding.ipmAccountToVerify': { manualDone: false },
  'funding.ipmReviewDue': { manualDone: false },
  'funding.institutionToApprove': { manualDone: false },
  'funding.rateCardToApprove': { manualDone: false },
  'funding.pledgeToDeliver': { manualDone: false },
  'funding.pledgeReceiptToConfirm': { manualDone: false },
  'funding.pledgeGapToAccept': { manualDone: false },
  'funding.pledgeMoneyToConfirm': { manualDone: false },
  'funding.pledgeWeightDifference': { manualDone: true },
  'funding.pledgeReleaseToPay': { manualDone: false },
  'funding.pledgeReleasePaymentToConfirm': { manualDone: false },
  'funding.pledgeGoldToCollect': { manualDone: false },
  'funding.pledgeReleaseForClosing': { manualDone: false },
  // Stage 7 · B2: due dates (DV 7.125–7.131), lapsed approvals (DV 7.096), gold not back by the set time, interest paid
  // and renewals waiting for a second person, institution notices (read and closed) and margin calls (DV 7.132–7.135).
  'funding.pledgeDueSoon': { manualDone: false },
  'funding.pledgeDuePlanNeeded': { manualDone: false },
  'funding.pledgeOverdue': { manualDone: false },
  'funding.pledgeLapsed': { manualDone: false },
  'funding.pledgeGoldNotBack': { manualDone: false },
  'funding.pledgeInterestToConfirm': { manualDone: false },
  'funding.pledgeRenewalToConfirm': { manualDone: false },
  'funding.pledgeNotice': { manualDone: true },
  'funding.pledgeMarginCallToDecide': { manualDone: false },
  'funding.pledgeMarginCallToResolve': { manualDone: false },
  'funding.pledgeOpeningToConfirm': { manualDone: false },
  'funding.pledgeOpeningDifferences': { manualDone: false },
  'funding.pledgeOpeningToSignOff': { manualDone: false },
  'funding.pledgePartReleaseToPay': { manualDone: false },
  'funding.pledgePartReleasePaymentToConfirm': { manualDone: false },
  'funding.pledgeComplaint': { manualDone: false },
  'funding.pledgeComplaintLetter': { manualDone: false },
  'funding.pledgeComplaintToSend': { manualDone: false },
  'funding.pledgeComplaintToResolve': { manualDone: false },
  'funding.ipmStatementToSend': { manualDone: false },
  'funding.ipmStatementToConfirm': { manualDone: false },
  'funding.ipmStatementDisputed': { manualDone: true },
  /** C: the morning's new release / move recommendations (DV 7.163) — the Banker reads them and closes it. */
  'funding.optimiserRecommendations': { manualDone: true },
  // Stage 7 · D: an investor's KYC to verify (Compliance), a payout account to verify and an investment to confirm (Accounts).
  'funding.investorKycToVerify': { manualDone: false },
  'funding.investorAccountToVerify': { manualDone: false },
  'funding.investmentToConfirm': { manualDone: false },
  // Stage 7 · D2: a payout run to pay, and an investor payment to confirm (Accounts).
  'funding.investorPayoutRunToPay': { manualDone: false },
  'funding.investorPaymentToConfirm': { manualDone: false },
  // Stage 7 · D3: a maturity coming (Investment, Accounts, MDs), the investor to ask (Investment), a death's claim (MD).
  'funding.investmentMaturing': { manualDone: true },
  'funding.investmentAskInvestor': { manualDone: false },
  'funding.investorDeath': { manualDone: true },
  // Stage 7 · D4: an investment running at go-live to confirm against the old register (Accounts).
  'funding.openingInvestmentToConfirm': { manualDone: false },
  // Stage 7 · E: an approval refused for want of money — the Banker raises it (closed by hand once raised).
  'funding.shortfall': { manualDone: true },
  // Stage 8 · A: a payout prepared and unchecked for 1 h (Accounts) / 2 h (OH); closes when checked or cancelled.
  'payout.unchecked': { manualDone: false },
  // Stage 8 · C: a reopened day to correct and re-sign (Accounts); closes when the day is locked again.
  'close.reopened': { manualDone: false },
  // Stage 8 · E: an unusual-pattern flag for Compliance to decide; closes when decided.
  'compliance.flag': { manualDone: false },
  // Stage 8 · F: a customer's re-KYC falls due within 30 days (Compliance); closes when the re-KYC is recorded.
  'compliance.rekycDue': { manualDone: false },
  // Stage 8 · F: a reported death for the OH to confirm.
  'compliance.deathToConfirm': { manualDone: false },
  // Stage 9 · A
  'hr.changeToApprove': { manualDone: false },
  'hr.bankToVerify': { manualDone: false },
  // Stage 9 · B
  'hr.outsidePunch': { manualDone: false },
  // Stage 9 · C
  'hr.leaveToDecide': { manualDone: false },
  // Stage 9 · D
  'hr.salaryToApprove': { manualDone: false },
  'hr.payrollStep': { manualDone: false },
  // Stage 9 · E
  'hr.incentiveStep': { manualDone: false },
  // Stage 9 · F
  'hr.advanceStep': { manualDone: false },
  'hr.claimToDecide': { manualDone: false },
  'hr.exitClearance': { manualDone: false },
  'hr.settlementStep': { manualDone: false },
  // Stage 10 · A
  'ai.typePaused': { manualDone: false },
  // Stage 10 · B: new risk signals for a role (one item a day).
  'ai.newSignals': { manualDone: false },
  // Stage 11 · A: a gateway payment for Accounts to post (or to place, when it names no live loan).
  'online.toCheck': { manualDone: false },
  // Stage 11 · B: a refund to decide; a dispute the gateway reported.
  'online.refundToDecide': { manualDone: false },
  'online.dispute': { manualDone: false },
  // Stage 11 · C: a WhatsApp message that failed (Collection follows up); a Meta template rejected or paused (IT).
  'whatsapp.failed': { manualDone: true },
  'whatsapp.templateRejected': { manualDone: false },
  // Stage 11 · D: a customer's WhatsApp message for a team.
  'whatsapp.inbound': { manualDone: false },
  'ai.photoHeld': { manualDone: false },
  /** C: a TAKEOVER_LOSS request waits for the MD(s). */
  'takeover.lossToDecide': { manualDone: false },
  /** C: an approved loss is handed to legal recovery (until Stage 6's openRecoveryCaseFromTakeover). */
  'takeover.recoveryHandOff': { manualDone: true },
  /** D: the new lender's repayment is due. */
  'takeover.fundingRepaymentDue': { manualDone: false },
  /** D: the repayment is late (one per level; repeats every 6 h — DV 5.159–5.161). */
  'takeover.fundingRepaymentLate': { manualDone: false },
  /** D: the funding is repaid per takeoverFunding.commitment — hand the gold to the new lender. */
  'takeover.fundingHandOverReady': { manualDone: false },
  /** E: a takeover running at go-live waits for the OH to confirm it. */
  'takeover.openingToConfirm': { manualDone: false },
  /** B: information to Accounts — an MMGC bank account was marked unavailable. */
  'ledger.bankAccountUnavailable': { manualDone: true },
} as const satisfies Record<string, { manualDone: boolean }>;
export type ActionItemKind = keyof typeof ACTION_ITEM_KINDS;

const isRegisteredKind = (kind: string): kind is ActionItemKind => Object.hasOwn(ACTION_ITEM_KINDS, kind);
/** Whether a person may mark this kind of item done by hand (unknown kinds: no). */
export const isManuallyCompletable = (kind: string): boolean => isRegisteredKind(kind) && ACTION_ITEM_KINDS[kind].manualDone;

/** Raises a My-actions item. Returns null when an open item with the same dedupeKey already exists. */
export async function createActionItem(db: DbOrTx, input: ActionItemInput): Promise<{ id: string } | null> {
  if (!ACTION_ITEM_KIND_PATTERN.test(input.kind)) throw new Error(`Bad action item kind: ${input.kind}`);
  if (!isRegisteredKind(input.kind)) throw new Error(`Action item kind ${input.kind} is not registered in ACTION_ITEM_KINDS`);
  if (!input.assigneeStaffId && !input.assigneeRole) throw new Error('An action item needs a person or a role');
  const [row] = await db
    .insert(actionItems)
    .values({
      kind: input.kind,
      assigneeStaffId: input.assigneeStaffId ?? null,
      assigneeRole: input.assigneeRole ?? null,
      branchId: input.branchId ?? null,
      entityType: input.entityType ?? null,
      entityId: input.entityId ?? null,
      href: input.href ?? null,
      params: (toAuditJson(input.params ?? {}) as Record<string, unknown>) ?? {},
      dedupeKey: input.dedupeKey ?? null,
      dueAt: input.dueAt ?? null,
    })
    .onConflictDoNothing()
    .returning({ id: actionItems.id });
  return row ?? null;
}

/**
 * Refreshes the params of the OPEN item with this dedupe key (e.g. a retry count and the newest failure reference), so
 * the item never shows stale details while its first copy stays open. No-op when none is open.
 */
export async function refreshOpenActionItemParams(db: DbOrTx, dedupeKey: string, params: Record<string, unknown>): Promise<void> {
  await db.update(actionItems).set({ params: (toAuditJson(params) as Record<string, unknown>) ?? {} })
    .where(and(eq(actionItems.dedupeKey, dedupeKey), isNull(actionItems.doneAt)));
}

function reaches(actor: Actor) {
  const allBranch = actor.roles.filter((r) => ALL_BRANCH_ROLES.has(r));
  const branchOnly = actor.roles.filter((r) => !ALL_BRANCH_ROLES.has(r));
  const conds = [eq(actionItems.assigneeStaffId, actor.staffId)];
  if (allBranch.length) conds.push(inArray(actionItems.assigneeRole, allBranch));
  if (branchOnly.length) {
    conds.push(and(
      inArray(actionItems.assigneeRole, branchOnly),
      or(isNull(actionItems.branchId), eq(actionItems.branchId, actor.branchId)),
    )!);
  }
  return or(...conds)!;
}

/** Open items for the actor (own + role items), oldest deadline first, then oldest. */
export async function listMyActionItems(db: DbOrTx, actor: Actor, opts: { limit?: number } = {}): Promise<ActionItemRow[]> {
  const rows = await db
    .select({
      id: actionItems.id, kind: actionItems.kind, href: actionItems.href, params: actionItems.params,
      entityType: actionItems.entityType, entityId: actionItems.entityId, dueAt: actionItems.dueAt, createdAt: actionItems.createdAt,
    })
    .from(actionItems)
    .where(and(isNull(actionItems.doneAt), reaches(actor)))
    .orderBy(sql`${actionItems.dueAt} ASC NULLS LAST`, asc(actionItems.createdAt))
    .limit(Math.min(Math.max(opts.limit ?? 100, 1), 500));
  return rows.map((r) => ({ ...r, params: (r.params ?? {}) as Record<string, unknown>, manualDone: isManuallyCompletable(r.kind) }));
}

/**
 * Marks one item done by hand, if it reaches the actor (false otherwise: already done, or not theirs). Only kinds
 * declared manualDone may be closed this way (ValidationError for an alert that closes when its condition clears).
 * Every manual close is audited 'actionItem.completed' with the kind and the entity.
 */
export async function completeActionItem(db: DbOrTx, actor: Actor, id: string): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [item] = await tx
      .select({ id: actionItems.id, kind: actionItems.kind, entityType: actionItems.entityType, entityId: actionItems.entityId })
      .from(actionItems)
      .where(and(eq(actionItems.id, id), isNull(actionItems.doneAt), reaches(actor)))
      .for('update');
    if (!item) return false;
    if (!isManuallyCompletable(item.kind)) {
      throw new ValidationError('This item closes by itself once the problem is fixed. Open it to see what is needed.');
    }
    await tx.update(actionItems).set({ doneAt: sql`now()`, doneBy: actor.staffId }).where(eq(actionItems.id, item.id));
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'actionItem.completed', entityType: 'action_item', entityId: item.id,
      after: { kind: item.kind, entityType: item.entityType, entityId: item.entityId }, ip: actor.ip,
    });
    return true;
  });
}

/** System close (e.g. the complaint was resolved, the document replaced). Returns how many were closed. */
export async function completeActionItemsByDedupeKey(db: DbOrTx, dedupeKey: string, doneBy: string | null = null): Promise<number> {
  const r = await db
    .update(actionItems)
    .set({ doneAt: sql`now()`, doneBy })
    .where(and(eq(actionItems.dedupeKey, dedupeKey), isNull(actionItems.doneAt)))
    .returning({ id: actionItems.id });
  return r.length;
}

/** Stage 4: every custody / insurance My-actions kind (registered above; messages in custody.json / insurance.json). */
export const STAGE4_ACTION_ITEM_KINDS = (Object.keys(ACTION_ITEM_KINDS) as ActionItemKind[]).filter((k) => k.startsWith('custody.') || k.startsWith('insurance.'));

/** Stage 3b: every servicing / purchase / EMI / policy My-actions kind (registered above). */
export const STAGE3B_ACTION_ITEM_KINDS = [
  'payments.backdateApproved', 'payments.creditHeld', 'closing.pledgeReleaseNeeded', 'renewal.due', 'renewal.topUpOffer', 'purchase.consentToConfirm',
  'emi.overdue', 'policies.dailyReport', 'documents.generationFailed', 'payments.importedSchemeAssigned',
] as const satisfies readonly ActionItemKind[];

/** Stage 5: every takeover / takeover-funding My-actions kind (registered above). */
export const STAGE5_ACTION_ITEM_KINDS = [
  'takeover.settingsMissing',
  'takeover.receiptToConfirm',
  'takeover.lenderToApprove',
  'lenders.accountToVerify',
  'takeover.confirmWithLender',
  'takeover.transferFailed',
  'takeover.collectionDue',
  'takeover.collectionMismatch',
  'takeover.reappraisalDue',
  'takeover.conversionDue',
  'takeover.conversionToConfirm',
  'takeover.shortfall',
  'takeover.lenderDelay',
  'takeover.moneyAtRiskOverdue',
  'takeover.backOutDue',
  'takeover.backOutGoldReturn',
  'takeover.fundingExcessRefund',
  'takeover.approvalLapsed',
  'takeover.lawyerLetter',
  'takeover.lossToDecide',
  'takeover.recoveryHandOff',
  'takeover.fundingRepaymentDue',
  'takeover.fundingRepaymentLate',
  'takeover.fundingHandOverReady',
  'takeover.openingToConfirm',
  'ledger.bankAccountUnavailable',
] as const satisfies readonly ActionItemKind[];
/** Stage 6 · live gold value. */
export const STAGE6_ACTION_ITEM_KINDS = [
  'risk.bandTask', 'risk.bandTaskCopy', 'risk.topBand', 'risk.settingsMissing', 'risk.rateMissing', 'risk.valueUnknown', 'risk.bandChanges', 'collection.carriedOver', 'collection.promiseBroken', 'collection.promiseBrokenCopy', 'collection.manyPromises', 'collection.paymentTrace', 'reminders.templateMissing', 'reminders.unsent',
  'collection.marginApprove', 'collection.marginSend', 'collection.marginNear', 'collection.marginLapsed', 'collection.marginSettings', 'collection.recoveryStep', 'collection.recoveryShortfall',
] as const satisfies readonly ActionItemKind[];
/** Stage 7 · funding, treasury and profit. Grows with each Stage 7 part. */
export const STAGE7_ACTION_ITEM_KINDS = [
  'funding.ipmKycToVerify', 'funding.ipmAccountToVerify', 'funding.ipmReviewDue', 'funding.institutionToApprove', 'funding.rateCardToApprove',
  'funding.pledgeToDeliver', 'funding.pledgeReceiptToConfirm', 'funding.pledgeGapToAccept', 'funding.pledgeMoneyToConfirm', 'funding.pledgeWeightDifference',
  'funding.pledgeReleaseToPay', 'funding.pledgeReleasePaymentToConfirm', 'funding.pledgeGoldToCollect', 'funding.pledgeReleaseForClosing',
  'funding.pledgeDueSoon', 'funding.pledgeDuePlanNeeded', 'funding.pledgeOverdue', 'funding.pledgeLapsed', 'funding.pledgeGoldNotBack', 'funding.pledgeInterestToConfirm',
  'funding.pledgeRenewalToConfirm', 'funding.pledgeNotice', 'funding.pledgeMarginCallToDecide', 'funding.pledgeMarginCallToResolve',
  'funding.pledgeOpeningToConfirm', 'funding.pledgeOpeningDifferences', 'funding.pledgeOpeningToSignOff',
  'funding.pledgePartReleaseToPay', 'funding.pledgePartReleasePaymentToConfirm', 'funding.pledgeComplaint', 'funding.pledgeComplaintLetter', 'funding.pledgeComplaintToSend', 'funding.pledgeComplaintToResolve',
  'funding.ipmStatementToSend', 'funding.ipmStatementToConfirm', 'funding.ipmStatementDisputed', 'funding.optimiserRecommendations',
  'funding.investorKycToVerify', 'funding.investorAccountToVerify', 'funding.investmentToConfirm',
  'funding.investorPayoutRunToPay', 'funding.investorPaymentToConfirm', 'funding.investmentMaturing', 'funding.investmentAskInvestor', 'funding.investorDeath',
  'funding.openingInvestmentToConfirm', 'funding.shortfall',
] as const satisfies readonly ActionItemKind[];
