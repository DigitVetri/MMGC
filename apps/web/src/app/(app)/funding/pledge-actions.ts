'use server';
// Stage 7 · B: pledge actions (the services check every rule, role, branch and person).
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { parseRupees } from '@mmgc/domain';
import {
  dismissRecommendation, readPledgeReceipt, type PledgeReceiptReader, type PledgeReceiptSuggestion,
  confirmPledgeInterestPayment, confirmPledgeRenewal, decideMarginCall, recordInstitutionNotice, recordPledgeInterestPayment, recordPledgeRenewal, resolvePledgeNotice,
  setPledgeDuePlan,
  applyPledgePartRelease, approvePledgeComplaintLetter, cancelPledgeChange, confirmPartReleasePayment, raisePledgeComplaint, recordPartReleasePayment,
  requestPledgeAmountChange, requestPledgePartRelease, resolvePledgeComplaint, sendPledgeComplaint,
  confirmPledgeOpening, registerPledgeOpening, rejectPledgeOpening, signOffPledgeOpening, signPledgeOpeningDifferences,
  acceptPledgeGap, applyPledgeApproval, applyPledgeRelease, cancelPledge, confirmPledgeMoney, confirmPledgeReceipt, confirmPledgeReleasePayment, proposePledge,
  recordPledgeReceipt, recordPledgeReleasePayment, requestPledgeRelease, startPledgeCollection, startPledgeDelivery,
} from '@mmgc/funding';
import { getAiProvider } from '@mmgc/ai';
import { ValidationError } from '@mmgc/platform';
import { getFilesS3 } from '@/server/documents';
import type { ActionState } from '@/lib/action-state';
import { gatedAction, str } from '@/server/action';

const opt = (fd: FormData, k: string) => str(fd, k).trim() || null;
const money = (fd: FormData, k: string): string => {
  try { return parseRupees(str(fd, k)).toString(); } catch { throw new ValidationError('Enter the amount in rupees.', { [k]: 'Enter the amount in rupees' }); }
};
const pct = (fd: FormData, k: string): number => {
  const n = Number(str(fd, k));
  if (!Number.isFinite(n) || n <= 0) throw new ValidationError('Enter a percentage.', { [k]: 'Enter a percentage' });
  return Math.round(n * 100);
};
const int = (fd: FormData, k: string): number => {
  const n = Number(str(fd, k));
  if (!Number.isInteger(n)) throw new ValidationError('Enter a whole number.', { [k]: 'Enter a whole number' });
  return n;
};
const path = (id: string) => `/funding/pledges/${id}`;
/** The phone's location from the shared GeoField (geoSchema JSON; the service validates it). */
const geoOf = (fd: FormData): unknown => {
  try { return JSON.parse(str(fd, 'geo')); } catch { return { status: 'UNAVAILABLE', reason: null }; }
};
const done = async (pledgeId: string) => {
  revalidatePath(path(pledgeId));
  return { message: (await getTranslations('funding.pledge'))('done') };
};

export async function proposePledgeAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'pledges.manage', idempotency: { form: fd, action: 'pledge.propose' } }, async (u, db) => {
    const r = await proposePledge(db, u.actor, {
      memberId: str(fd, 'memberId'), institutionBranchId: str(fd, 'institutionBranchId'), lotIds: fd.getAll('lotId').map(String).filter(Boolean),
      amountPaise: money(fd, 'amount'), tenureDays: int(fd, 'tenureDays'),
      rateBpsPerYear: str(fd, 'ratePct').trim() ? pct(fd, 'ratePct') : null, rateReason: opt(fd, 'rateReason'),
    });
    revalidatePath('/funding/pledges');
    redirect(path(r.pledgeId));
  });
}

type Perm = Parameters<typeof gatedAction>[0]['permission'];
async function run(fd: FormData, permission: Perm, action: string, fn: (u: { actor: never }, db: never, pledgeId: string) => Promise<unknown>): Promise<ActionState> {
  return gatedAction({ permission, idempotency: { form: fd, action } }, async (u, db) => {
    const pledgeId = str(fd, 'pledgeId');
    await fn(u as never, db as never, pledgeId);
    return done(pledgeId);
  });
}

export async function applyPledgeApprovalAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return run(fd, 'pledges.manage', 'pledge.applyApproval', (u, db, pledgeId) => applyPledgeApproval(db, u.actor, { pledgeId }));
}
export async function cancelPledgeAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return run(fd, 'pledges.view', 'pledge.cancel', (u, db, pledgeId) => cancelPledge(db, u.actor, { pledgeId, reason: str(fd, 'reason') }));
}
export async function confirmPledgeReceiptAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return run(fd, 'pledges.receipt.confirm', 'pledge.confirmReceipt', (u, db, pledgeId) => confirmPledgeReceipt(db, u.actor, { pledgeId }));
}
export async function acceptPledgeGapAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return run(fd, 'pledges.gap.accept', 'pledge.acceptGap', (u, db, pledgeId) => acceptPledgeGap(db, u.actor, { pledgeId, note: str(fd, 'reason') }));
}
export async function confirmPledgeMoneyAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return run(fd, 'pledges.money', 'pledge.money', (u, db, pledgeId) => confirmPledgeMoney(db, u.actor, { pledgeId, moneyInDate: str(fd, 'moneyInDate'), accountId: str(fd, 'accountId') }));
}
export async function requestPledgeReleaseAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return run(fd, 'pledges.manage', 'pledge.requestRelease', (u, db, pledgeId) => requestPledgeRelease(db, u.actor, { pledgeId, reason: str(fd, 'reason') }));
}
export async function applyPledgeReleaseAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return run(fd, 'pledges.manage', 'pledge.applyRelease', (u, db, pledgeId) => applyPledgeRelease(db, u.actor, { pledgeId }));
}
export async function confirmPledgeReleasePaymentAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return run(fd, 'pledges.money', 'pledge.confirmReleasePayment', (u, db, pledgeId) => confirmPledgeReleasePayment(db, u.actor, { pledgeId }));
}

export async function recordPledgeReceiptAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'pledges.manage', idempotency: { form: fd, action: 'pledge.receipt' } }, async (u, db) => {
    const pledgeId = str(fd, 'pledgeId');
    await recordPledgeReceipt(db, u.actor, {
      pledgeId, receiptFileKey: str(fd, 'receiptFileKey'), institutionPledgeNo: str(fd, 'institutionPledgeNo'), receiptDate: str(fd, 'receiptDate'),
      receivedPaise: money(fd, 'received'), rateBpsPerYear: pct(fd, 'ratePct'), chargesPaise: str(fd, 'charges').trim() ? money(fd, 'charges') : '0', dueDate: str(fd, 'dueDate'),
      institutionGrossGrams: str(fd, 'grossGrams'), institutionNetGrams: str(fd, 'netGrams'),
      institutionValuationPaise: str(fd, 'valuation').trim() ? money(fd, 'valuation') : null, nameOnReceipt: str(fd, 'nameOnReceipt'),
    });
    return done(pledgeId);
  });
}

export async function recordPledgeReleasePaymentAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'pledges.money', idempotency: { form: fd, action: 'pledge.releasePay' } }, async (u, db) => {
    const pledgeId = str(fd, 'pledgeId');
    await recordPledgeReleasePayment(db, u.actor, {
      pledgeId, paidOn: str(fd, 'paidOn'), interestPaise: money(fd, 'interest'), fromAccountId: str(fd, 'accountId'), paymentRef: str(fd, 'paymentRef'), slipFileKey: str(fd, 'slipFileKey'),
    });
    return done(pledgeId);
  });
}

export async function startPledgeDeliveryAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'custody.handover.give', idempotency: { form: fd, action: 'pledge.deliver' } }, async (u, db) => {
    const pledgeId = str(fd, 'pledgeId');
    await startPledgeDelivery(db, u.actor, { pledgeId, lotId: str(fd, 'lotId'), receiverStaffId: str(fd, 'staffId'), geo: geoOf(fd) });
    return done(pledgeId);
  });
}

export async function startPledgeCollectionAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'custody.handover.give', idempotency: { form: fd, action: 'pledge.collect' } }, async (u, db) => {
    const pledgeId = str(fd, 'pledgeId');
    await startPledgeCollection(db, u.actor, { pledgeId, lotId: str(fd, 'lotId'), carrierStaffId: str(fd, 'staffId'), geo: geoOf(fd) });
    return done(pledgeId);
  });
}

// ------------------------------------------------------------------------------------------------- Stage 7 · B2

export async function setPledgeDuePlanAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return run(fd, 'pledges.manage', 'pledge.duePlan', (u, db, pledgeId) => setPledgeDuePlan(db, u.actor, { pledgeId, plan: str(fd, 'plan'), note: opt(fd, 'note') }));
}
export async function recordPledgeRenewalAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return run(fd, 'pledges.manage', 'pledge.renewal', (u, db, pledgeId) => recordPledgeRenewal(db, u.actor, {
    pledgeId, newDueDate: str(fd, 'newDueDate'), newInstitutionPledgeNo: opt(fd, 'newPledgeNo'), receiptFileKey: str(fd, 'receiptFileKey'), note: opt(fd, 'note'),
    changeId: opt(fd, 'changeId'),
  }));
}
export async function confirmPledgeRenewalAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return run(fd, 'pledges.receipt.confirm', 'pledge.confirmRenewal', (u, db, pledgeId) => confirmPledgeRenewal(db, u.actor, {
    pledgeId, moneyDate: opt(fd, 'moneyDate'), accountId: opt(fd, 'accountId'), paymentRef: opt(fd, 'paymentRef'),
  }));
}
export async function recordPledgeInterestAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return run(fd, 'pledges.money', 'pledge.interest', (u, db, pledgeId) => recordPledgeInterestPayment(db, u.actor, {
    pledgeId, paidOn: str(fd, 'paidOn'), amountPaise: money(fd, 'amount'), fromAccountId: str(fd, 'accountId'), paymentRef: str(fd, 'paymentRef'), slipFileKey: str(fd, 'slipFileKey'),
  }));
}
export async function confirmPledgeInterestAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return run(fd, 'pledges.money', 'pledge.confirmInterest', (u, db, pledgeId) => confirmPledgeInterestPayment(db, u.actor, { pledgeId }));
}
export async function recordInstitutionNoticeAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return run(fd, 'pledges.manage', 'pledge.notice', (u, db, pledgeId) => {
    const base = { pledgeId, receivedOn: str(fd, 'receivedOn'), photoFileKey: str(fd, 'photoFileKey'), summary: str(fd, 'summary') };
    if (str(fd, 'kind') !== 'MARGIN_CALL') return recordInstitutionNotice(db, u.actor, { kind: 'NOTICE', ...base });
    const options = ['ADD_GOLD', 'PART_REPAY', 'RELEASE', 'OTHER'].filter((o) => fd.get(`opt_${o}`) === 'on')
      .map((o) => ({ option: o, costPaise: str(fd, `cost_${o}`).trim() ? money(fd, `cost_${o}`) : '0', note: opt(fd, `note_${o}`) }));
    return recordInstitutionNotice(db, u.actor, { kind: 'MARGIN_CALL', ...base, institutionDeadline: opt(fd, 'institutionDeadline'), shortfallPaise: money(fd, 'shortfall'), options });
  });
}
export async function decideMarginCallAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return run(fd, 'pledges.notice.decide', 'pledge.decideMarginCall', (u, db) => decideMarginCall(db, u.actor, { noticeId: str(fd, 'noticeId'), option: str(fd, 'option'), reason: str(fd, 'reason') }));
}
export async function resolvePledgeNoticeAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return run(fd, 'pledges.manage', 'pledge.resolveNotice', (u, db) => resolvePledgeNotice(db, u.actor, { noticeId: str(fd, 'noticeId'), resolution: str(fd, 'resolution') }));
}

// ------------------------------------------------------------------- B2b opening pledges (/funding/pledges/opening)

const OPENING = '/funding/pledges/opening';
const grams = (fd: FormData, k: string): number => {
  const v = str(fd, k).trim();
  if (!/^\d{1,6}(\.\d{1,3})?$/.test(v)) throw new ValidationError('Grams, up to 3 decimals.', { [k]: 'Grams, up to 3 decimals' });
  return Math.round(Number(v) * 1000);
};
const openingDone = async () => {
  revalidatePath(OPENING);
  return { message: (await getTranslations('funding.pledgeOpening'))('done') };
};

export async function registerPledgeOpeningAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'pledges.manage', idempotency: { form: fd, action: 'pledge.opening.register' } }, async (u, db) => {
    const lines = [0, 1, 2, 3, 4].filter((n) => str(fd, `loan${n}`).trim()).map((n) => ({ loanId: str(fd, `loan${n}`), grossMg: grams(fd, `gross${n}`), netMg: grams(fd, `net${n}`) }));
    await registerPledgeOpening(db, u.actor, {
      openingId: str(fd, 'openingId'), memberId: str(fd, 'memberId'), institutionBranchId: str(fd, 'institutionBranchId'), institutionPledgeNo: str(fd, 'institutionPledgeNo'),
      receiptDate: str(fd, 'receiptDate'), amountPaise: money(fd, 'amount'), rateBpsPerYear: pct(fd, 'ratePct'), interestMethod: str(fd, 'interestMethod'),
      minimumDays: int(fd, 'minimumDays'), dueDate: str(fd, 'dueDate'), goLiveDate: str(fd, 'goLiveDate'), accruedPaise: money(fd, 'accrued'),
      statementFileKey: str(fd, 'statementFileKey'), lines, registerNote: opt(fd, 'registerNote'), differences: opt(fd, 'differences'),
    });
    revalidatePath(OPENING);
    redirect(OPENING);
  });
}

const openingIn = (fd: FormData) => ({ openingId: str(fd, 'openingId'), version: int(fd, 'version') });
export async function confirmPledgeOpeningAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'pledges.receipt.confirm', idempotency: { form: fd, action: 'pledge.opening.confirm' } }, async (u, db) => {
    await confirmPledgeOpening(db, u.actor, openingIn(fd));
    return openingDone();
  });
}
export async function signPledgeOpeningDifferencesAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'pledges.opening.differences', idempotency: { form: fd, action: 'pledge.opening.differences' } }, async (u, db) => {
    await signPledgeOpeningDifferences(db, u.actor, openingIn(fd));
    return openingDone();
  });
}
export async function signOffPledgeOpeningAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'pledges.opening.signoff', idempotency: { form: fd, action: 'pledge.opening.signoff' } }, async (u, db) => {
    const r = await signOffPledgeOpening(db, u.actor, openingIn(fd));
    revalidatePath('/funding/pledges');
    revalidatePath(OPENING);
    redirect(path(r.pledgeId));
  });
}
export async function rejectPledgeOpeningAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'pledges.view', idempotency: { form: fd, action: 'pledge.opening.reject' } }, async (u, db) => {
    await rejectPledgeOpening(db, u.actor, { ...openingIn(fd), reason: str(fd, 'reason') });
    return openingDone();
  });
}

// ------------------------------------------------------------------- B2c amount changes, part releases, complaints

export async function requestPledgeAmountChangeAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return run(fd, 'pledges.manage', 'pledge.amountChange', (u, db, pledgeId) => requestPledgeAmountChange(db, u.actor, { pledgeId, newPrincipalPaise: money(fd, 'newAmount'), reason: str(fd, 'reason') }));
}
export async function requestPledgePartReleaseAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return run(fd, 'pledges.manage', 'pledge.partRelease', (u, db, pledgeId) => requestPledgePartRelease(db, u.actor, {
    pledgeId, lotIds: fd.getAll('lotId').map(String).filter(Boolean), repayPaise: money(fd, 'repay'), reason: str(fd, 'reason'),
  }));
}
export async function cancelPledgeChangeAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return run(fd, 'pledges.manage', 'pledge.cancelChange', (u, db) => cancelPledgeChange(db, u.actor, { changeId: str(fd, 'changeId'), reason: str(fd, 'reason') }));
}
export async function applyPledgePartReleaseAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return run(fd, 'pledges.manage', 'pledge.applyPartRelease', (u, db) => applyPledgePartRelease(db, u.actor, { changeId: str(fd, 'changeId') }));
}
export async function recordPartReleasePaymentAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return run(fd, 'pledges.money', 'pledge.partReleasePay', (u, db) => recordPartReleasePayment(db, u.actor, {
    changeId: str(fd, 'changeId'), paidOn: str(fd, 'paidOn'), accountId: str(fd, 'accountId'), paymentRef: str(fd, 'paymentRef'), slipFileKey: str(fd, 'slipFileKey'),
  }));
}
export async function confirmPartReleasePaymentAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return run(fd, 'pledges.money', 'pledge.partReleaseConfirm', (u, db) => confirmPartReleasePayment(db, u.actor, { changeId: str(fd, 'changeId') }));
}
export async function raisePledgeComplaintAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return run(fd, 'pledges.manage', 'pledge.complaint', (u, db, pledgeId) => raisePledgeComplaint(db, u.actor, {
    pledgeId, lotId: str(fd, 'lotId'), kind: str(fd, 'kind'), description: str(fd, 'description'), photoFileKey: opt(fd, 'photoFileKey'), letterText: str(fd, 'letterText'),
  }));
}
export async function approvePledgeComplaintLetterAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return run(fd, 'pledges.notice.decide', 'pledge.complaintLetter', (u, db) => approvePledgeComplaintLetter(db, u.actor, { complaintId: str(fd, 'complaintId') }));
}
export async function sendPledgeComplaintAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return run(fd, 'pledges.manage', 'pledge.complaintSent', (u, db) => sendPledgeComplaint(db, u.actor, { complaintId: str(fd, 'complaintId'), sentOn: str(fd, 'sentOn') }));
}
export async function resolvePledgeComplaintAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return run(fd, 'pledges.notice.decide', 'pledge.complaintResolve', (u, db) => resolvePledgeComplaint(db, u.actor, { complaintId: str(fd, 'complaintId'), resolution: str(fd, 'resolution') }));
}

/** B2d: the AI reads the stored receipt photo (pledging.operations.aiReadReceipts); suggestions only — nothing is saved. */
export async function readPledgeReceiptAction(pledgeId: string, fileKey: string): Promise<ActionState<PledgeReceiptSuggestion>> {
  return gatedAction<PledgeReceiptSuggestion>({ permission: 'pledges.manage', idempotency: false }, async (u, db) => {
    const data = await readPledgeReceipt(db, await getFilesS3(), u.actor, { pledgeId, fileKey }, getAiProvider(db) as unknown as PledgeReceiptReader | null);
    return { data };
  });
}

/** Stage 7 · C: not acting on a recommendation, with the reason (DV 7.165). */
export async function dismissRecommendationAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'pledges.optimiser', idempotency: { form: fd, action: 'optimiser.dismiss' } }, async (u, db) => {
    await dismissRecommendation(db, u.actor, { recommendationId: str(fd, 'recommendationId'), reason: str(fd, 'reason') });
    revalidatePath('/funding/pledges/optimiser');
    return { message: (await getTranslations('funding.optimiser'))('dismissed') };
  });
}
