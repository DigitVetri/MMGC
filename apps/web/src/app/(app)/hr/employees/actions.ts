'use server';
// Stage 9 · A: employee records, the vault, the login link, self-service changes.
import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import {
  createEmployee, decideProfileChange, linkEmployeeLogin, requestProfileChange, revealEmployeeSecret, storeEmployeeSecret, verifyEmployeeBank,
} from '@mmgc/hrms';
import type { EmployeeSecretKind, SelfServiceField } from '@mmgc/domain';
import type { ActionState } from '@/lib/action-state';
import { gatedAction, str } from '@/server/action';

const msg = async (k: string, v?: Record<string, string>) => (await getTranslations('hr.employees'))(k, v);
const back = (fd: FormData) => { revalidatePath('/hr/employees'); const c = str(fd, 'code'); if (c) revalidatePath(`/hr/employees/${c}`); };

export async function createEmployeeAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'hr.employees.manage', idempotency: { form: fd, action: 'hr.employee.create' } }, async (u, db) => {
    const r = await createEmployee(db, u.actor, {
      fullName: str(fd, 'fullName'), mobile: str(fd, 'mobile'), branchId: str(fd, 'branchId'), department: str(fd, 'department'), designation: str(fd, 'designation'),
      reportingHeadId: str(fd, 'reportingHeadId') || null, joinDate: str(fd, 'joinDate'),
    });
    back(fd); return { message: await msg('created', { code: r.code }) };
  });
}
export async function storeSecretAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'hr.employees.manage', idempotency: { form: fd, action: 'hr.secret.store' } }, async (u, db) => {
    await storeEmployeeSecret(db, u.actor, { employeeId: str(fd, 'employeeId'), kind: str(fd, 'kind') as EmployeeSecretKind, value: str(fd, 'value'), ifsc: str(fd, 'ifsc') || null });
    back(fd); return { message: await msg('stored') };
  });
}
export async function verifyBankAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'hr.secrets.verify', idempotency: { form: fd, action: 'hr.bank.verify' } }, async (u, db) => {
    await verifyEmployeeBank(db, u.actor, { secretId: str(fd, 'secretId') });
    back(fd); return { message: await msg('verified') };
  });
}
export async function revealSecretAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'hr.secrets.reveal', idempotency: false }, async (u, db) => {
    const { value } = await revealEmployeeSecret(db, u.actor, { secretId: str(fd, 'secretId'), reason: str(fd, 'reason') });
    return { message: await msg('revealed', { value }) };
  });
}
export async function linkLoginAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'hr.employees.linkLogin', idempotency: { form: fd, action: 'hr.login.link' } }, async (u, db) => {
    await linkEmployeeLogin(db, u.actor, { employeeId: str(fd, 'employeeId'), staffId: str(fd, 'staffId') });
    back(fd); return { message: await msg('linked') };
  });
}
export async function decideChangeAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'hr.employees.manage', idempotency: { form: fd, action: 'hr.change.decide' } }, async (u, db) => {
    await decideProfileChange(db, u.actor, { requestId: str(fd, 'requestId'), approve: str(fd, 'decision') === 'APPROVE', reason: str(fd, 'reason') || null });
    back(fd); return { message: await msg('decided') };
  });
}
/** Any signed-in staff member with a linked record. */
export async function requestChangeAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ idempotency: { form: fd, action: 'hr.change.request' } }, async (u, db) => {
    await requestProfileChange(db, u.actor, { field: str(fd, 'field') as SelfServiceField, newValue: str(fd, 'newValue') });
    revalidatePath('/account'); return { message: await msg('requested') };
  });
}
