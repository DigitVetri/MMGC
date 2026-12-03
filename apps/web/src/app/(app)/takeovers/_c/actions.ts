'use server';
// Owner: Stage 5 track C. Server actions: send the runner, start the re-appraisal, prepare the loan conversion, confirm it.
import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import { confirmConversion, convertToLoan, startCollection, startReappraisal } from '@mmgc/takeovers';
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
    await convertToLoan(db, u.actor, {
      takeoverId: str(fd, 'takeoverId'), appraisalId: str(fd, 'appraisalId'), jewelIds: str(fd, 'jewelIds').split(','),
      schemeId, schemeVersion: Number(schemeVersion), extraCashPaise: '0',
    });
    refresh(str(fd, 'takeoverId'));
    return msg('prepared');
  });
}

export async function confirmConversionAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'takeover.conversion.confirm', idempotency: { form: fd, action: 'takeover.convert.confirm' } }, async (u, db) => {
    await confirmConversion(db, u.actor, { conversionDraftId: str(fd, 'draftId') });
    refresh(str(fd, 'takeoverId'));
    return msg('confirmed');
  });
}
