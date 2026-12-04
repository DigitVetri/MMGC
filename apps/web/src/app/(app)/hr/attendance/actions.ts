'use server';
// Stage 9 · B: punches, outside-area decisions, month lock, branch location.
import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import { decideOutsidePunch, lockAttendanceMonth, punch, setBranchLocation } from '@mmgc/hrms';
import type { ActionState } from '@/lib/action-state';
import { gatedAction, str } from '@/server/action';

const msg = async (k: string, v?: Record<string, string>) => (await getTranslations('hr.attendance'))(k, v);

export async function punchAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'attendance.self', idempotency: { form: fd, action: 'attendance.punch' } }, async (u, db) => {
    const r = await punch(db, u.actor, {
      kind: str(fd, 'kind') === 'OUT' ? 'OUT' : 'IN', deviceAt: str(fd, 'deviceAt'), latitude: Number(str(fd, 'latitude')), longitude: Number(str(fd, 'longitude')),
      accuracyM: Number(str(fd, 'accuracyM')), photoKey: str(fd, 'photoKey'), clientEventId: str(fd, 'clientEventId'), outsideReason: str(fd, 'outsideReason') || null,
    });
    revalidatePath('/me/attendance');
    return { message: await msg(r.flags.length ? 'punchedFlagged' : 'punched', { flags: r.flags.map((f) => f.toLowerCase().replace(/_/g, ' ')).join(', ') }) };
  });
}
export async function decideOutsideAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ idempotency: { form: fd, action: 'attendance.outside' } }, async (u, db) => {
    await decideOutsidePunch(db, u.actor, { eventId: str(fd, 'eventId'), approve: str(fd, 'decision') === 'APPROVE' });
    revalidatePath('/hr/attendance'); return { message: await msg('decided') };
  });
}
export async function lockMonthAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'attendance.lock', idempotency: { form: fd, action: 'attendance.lock' } }, async (u, db) => {
    await lockAttendanceMonth(db, u.actor, str(fd, 'month'));
    revalidatePath('/hr/attendance'); return { message: await msg('locked') };
  });
}
export async function branchLocationAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'attendance.branchLocation', idempotency: { form: fd, action: 'attendance.branchLocation' } }, async (u, db) => {
    await setBranchLocation(db, u.actor, { branchId: str(fd, 'branchId'), latitude: Number(str(fd, 'latitude')), longitude: Number(str(fd, 'longitude')) });
    revalidatePath('/hr/attendance'); return { message: await msg('locationSaved') };
  });
}
