'use server';
// Owner: Stage 5 track D. Server actions: start the funding, file the commitment, record a repayment, start the delivery
// to the new lender (the receiver confirms it on the custody hand-over screen), decide a late funding.
import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import { parseRupees } from '@mmgc/domain';
import { ValidationError } from '@mmgc/platform';
import { decideLateFunding, handOverToNewLender, recordCommitment, recordFundingRepayment, refundFundingExcess, startFunding } from '@mmgc/takeovers';
import type { ActionState } from '@/lib/action-state';
import { gatedAction, str } from '@/server/action';

const msg = async (key: string) => ({ message: (await getTranslations('takeoverFunding'))(`done.${key}`) });
const refresh = (id: string) => { revalidatePath(`/takeovers/${id}`); revalidatePath('/takeovers/funding'); revalidatePath('/takeovers/money-at-risk'); };
const rupees = (fd: FormData, field: string): string => {
  try { return parseRupees(str(fd, field)).toString(); } catch { throw new ValidationError('Enter the amount in rupees.', { [field]: 'Enter the amount in rupees' }); }
};

export async function startFundingAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'takeoverFunding.manage', idempotency: { form: fd, action: 'takeover.funding.start' } }, async (u, db) => {
    await startFunding(db, u.actor, { takeoverId: str(fd, 'takeoverId'), newLenderId: str(fd, 'newLenderId'), expectedPaise: rupees(fd, 'expected'), expectedOn: str(fd, 'expectedOn') });
    refresh(str(fd, 'takeoverId'));
    return msg('started');
  });
}

export async function commitmentAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'takeoverFunding.manage', idempotency: { form: fd, action: 'takeover.funding.commitment' } }, async (u, db) => {
    await recordCommitment(db, u.actor, { fundingId: str(fd, 'fundingId'), documentId: str(fd, 'documentId') });
    refresh(str(fd, 'takeoverId'));
    return msg('commitment');
  });
}

export async function repaymentAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'takeoverFunding.repayment.record', idempotency: { form: fd, action: 'takeover.funding.repayment' } }, async (u, db) => {
    const r = await recordFundingRepayment(db, u.actor, {
      fundingId: str(fd, 'fundingId'), bankAccountId: str(fd, 'bankAccountId'), amountPaise: rupees(fd, 'amount'), mode: str(fd, 'mode'), utr: str(fd, 'utr'),
      proofDocumentId: str(fd, 'proofDocumentId'), businessDate: str(fd, 'businessDate'),
    });
    refresh(str(fd, 'takeoverId'));
    return msg(r.moneyAtRiskClosed ? 'closed' : r.final ? 'repaid' : 'partRepaid');
  });
}

export async function refundExcessAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'takeoverFunding.repayment.record', idempotency: { form: fd, action: 'takeover.funding.refundExcess' } }, async (u, db) => {
    const r = await refundFundingExcess(db, u.actor, { fundingId: str(fd, 'fundingId'), mode: 'BANK' });
    refresh(str(fd, 'takeoverId'));
    return { message: (await getTranslations('takeoverFunding'))('done.refundAsked', { ref: r.ref }) };
  });
}

export async function deliveryAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'custody.handover.give', idempotency: { form: fd, action: 'takeover.funding.delivery' } }, async (u, db) => {
    await handOverToNewLender(db, u.actor, { fundingId: str(fd, 'fundingId'), receiverStaffId: str(fd, 'receiverStaffId') });
    refresh(str(fd, 'takeoverId'));
    return msg('deliveryStarted');
  });
}

export async function decideLateAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'takeoverFunding.manage', idempotency: { form: fd, action: 'takeover.funding.late' } }, async (u, db) => {
    await decideLateFunding(db, u.actor, { fundingId: str(fd, 'fundingId'), action: str(fd, 'action'), note: str(fd, 'note') });
    refresh(str(fd, 'takeoverId'));
    return msg('decided');
  });
}
