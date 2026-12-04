'use server';
// Stage 9 · F: advances (ask, decide, pay by two people), claims (submit, decide), exits (mark, clear, settle, approve, pay).
import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import { approveSettlement, clearExit, decideAdvance, decideClaim, markExit, payAdvance, paySettlement, prepareSettlement, requestAdvance, submitClaim } from '@mmgc/hrms';
import type { ActionState } from '@/lib/action-state';
import { gatedAction, str } from '@/server/action';

const money = async (k: string) => (await getTranslations('hr.money'))(k);
const exits = async (k: string) => (await getTranslations('hr.exits'))(k);
const back = () => { revalidatePath('/me/claims'); revalidatePath('/hr/advances'); revalidatePath('/hr/exits', 'layout'); };

export async function requestAdvanceAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'attendance.self', idempotency: { form: fd, action: 'advance.request' } }, async (u, db) => {
    await requestAdvance(db, u.actor, { rupees: str(fd, 'rupees'), months: Number(str(fd, 'months')), reason: str(fd, 'reason') });
    back(); return { message: await money('asked') };
  });
}
export async function decideAdvanceAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'advances.decide', idempotency: { form: fd, action: 'advance.decide' } }, async (u, db) => {
    await decideAdvance(db, u.actor, { advanceId: str(fd, 'id'), approve: str(fd, 'decision') === 'APPROVE', note: str(fd, 'note') || null });
    back(); return { message: await money('decided') };
  });
}
export async function payAdvanceAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'advances.pay', idempotency: { form: fd, action: 'advance.pay' } }, async (u, db) => {
    const id = str(fd, 'id');
    if (str(fd, 'step') === 'check') await payAdvance(db, u.actor, { advanceId: id, step: 'check', reference: str(fd, 'reference') });
    else await payAdvance(db, u.actor, { advanceId: id, step: 'prepare', fromAccountId: str(fd, 'fromAccountId') });
    back(); return { message: await money(str(fd, 'step') === 'check' ? 'paid' : 'prepared') };
  });
}
export async function submitClaimAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'attendance.self', idempotency: { form: fd, action: 'claim.submit' } }, async (u, db) => {
    await submitClaim(db, u.actor, { category: str(fd, 'category'), spentOn: str(fd, 'spentOn'), rupees: str(fd, 'rupees'), billNo: str(fd, 'billNo') || null, note: str(fd, 'note') });
    back(); return { message: await money('claimed') };
  });
}
export async function decideClaimAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'claims.decide', idempotency: { form: fd, action: 'claim.decide' } }, async (u, db) => {
    await decideClaim(db, u.actor, { claimId: str(fd, 'id'), approve: str(fd, 'decision') === 'APPROVE', note: str(fd, 'note') || null });
    back(); return { message: await money('decided') };
  });
}
export async function markExitAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'exits.manage', idempotency: { form: fd, action: 'exit.mark' } }, async (u, db) => {
    await markExit(db, u.actor, { employeeId: str(fd, 'employeeId'), kind: str(fd, 'kind'), lastDay: str(fd, 'lastDay'), reason: str(fd, 'reason') });
    back(); return { message: await exits('marked') };
  });
}
export async function clearExitAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'exits.clear', idempotency: { form: fd, action: 'exit.clear' } }, async (u, db) => {
    await clearExit(db, u.actor, { exitId: str(fd, 'exitId'), desk: str(fd, 'desk'), note: str(fd, 'note') || null });
    back(); return { message: await exits('cleared') };
  });
}
export async function prepareSettlementAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'exits.settle', idempotency: { form: fd, action: 'exit.settle' } }, async (u, db) => {
    const items = str(fd, 'items').split('\n').map((l) => l.trim()).filter(Boolean).map((l) => {
      const [sign = '+', label = '', rupees = '0'] = l.split('|').map((x) => x.trim());
      return { kind: sign.startsWith('-') || sign.startsWith('−') ? 'DEDUCT' as const : 'EARN' as const, label, rupees };
    });
    await prepareSettlement(db, u.actor, { exitId: str(fd, 'exitId'), items });
    back(); return { message: await exits('settlementPrepared') };
  });
}
export async function approveSettlementAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'exits.approve', idempotency: { form: fd, action: 'exit.approve' } }, async (u, db) => {
    await approveSettlement(db, u.actor, { exitId: str(fd, 'exitId') });
    back(); return { message: await exits('approved') };
  });
}
export async function paySettlementAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'exits.pay', idempotency: { form: fd, action: 'exit.pay' } }, async (u, db) => {
    const exitId = str(fd, 'exitId');
    if (str(fd, 'step') === 'check') await paySettlement(db, u.actor, { exitId, step: 'check', reference: str(fd, 'reference') });
    else await paySettlement(db, u.actor, { exitId, step: 'prepare', fromAccountId: str(fd, 'fromAccountId') });
    back(); return { message: await exits(str(fd, 'step') === 'check' ? 'paid' : 'payPrepared') };
  });
}
