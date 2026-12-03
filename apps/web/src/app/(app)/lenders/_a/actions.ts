'use server';
// Owner: Stage 5 track A. Lender list and lender page actions: add, approve, warning, active / inactive, payment accounts
// (record with the uploaded proof's key, verify, retire). I6: each keyed, in one transaction.
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import {
  addLender, approveLender, recordLenderAccount, retireLenderAccount, setLenderWarning, updateLender, verifyLenderAccount,
} from '@mmgc/takeovers';
import type { ActionState } from '@/lib/action-state';
import { bool, gatedAction, int, str } from '@/server/action';

const opt = (fd: FormData, k: string) => (str(fd, k).trim() === '' ? null : str(fd, k).trim());
const done = async (id: string, key: string) => {
  revalidatePath(`/lenders/${id}`);
  revalidatePath('/lenders');
  return { message: (await getTranslations('lenders'))(`done.${key}`) };
};

export async function addLenderAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'lenders.add', idempotency: { form: fd, action: 'lenders.add' } }, async (u, db) => {
    const hours = opt(fd, 'usualReleaseHours');
    const { lenderId } = await addLender(db, u.actor, {
      kind: str(fd, 'kind'), name: str(fd, 'name'), branchName: opt(fd, 'branchName'), town: opt(fd, 'town'), contactPhone: opt(fd, 'contactPhone'),
      isSource: bool(fd, 'isSource'), isNewLender: bool(fd, 'isNewLender'), usualReleaseHours: hours === null ? null : Number.parseInt(hours, 10),
    });
    revalidatePath('/lenders');
    redirect(`/lenders/${lenderId}`);
  });
}

export async function approveLenderAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const id = str(fd, 'lenderId');
  return gatedAction({ permission: 'lenders.approve', idempotency: { form: fd, action: 'lenders.approve' } }, async (u, db) => {
    await approveLender(db, u.actor, { lenderId: id, version: int(fd, 'version') });
    return done(id, 'approved');
  });
}

export async function setLenderWarningAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const id = str(fd, 'lenderId');
  return gatedAction({ permission: 'lenders.manage', idempotency: { form: fd, action: 'lenders.warning' } }, async (u, db) => {
    await setLenderWarning(db, u.actor, { lenderId: id, version: int(fd, 'version'), doNotTakeOver: str(fd, 'doNotTakeOver') === 'true', reason: opt(fd, 'reason') });
    return done(id, 'warningSaved');
  });
}

export async function setLenderStatusAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const id = str(fd, 'lenderId');
  return gatedAction({ permission: 'lenders.manage', idempotency: { form: fd, action: 'lenders.status' } }, async (u, db) => {
    await updateLender(db, u.actor, { lenderId: id, version: int(fd, 'version'), status: str(fd, 'status') });
    return done(id, 'statusSaved');
  });
}

export async function recordLenderAccountAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const id = str(fd, 'lenderId');
  return gatedAction({ permission: 'lenderAccounts.record', idempotency: { form: fd, action: 'lenderAccounts.record' } }, async (u, db) => {
    const kind = str(fd, 'kind');
    const base = { lenderId: id, holderName: str(fd, 'holderName'), proofFileKey: str(fd, 'proofFileKey') };
    await recordLenderAccount(db, u.actor, kind === 'UPI'
      ? { kind, ...base, upiId: str(fd, 'upiId') }
      : { kind: 'BANK', ...base, ifsc: str(fd, 'ifsc'), accountNumber: str(fd, 'accountNumber').replace(/\s+/g, ''), bankName: str(fd, 'bankName') });
    return done(id, 'accountRecorded');
  });
}

export async function verifyLenderAccountAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const id = str(fd, 'lenderId');
  return gatedAction({ permission: 'lenderAccounts.verify', idempotency: { form: fd, action: 'lenderAccounts.verify' } }, async (u, db) => {
    await verifyLenderAccount(db, u.actor, { accountId: str(fd, 'accountId') });
    return done(id, 'accountVerified');
  });
}

export async function retireLenderAccountAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const id = str(fd, 'lenderId');
  return gatedAction({ permission: 'lenderAccounts.record', idempotency: { form: fd, action: 'lenderAccounts.retire' } }, async (u, db) => {
    await retireLenderAccount(db, u.actor, { accountId: str(fd, 'accountId'), reason: str(fd, 'reason') });
    return done(id, 'accountRetired');
  });
}
