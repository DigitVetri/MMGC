'use server';
// Stage 9 · C: apply, decide, cancel; HR credits the year and enters opening balances.
import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import { applyLeave, cancelLeave, creditLeaveYear, decideLeave, recordOpeningLeave } from '@mmgc/hrms';
import type { ActionState } from '@/lib/action-state';
import { gatedAction, str } from '@/server/action';

const msg = async (k: string, v?: Record<string, string>) => (await getTranslations('hr.leave'))(k, v);
const back = () => { revalidatePath('/me/leave'); revalidatePath('/hr/leave'); };

export async function applyLeaveAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'attendance.self', idempotency: { form: fd, action: 'leave.apply' } }, async (u, db) => {
    const r = await applyLeave(db, u.actor, { typeCode: str(fd, 'typeCode'), fromDate: str(fd, 'fromDate'), toDate: str(fd, 'toDate') || str(fd, 'fromDate'), halfDay: fd.get('halfDay') === 'on', reason: str(fd, 'reason') });
    back(); return { message: await msg('applied', { days: String(r.units / 2) }) };
  });
}
export async function decideLeaveAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'attendance.self', idempotency: { form: fd, action: 'leave.decide' } }, async (u, db) => {
    await decideLeave(db, u.actor, { requestId: str(fd, 'requestId'), approve: str(fd, 'decision') === 'APPROVE', note: str(fd, 'note') || null });
    back(); return { message: await msg('decided') };
  });
}
export async function cancelLeaveAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'attendance.self', idempotency: { form: fd, action: 'leave.cancel' } }, async (u, db) => {
    await cancelLeave(db, u.actor, { requestId: str(fd, 'requestId') });
    back(); return { message: await msg('cancelled') };
  });
}
export async function creditYearAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'leave.manage', idempotency: { form: fd, action: 'leave.credit' } }, async (u, db) => {
    const r = await creditLeaveYear(db, u.actor, Number(str(fd, 'year')));
    back(); return { message: await msg('credited', { n: String(r.rows) }) };
  });
}
export async function openingLeaveAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'leave.manage', idempotency: { form: fd, action: 'leave.opening' } }, async (u, db) => {
    await recordOpeningLeave(db, u.actor, { employeeId: str(fd, 'employeeId'), typeCode: str(fd, 'typeCode'), days: Number(str(fd, 'days')), note: str(fd, 'note') });
    back(); return { message: await msg('openingSaved') };
  });
}
