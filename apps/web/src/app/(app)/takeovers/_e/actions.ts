'use server';
// Owner: Stage 5 track E. Opening takeovers: Accounts record, the OH confirms or rejects.
import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import { parseRupees } from '@mmgc/domain';
import { ValidationError } from '@mmgc/platform';
import { confirmOpeningTakeover, recordOpeningTakeover, rejectOpeningTakeover } from '@mmgc/takeovers';
import type { ActionState } from '@/lib/action-state';
import { gatedAction, str, strs } from '@/server/action';

const msg = async (key: string) => ({ message: (await getTranslations('takeoverReports'))(`done.${key}`) });
const refresh = () => { revalidatePath('/takeovers/opening'); revalidatePath('/takeovers'); revalidatePath('/takeovers/money-at-risk'); };

export async function recordOpeningAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'takeover.opening.record', idempotency: { form: fd, action: 'takeover.opening.record' } }, async (u, db) => {
    const lines = [1, 2, 3].flatMap((n) => {
      const lender = str(fd, `lender${n}`);
      if (!lender) return [];
      let paid: string;
      try { paid = parseRupees(str(fd, `paid${n}`)).toString(); } catch { throw new ValidationError('Enter the amount paid in rupees.', { [`paid${n}`]: 'Enter the amount in rupees' }); }
      const g = str(fd, `grams${n}`);
      return [{ lenderId: lender, lenderLoanNo: str(fd, `loanNo${n}`), paidPaise: paid, grossMg: g ? Math.round(Number(g) * 1000) : null }];
    });
    const cid = str(fd, 'cid').trim().toUpperCase();
    const c = await db.query.customers.findFirst({ where: (x, { eq }) => eq(x.cid, cid), columns: { id: true, branchId: true } });
    if (!c) throw new ValidationError('No customer has that CID.', { cid: 'Check the CID' });
    await recordOpeningTakeover(db, u.actor, {
      customerId: c.id, branchId: c.branchId, concernId: str(fd, 'concernId'), paidOn: str(fd, 'paidOn'), goldPlace: str(fd, 'goldPlace'), lines,
    });
    refresh();
    return msg('recorded');
  });
}

export async function confirmOpeningAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'takeover.opening.confirm', idempotency: { form: fd, action: 'takeover.opening.confirm' } }, async (u, db) => {
    const locationId = str(fd, 'locationId').trim();
    await confirmOpeningTakeover(db, u.actor, { openingId: str(fd, 'openingId'), version: Number(str(fd, 'version')), locationId: locationId === '' ? null : locationId, photoKeys: strs(fd, 'photoKeys') });
    refresh();
    return msg('confirmed');
  });
}

export async function rejectOpeningAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'takeover.opening.confirm', idempotency: { form: fd, action: 'takeover.opening.reject' } }, async (u, db) => {
    await rejectOpeningTakeover(db, u.actor, { openingId: str(fd, 'openingId'), version: Number(str(fd, 'version')), reason: str(fd, 'reason') });
    refresh();
    return msg('rejected');
  });
}
