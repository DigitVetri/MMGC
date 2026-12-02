'use server';
// Owner: 3b track E. Loan-page actions of an EMI loan: print today's foreclosure quote (document_jobs outbox), vehicle
// details and status. I6: each write and its idempotency key commit in one transaction (the body's db).
import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import { requestForeclosureQuotePdf, saveVehicle, setVehicleStatus } from '@mmgc/lending';
import type { ActionState } from '@/lib/action-state';
import { gatedAction, json, str } from '@/server/action';

export async function requestForeclosureQuoteAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'loans.view', idempotency: { form: fd, action: 'emi.foreclosureQuotePdf' } }, async (u, db) => {
    await requestForeclosureQuotePdf(db, u.actor, { loanId: str(fd, 'loanId') });
    revalidatePath(`/loans/${str(fd, 'loanId')}`);
    return { message: (await getTranslations('emi.foreclosure'))('printQueued') };
  });
}

export async function saveVehicleAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'vehicle.manage', idempotency: { form: fd, action: 'vehicle.save' } }, async (u, db) => {
    await saveVehicle(db, u.actor, json(fd, 'input'));
    revalidatePath(`/loans/${str(fd, 'loanId')}`);
    return { message: (await getTranslations('common'))('saved') };
  });
}

export async function setVehicleStatusAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'vehicle.manage', idempotency: { form: fd, action: 'vehicle.status' } }, async (u, db) => {
    await setVehicleStatus(db, u.actor, json(fd, 'input'));
    revalidatePath(`/loans/${str(fd, 'loanId')}`);
    return { message: (await getTranslations('common'))('saved') };
  });
}
