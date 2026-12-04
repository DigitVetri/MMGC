'use server';
// Owner: Stage 5 track C. Server actions: send the runner, start the re-appraisal, prepare the loan conversion, confirm it.
import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import { parseRupees } from '@mmgc/domain';
import { ValidationError } from '@mmgc/platform';
import {
  acceptCollectionDifference, completeCollectionDifference, completeTakeoverLoss, confirmConversion, handBackTakeoverGold, recordBackOutRepayment, convertToLoan, convertToSale, recordBackOut, requestShortfallException,
  requestTakeoverLoss, startCollection, startReappraisal,
} from '@mmgc/takeovers';
import type { ActionState } from '@/lib/action-state';
import { gatedAction, str } from '@/server/action';

const msg = async (key: string) => ({ message: (await getTranslations('takeoverConversion'))(`done.${key}`) });
const refresh = (id: string) => { revalidatePath(`/takeovers/${id}`); revalidatePath('/takeovers'); revalidatePath('/takeovers/money-at-risk'); };

export async function startCollectionAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'takeover.convert', idempotency: { form: fd, action: 'takeover.collection.start' } }, async (u, db) => {
    const second = str(fd, 'secondStaffId');
    await startCollection(db, u.actor, { takeoverId: str(fd, 'takeoverId'), runnerStaffId: str(fd, 'runnerStaffId'), secondStaffId: second === '' ? null : second });
    refresh(str(fd, 'takeoverId'));
    return msg('runnerSent');
  });
}

export async function startReappraisalAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'takeover.convert', idempotency: { form: fd, action: 'takeover.reappraisal.start' } }, async (u, db) => {
    await startReappraisal(db, u.actor, { takeoverId: str(fd, 'takeoverId'), appraiserStaffId: str(fd, 'appraiserStaffId') });
    refresh(str(fd, 'takeoverId'));
    return msg('reappraisalStarted');
  });
}

export async function convertToLoanAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'takeover.convert', idempotency: { form: fd, action: 'takeover.convert.loan' } }, async (u, db) => {
    const [schemeId, schemeVersion] = str(fd, 'scheme').split(':');
    const jewelIds = fd.getAll('jewelIds').map(String).filter(Boolean);
    if (jewelIds.length === 0) throw new ValidationError('Choose at least one jewel for this loan.', { jewelIds: 'Choose the jewels' });
    const part = str(fd, 'receivableRupees');
    let receivablePaise: string | null = null;
    if (part !== '') {
      try { receivablePaise = parseRupees(part).toString(); } catch { throw new ValidationError('Enter the amount in rupees, like 30000.', { receivableRupees: 'Amount in rupees' }); }
    }
    await convertToLoan(db, u.actor, {
      takeoverId: str(fd, 'takeoverId'), appraisalId: str(fd, 'appraisalId'), jewelIds, schemeId, schemeVersion: Number(schemeVersion), extraCashPaise: '0', receivablePaise,
    });
    refresh(str(fd, 'takeoverId'));
    return msg('prepared');
  });
}

/** The whole re-appraised gold sold to MMGC: starts its gold purchase (consent, approval and payout on the purchase screen). */
export async function convertToSaleAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'takeover.convert', idempotency: { form: fd, action: 'takeover.convert.sale' } }, async (u, db) => {
    await convertToSale(db, u.actor, { takeoverId: str(fd, 'takeoverId'), appraisalId: str(fd, 'appraisalId'), jewelIds: str(fd, 'jewelIds').split(',') });
    refresh(str(fd, 'takeoverId'));
    revalidatePath('/purchases');
    return msg('saleStarted');
  });
}

export async function confirmConversionAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'takeover.conversion.confirm', idempotency: { form: fd, action: 'takeover.convert.confirm' } }, async (u, db) => {
    await confirmConversion(db, u.actor, { conversionDraftId: str(fd, 'draftId') });
    refresh(str(fd, 'takeoverId'));
    return msg('confirmed');
  });
}

export async function backOutAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'takeover.backOut', idempotency: { form: fd, action: 'takeover.backOut' } }, async (u, db) => {
    await recordBackOut(db, u.actor, { takeoverId: str(fd, 'takeoverId'), reason: str(fd, 'reason') });
    refresh(str(fd, 'takeoverId'));
    return msg('backedOut');
  });
}

export async function backOutRepaymentAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'takeover.backOut', idempotency: { form: fd, action: 'takeover.backOut.repay' } }, async (u, db) => {
    const r = await recordBackOutRepayment(db, u.actor, { takeoverId: str(fd, 'takeoverId'), expectedTotalPaise: str(fd, 'expectedTotalPaise'), mode: str(fd, 'mode') === 'BANK' ? 'BANK' : 'CASH',
      bankAccountId: str(fd, 'bankAccountId') || null, reference: str(fd, 'reference') || null, proofDocumentId: str(fd, 'proofDocumentId') || null,
    });
    refresh(str(fd, 'takeoverId'));
    return msg(r.moneyAtRiskClosed ? 'backOutRepaidClosed' : 'backOutRepaid');
  });
}

export async function handBackGoldAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'custody.handover.give', idempotency: { form: fd, action: 'takeover.backOut.handBack' } }, async (u, db) => {
    await handBackTakeoverGold(db, u.actor, { takeoverId: str(fd, 'takeoverId'), witnessStaffId: str(fd, 'witnessStaffId') });
    refresh(str(fd, 'takeoverId'));
    return msg('handBackStarted');
  });
}

export async function requestLossAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'takeover.loss.request', idempotency: { form: fd, action: 'takeover.loss.request' } }, async (u, db) => {
    await requestTakeoverLoss(db, u.actor, { takeoverId: str(fd, 'takeoverId'), cause: str(fd, 'cause'), reason: str(fd, 'reason') });
    refresh(str(fd, 'takeoverId'));
    return msg('lossRequested');
  });
}

export async function acceptDifferenceAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'takeover.convert', idempotency: { form: fd, action: 'takeover.difference.request' } }, async (u, db) => {
    await acceptCollectionDifference(db, u.actor, { takeoverId: str(fd, 'takeoverId'), reason: str(fd, 'reason') });
    refresh(str(fd, 'takeoverId'));
    return msg('requestRaised');
  });
}

export async function shortfallAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'takeover.convert', idempotency: { form: fd, action: 'takeover.shortfall.request' } }, async (u, db) => {
    let paise: string;
    try { paise = parseRupees(str(fd, 'amountRupees')).toString(); } catch { throw new ValidationError('Enter the amount in rupees, like 5000.', { amountRupees: 'Amount in rupees' }); }
    await requestShortfallException(db, u.actor, { takeoverId: str(fd, 'takeoverId'), shortfallPaise: paise, reason: str(fd, 'reason') });
    refresh(str(fd, 'takeoverId'));
    return msg('requestRaised');
  });
}

/** Carries out an approved exception / loss request (completion by SERVICE). */
export async function applyApprovalAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'takeover.view', idempotency: { form: fd, action: 'takeover.request.apply' } }, async (u, db) => {
    const requestId = str(fd, 'requestId');
    if (str(fd, 'type') === 'TAKEOVER_LOSS') await completeTakeoverLoss(db, u.actor, { requestId });
    else await completeCollectionDifference(db, u.actor, { requestId });
    refresh(str(fd, 'takeoverId'));
    return msg('applied');
  });
}
