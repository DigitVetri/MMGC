'use server';
// Stage 8 · D: expenses, vendors, expense heads, and transfers / adjustments / journals.
import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import { parseRupees } from '@mmgc/domain';
import { addExpenseHead, addVendor, approveExpense, approveJournal, payExpense, prepareJournal, rejectExpense, rejectJournal, submitExpense, verifyVendor } from '@mmgc/ledger';
import { ValidationError } from '@mmgc/platform';
import type { ActionState } from '@/lib/action-state';
import { gatedAction, str } from '@/server/action';

const opt = (fd: FormData, k: string) => str(fd, k).trim() || null;
const rupeesToPaise = (fd: FormData, k: string) => {
  let p: bigint;
  try { p = BigInt(parseRupees(str(fd, k))); } catch { p = 0n; }
  if (p <= 0n) throw new ValidationError('Enter the amount in rupees.', { [k]: 'Enter the amount in rupees.' });
  return p.toString();
};
const msg = async (k: string) => (await getTranslations('expenses'))(k);
const E = '/accounts/expenses';
const J = '/accounts/journals';

export async function addHeadAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'expenses.heads', idempotency: { form: fd, action: 'expenses.head' } }, async (u, db) => {
    await addExpenseHead(db, u.actor, { name: str(fd, 'name') }); revalidatePath(E); return { message: await msg('headAdded') };
  });
}
export async function addVendorAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'vendors.manage', idempotency: { form: fd, action: 'vendors.add' } }, async (u, db) => {
    await addVendor(db, u.actor, { name: str(fd, 'name'), pan: opt(fd, 'pan'), gstin: opt(fd, 'gstin'), phone: opt(fd, 'phone'), tdsSection: opt(fd, 'tdsSection') }); revalidatePath(E); return { message: await msg('vendorAdded') };
  });
}
export async function verifyVendorAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'vendors.manage', idempotency: { form: fd, action: 'vendors.verify' } }, async (u, db) => {
    await verifyVendor(db, u.actor, { vendorId: str(fd, 'vendorId') }); revalidatePath(E); return { message: await msg('vendorVerified') };
  });
}
export async function submitExpenseAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'expenses.submit', idempotency: { form: fd, action: 'expenses.submit' } }, async (u, db) => {
    const r = await submitExpense(db, u.actor, {
      vendorId: opt(fd, 'vendorId'), headAccountId: str(fd, 'headAccountId'), branchId: str(fd, 'branchId'), billNo: opt(fd, 'billNo'), billDate: str(fd, 'billDate'),
      amountPaise: rupeesToPaise(fd, 'amount'), description: str(fd, 'description'), billFileKey: str(fd, 'billFileKey'),
    });
    revalidatePath(E);
    return { message: (await getTranslations('expenses'))('submitted', { level: (await getTranslations('expenses'))(`level.${r.approverLevel}`) }) };
  });
}
export async function approveExpenseAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'expenses.approve', idempotency: { form: fd, action: 'expenses.approve' } }, async (u, db) => {
    await approveExpense(db, u.actor, { expenseId: str(fd, 'expenseId') }); revalidatePath(E); return { message: await msg('approved') };
  });
}
export async function rejectExpenseAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'expenses.approve', idempotency: { form: fd, action: 'expenses.reject' } }, async (u, db) => {
    await rejectExpense(db, u.actor, { expenseId: str(fd, 'expenseId'), reason: str(fd, 'reason') }); revalidatePath(E); return { message: await msg('rejected') };
  });
}
export async function payExpenseAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'expenses.pay', idempotency: { form: fd, action: 'expenses.pay' } }, async (u, db) => {
    await payExpense(db, u.actor, { expenseId: str(fd, 'expenseId'), fromAccountId: str(fd, 'fromAccountId'), paymentRef: opt(fd, 'paymentRef') }); revalidatePath(E); return { message: await msg('paid') };
  });
}
export async function prepareJournalAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'journals.prepare', idempotency: { form: fd, action: 'journals.prepare' } }, async (u, db) => {
    const lines = [0, 1, 2, 3].filter((i) => str(fd, `acc${i}`)).map((i) => ({ accountId: str(fd, `acc${i}`), side: str(fd, `side${i}`) as 'DR' | 'CR', amountPaise: rupeesToPaise(fd, `amt${i}`) }));
    const r = await prepareJournal(db, u.actor, { kind: str(fd, 'kind') as 'JOURNAL', businessDate: str(fd, 'businessDate'), branchId: str(fd, 'branchId'), reason: str(fd, 'reason'), documentKey: str(fd, 'documentKey'), lines });
    revalidatePath(J);
    return { message: await msg(r.needsOh ? 'journalPreparedOh' : 'journalPrepared') };
  });
}
export async function approveJournalAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'journals.check', idempotency: { form: fd, action: 'journals.approve' } }, async (u, db) => {
    const r = await approveJournal(db, u.actor, { journalId: str(fd, 'journalId') }); revalidatePath(J); return { message: await msg(r.status === 'POSTED' ? 'journalPosted' : 'journalChecked') };
  });
}
export async function rejectJournalAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'journals.check', idempotency: { form: fd, action: 'journals.reject' } }, async (u, db) => {
    await rejectJournal(db, u.actor, { journalId: str(fd, 'journalId'), reason: str(fd, 'reason') }); revalidatePath(J); return { message: await msg('rejected') };
  });
}
