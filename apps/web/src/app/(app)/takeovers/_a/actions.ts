'use server';
// Owner: Stage 5 track A. Server actions of the takeover screens (start, lender loans, receipts, submit / resubmit,
// reopen after a return, cancel, enquiries). I6: each keyed, in one transaction. Customer text (a CID) is posted only.
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { parseGrams, parseRupees } from '@mmgc/domain';
import { ValidationError } from '@mmgc/platform';
import {
  addLenderLoan, cancelTakeover, confirmReceipt, findTakeoverCustomer, recordEnquiry, removeLenderLoan, reopenReturnedTakeover,
  resubmitTakeover, startTakeover, submitTakeover,
} from '@mmgc/takeovers';
import type { ActionState } from '@/lib/action-state';
import { gatedAction, int, str } from '@/server/action';

const done = async (id: string, key: string) => {
  revalidatePath(`/takeovers/${id}`);
  revalidatePath('/takeovers');
  return { message: (await getTranslations('takeovers'))(`done.${key}`) };
};
const opt = (fd: FormData, k: string) => (str(fd, k).trim() === '' ? null : str(fd, k).trim());
const paise = (fd: FormData, k: string, field: string) => {
  const v = opt(fd, k);
  if (v === null) return null;
  try { return parseRupees(v).toString(); } catch { throw new ValidationError('Enter the amount in rupees, like 45000 or 45000.50.', { [field]: 'Amount in rupees' }); }
};
const mg = (fd: FormData, k: string, field: string) => {
  const v = opt(fd, k);
  if (v === null) return null;
  try { return Number(parseGrams(v)); } catch { throw new ValidationError('Enter the weight in grams, like 12.345.', { [field]: 'Weight in grams' }); }
};
const whole = (fd: FormData, k: string) => (opt(fd, k) === null ? null : Number.parseInt(str(fd, k), 10));
/** The lender's rate as % a month (1.5) → bps (150). */
const rateBps = (fd: FormData, k: string) => (opt(fd, k) === null ? null : Math.round(Number(str(fd, k)) * 100));

/** Customer by CID → the takeover is started and opens (only its opaque id in the URL). */
export async function startTakeoverAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'takeover.raise', idempotency: { form: fd, action: 'takeover.start' } }, async (u, db) => {
    const c = await findTakeoverCustomer(db, u.actor, str(fd, 'cid'));
    const { takeoverId } = await startTakeover(db, u.actor, {
      customerId: c.id, branchId: c.branchId, concernId: str(fd, 'concernId'), expectedOutcome: str(fd, 'expectedOutcome') || 'LOAN',
      referralPartnerId: null, switchReasonCode: opt(fd, 'switchReasonCode'), switchReasonNote: opt(fd, 'switchReasonNote'),
    });
    revalidatePath('/takeovers');
    redirect(`/takeovers/${takeoverId}`);
  });
}

export async function addLenderLoanAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const takeoverId = str(fd, 'takeoverId');
  return gatedAction({ permission: 'takeover.raise', idempotency: { form: fd, action: 'takeover.addLenderLoan' } }, async (u, db) => {
    await addLenderLoan(db, u.actor, {
      takeoverId, lenderId: str(fd, 'lenderId'), lenderLoanNo: opt(fd, 'lenderLoanNo'), loanDate: opt(fd, 'loanDate'), rateBpsPerMonth: rateBps(fd, 'ratePercent'),
      grossMg: mg(fd, 'grossGrams', 'grossGrams'), netMg: mg(fd, 'netGrams', 'netGrams'), itemCount: whole(fd, 'itemCount'),
      closingPaise: paise(fd, 'closingRupees', 'closingRupees'), lenderChargesPaise: paise(fd, 'chargesRupees', 'chargesRupees') ?? '0', jewels: [],
    });
    return done(takeoverId, 'lineAdded');
  });
}

export async function removeLenderLoanAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const takeoverId = str(fd, 'takeoverId');
  return gatedAction({ permission: 'takeover.raise', idempotency: { form: fd, action: 'takeover.removeLenderLoan' } }, async (u, db) => {
    await removeLenderLoan(db, u.actor, { lenderLoanId: str(fd, 'lenderLoanId') });
    return done(takeoverId, 'lineRemoved');
  });
}

export async function confirmReceiptAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const takeoverId = str(fd, 'takeoverId');
  return gatedAction({ permission: 'takeover.raise', idempotency: { form: fd, action: 'takeover.confirmReceipt' } }, async (u, db) => {
    await confirmReceipt(db, u.actor, {
      receiptId: str(fd, 'receiptId'), lenderLoanNo: str(fd, 'lenderLoanNo').trim(), loanDate: str(fd, 'loanDate'), grossMg: mg(fd, 'grossGrams', 'grossGrams'),
      netMg: mg(fd, 'netGrams', 'netGrams'), itemCount: whole(fd, 'itemCount'), closingPaise: paise(fd, 'closingRupees', 'closingRupees'),
      rateBpsPerMonth: rateBps(fd, 'ratePercent'),
    });
    return done(takeoverId, 'receiptConfirmed');
  });
}

export async function submitTakeoverAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const takeoverId = str(fd, 'takeoverId');
  return gatedAction({ permission: 'takeover.raise', idempotency: { form: fd, action: 'takeover.submit' } }, async (u, db) => {
    const input = { takeoverId, version: int(fd, 'version') };
    if (str(fd, 'again') === 'true') await resubmitTakeover(db, u.actor, input);
    else await submitTakeover(db, u.actor, input);
    return done(takeoverId, 'submitted');
  });
}

export async function reopenTakeoverAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const takeoverId = str(fd, 'takeoverId');
  return gatedAction({ permission: 'takeover.raise', idempotency: { form: fd, action: 'takeover.reopen' } }, async (u, db) => {
    await reopenReturnedTakeover(db, u.actor, { takeoverId, version: int(fd, 'version') });
    return done(takeoverId, 'reopened');
  });
}

export async function cancelTakeoverAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const takeoverId = str(fd, 'takeoverId');
  return gatedAction({ permission: 'takeover.cancel', idempotency: { form: fd, action: 'takeover.cancel' } }, async (u, db) => {
    await cancelTakeover(db, u.actor, { takeoverId, version: int(fd, 'version'), reason: str(fd, 'reason') });
    return done(takeoverId, 'cancelled');
  });
}

export async function recordEnquiryAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'takeover.raise', idempotency: { form: fd, action: 'takeover.enquiry' } }, async (u, db) => {
    await recordEnquiry(db, u.actor, {
      customerId: null, branchId: u.actor.branchId, lenderId: opt(fd, 'lenderId'), lenderName: opt(fd, 'lenderName'),
      amountPaise: paise(fd, 'amountRupees', 'amountRupees'), dropReasonCode: str(fd, 'dropReasonCode'), note: opt(fd, 'note'),
    });
    revalidatePath('/takeovers');
    return { message: (await getTranslations('takeovers'))('done.enquiry') };
  });
}
