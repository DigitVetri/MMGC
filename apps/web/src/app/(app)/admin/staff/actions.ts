'use server';
import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import {
  createStaff, resetStaffPasskeys, resetStaffPin, resetStaffTotp, setStaffActive, setStaffRoles, updateStaff,
} from '@mmgc/platform';
import type { ActionState } from '@/lib/action-state';
import { bool, gatedAction, str, strs } from '@/server/action';

const GATE = { permission: 'admin.staff.manage' } as const;
const details = (fd: FormData) => ({
  name: str(fd, 'name'),
  branchId: str(fd, 'branchId'),
  department: str(fd, 'department'),
  isDepartmentHead: bool(fd, 'isDepartmentHead'),
});

export async function createStaffAction(_p: ActionState, fd: FormData): Promise<ActionState<{ staffId: string; starterPin: string; name: string }>> {
  return gatedAction({ ...GATE, idempotency: { form: fd, action: 'staff.create' } }, async (user, db) => {
    const r = await createStaff(db, user.actor, { ...details(fd), mobile: str(fd, 'mobile'), roles: strs(fd, 'roles') });
    revalidatePath('/admin/staff');
    return { data: { ...r, name: str(fd, 'name') } };
  });
}

export async function updateStaffAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ ...GATE, idempotency: { form: fd, action: 'staff.update' } }, async (user, db) => {
    await updateStaff(db, user.actor, str(fd, 'staffId'), details(fd));
    revalidatePath('/admin/staff');
    return { message: (await getTranslations('common'))('saved') };
  });
}

export async function setRolesAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ ...GATE, idempotency: { form: fd, action: 'staff.setRoles' } }, async (user, db) => {
    await setStaffRoles(db, user.actor, str(fd, 'staffId'), strs(fd, 'roles'));
    revalidatePath('/admin/staff');
    return { message: (await getTranslations('staff'))('rolesSaved') };
  });
}

export async function setActiveAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ ...GATE, idempotency: { form: fd, action: 'staff.setActive' } }, async (user, db) => {
    const active = str(fd, 'active') === 'true';
    await setStaffActive(db, user.actor, str(fd, 'staffId'), active);
    revalidatePath('/admin/staff');
    const t = await getTranslations('staff');
    return { message: active ? t('activated') : t('deactivated') };
  });
}

export async function resetPinAction(_p: ActionState, fd: FormData): Promise<ActionState<{ starterPin: string }>> {
  return gatedAction({ ...GATE, idempotency: { form: fd, action: 'staff.resetPin' } }, async (user, db) => {
    const r = await resetStaffPin(db, user.actor, str(fd, 'staffId'));
    revalidatePath('/admin/staff');
    return { data: r };
  });
}

export async function resetTotpAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ ...GATE, idempotency: { form: fd, action: 'staff.resetTotp' } }, async (user, db) => {
    await resetStaffTotp(db, user.actor, str(fd, 'staffId'));
    revalidatePath('/admin/staff');
    return { message: (await getTranslations('staff'))('reset2faDone') };
  });
}

export async function resetPasskeysAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ ...GATE, idempotency: { form: fd, action: 'staff.resetPasskeys' } }, async (user, db) => {
    await resetStaffPasskeys(db, user.actor, str(fd, 'staffId'));
    revalidatePath('/admin/staff');
    return { message: (await getTranslations('staff'))('passkeysResetDone') };
  });
}
