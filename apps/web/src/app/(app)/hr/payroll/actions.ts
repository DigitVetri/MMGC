'use server';
// Stage 9 · D: salaries (HR proposes, an MD decides); the month (prepare, adjust, review, approve); paying (two Accounts people).
import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import {
  adjustPayrollLine, approvePayrollRun, checkSalaryPayment, decideSalary, preparePayrollRun, prepareSalaryPayment, proposeSalary, reviewPayrollRun,
} from '@mmgc/hrms';
import type { ActionState } from '@/lib/action-state';
import { gatedAction, str } from '@/server/action';

const msg = async (k: string, v?: Record<string, string>) => (await getTranslations('hr.payroll'))(k, v);
const back = (month?: string) => { revalidatePath('/hr/payroll'); if (month) revalidatePath(`/hr/payroll/${month}`); };

export async function proposeSalaryAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'payroll.prepare', idempotency: { form: fd, action: 'salary.propose' } }, async (u, db) => {
    const components: Record<string, string> = {};
    for (const [k, v] of fd.entries()) if (k.startsWith('c_') && typeof v === 'string') components[k.slice(2)] = v;
    await proposeSalary(db, u.actor, { employeeId: str(fd, 'employeeId'), effectiveFrom: str(fd, 'effectiveFrom'), components, note: str(fd, 'note') });
    back(); return { message: await msg('proposed') };
  });
}
export async function decideSalaryAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'payroll.approve', idempotency: { form: fd, action: 'salary.decide' } }, async (u, db) => {
    await decideSalary(db, u.actor, { structureId: str(fd, 'structureId'), approve: str(fd, 'decision') === 'APPROVE' });
    back(); return { message: await msg('decided') };
  });
}
export async function preparePayrollAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'payroll.prepare', idempotency: { form: fd, action: 'payroll.prepare' } }, async (u, db) => {
    const month = str(fd, 'month');
    const r = await preparePayrollRun(db, u.actor, month);
    back(month);
    return { message: r.missing.length ? await msg('preparedMissing', { n: String(r.lines), missing: r.missing.join(', ') }) : await msg('prepared', { n: String(r.lines) }) };
  });
}
export async function adjustLineAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'payroll.prepare', idempotency: { form: fd, action: 'payroll.adjust' } }, async (u, db) => {
    await adjustPayrollLine(db, u.actor, { lineId: str(fd, 'lineId'), kind: str(fd, 'kind') === 'EARNING' ? 'EARNING' : 'DEDUCTION', label: str(fd, 'label'), rupees: str(fd, 'rupees') });
    back(str(fd, 'month')); return { message: await msg('adjusted') };
  });
}
export async function reviewRunAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'payroll.review', idempotency: { form: fd, action: 'payroll.review' } }, async (u, db) => {
    await reviewPayrollRun(db, u.actor, { runId: str(fd, 'runId') });
    back(str(fd, 'month')); return { message: await msg('reviewed') };
  });
}
export async function approveRunAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'payroll.approve', idempotency: { form: fd, action: 'payroll.approve' } }, async (u, db) => {
    await approvePayrollRun(db, u.actor, { runId: str(fd, 'runId') });
    back(str(fd, 'month')); return { message: await msg('approved') };
  });
}
export async function preparePaymentAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'payroll.pay', idempotency: { form: fd, action: 'payroll.preparePay' } }, async (u, db) => {
    await prepareSalaryPayment(db, u.actor, { runId: str(fd, 'runId'), fromAccountId: str(fd, 'fromAccountId') });
    back(str(fd, 'month')); return { message: await msg('payPrepared') };
  });
}
export async function checkPaymentAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'payroll.pay', idempotency: { form: fd, action: 'payroll.checkPay' } }, async (u, db) => {
    await checkSalaryPayment(db, u.actor, { runId: str(fd, 'runId'), reference: str(fd, 'reference') });
    back(str(fd, 'month')); return { message: await msg('paid') };
  });
}
