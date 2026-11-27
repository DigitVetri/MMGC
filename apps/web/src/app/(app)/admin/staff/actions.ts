'use server';
import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import {
  createStaff, resetStaffPasskeys, resetStaffPin, resetStaffTotp, setStaffActive, setStaffRoles, updateStaff,
} from '@mmgc/platform';
import type { ActionState } from '@/lib/action-state';
import { bool, runAction, str, strs } from '@/server/action';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';

const gate = () => requireUser({ permission: 'admin.staff.manage' });
const details = (fd: FormData) => ({
  name: str(fd, 'name'),
  branchId: str(fd, 'branchId'),
  department: str(fd, 'department'),
  isDepartmentHead: bool(fd, 'isDepartmentHead'),
});

export async function createStaffAction(_p: ActionState, fd: FormData): Promise<ActionState<{ staffId: string; starterPin: string; name: string }>> {
  const user = await gate();
  return runAction(async () => {
    const r = await createStaff(getDb(), user.actor, { ...details(fd), mobile: str(fd, 'mobile'), roles: strs(fd, 'roles') });
    revalidatePath('/admin/staff');
    return { data: { ...r, name: str(fd, 'name') } };
  });
}

export async function updateStaffAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const user = await gate();
  const t = await getTranslations('common');
  return runAction(async () => {
    await updateStaff(getDb(), user.actor, str(fd, 'staffId'), details(fd));
    revalidatePath('/admin/staff');
    return { message: t('saved') };
  });
}

export async function setRolesAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const user = await gate();
  const t = await getTranslations('staff');
  return runAction(async () => {
    await setStaffRoles(getDb(), user.actor, str(fd, 'staffId'), strs(fd, 'roles'));
    revalidatePath('/admin/staff');
    return { message: t('rolesSaved') };
  });
}

export async function setActiveAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const user = await gate();
  const t = await getTranslations('staff');
  const active = str(fd, 'active') === 'true';
  return runAction(async () => {
    await setStaffActive(getDb(), user.actor, str(fd, 'staffId'), active);
    revalidatePath('/admin/staff');
    return { message: active ? t('activated') : t('deactivated') };
  });
}

export async function resetPinAction(_p: ActionState, fd: FormData): Promise<ActionState<{ starterPin: string }>> {
  const user = await gate();
  return runAction(async () => {
    const r = await resetStaffPin(getDb(), user.actor, str(fd, 'staffId'));
    revalidatePath('/admin/staff');
    return { data: r };
  });
}

export async function resetTotpAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const user = await gate();
  const t = await getTranslations('staff');
  return runAction(async () => {
    await resetStaffTotp(getDb(), user.actor, str(fd, 'staffId'));
    revalidatePath('/admin/staff');
    return { message: t('reset2faDone') };
  });
}

export async function resetPasskeysAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const user = await gate();
  const t = await getTranslations('staff');
  return runAction(async () => {
    await resetStaffPasskeys(getDb(), user.actor, str(fd, 'staffId'));
    revalidatePath('/admin/staff');
    return { message: t('passkeysResetDone') };
  });
}
