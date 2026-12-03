'use server';
// Stage 6 · E2: recovery-case actions (the service checks every rule, role and date).
import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import { parseRupees } from '@mmgc/domain';
import { approveRecoverySale, handOverToBuyer, openRecoveryCase, recordRecoverySale, recordRecoveryStep, recordRecoveryValuation } from '@mmgc/collection';
import { ValidationError } from '@mmgc/platform';
import type { ActionState } from '@/lib/action-state';
import { gatedAction, str } from '@/server/action';

const opt = (fd: FormData, k: string) => str(fd, k).trim() || null;

export async function openRecoveryCaseAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'recovery.open', idempotency: { form: fd, action: 'recovery.open' } }, async (u, db) => {
    const loanId = str(fd, 'loanId');
    const r = await openRecoveryCase(db, u.actor, { loanId, reason: str(fd, 'reason'), marginCallId: opt(fd, 'marginCallId') });
    revalidatePath(`/loans/${loanId}`);
    revalidatePath('/collection/recovery');
    return { message: (await getTranslations('recovery.open'))('opened', { refs: r.cases.map((c) => c.ref).join(', ') }) };
  });
}

export async function recordRecoveryStepAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'recovery.manage', idempotency: { form: fd, action: 'recovery.step' } }, async (u, db) => {
    const caseId = str(fd, 'caseId');
    await recordRecoveryStep(db, u.actor, {
      caseId, kind: str(fd, 'kind'), doneOn: str(fd, 'doneOn'), delivery: opt(fd, 'delivery'), reference: opt(fd, 'reference'), note: opt(fd, 'note'),
    });
    revalidatePath(`/collection/recovery/${caseId}`);
    return { message: (await getTranslations('recovery.detail'))('recorded') };
  });
}

export async function recordRecoveryValuationAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'recovery.manage', idempotency: { form: fd, action: 'recovery.valuation' } }, async (u, db) => {
    const caseId = str(fd, 'caseId');
    let valuePaise: string;
    try { valuePaise = parseRupees(str(fd, 'value')).toString(); } catch { throw new ValidationError('Enter the value in rupees.', { value: 'Enter the value' }); }
    await recordRecoveryValuation(db, u.actor, {
      caseId, valuerKind: str(fd, 'valuerKind'), valuerStaffId: opt(fd, 'valuerStaffId'), valuerName: opt(fd, 'valuerName'), valuePaise, valuedOn: str(fd, 'valuedOn'),
      note: opt(fd, 'note'),
    });
    revalidatePath(`/collection/recovery/${caseId}`);
    return { message: (await getTranslations('recovery.detail'))('valued') };
  });
}

export async function approveRecoverySaleAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'recovery.approveSale', idempotency: { form: fd, action: 'recovery.approveSale' } }, async (u, db) => {
    const caseId = str(fd, 'caseId');
    const r = await approveRecoverySale(db, u.actor, { caseId, note: opt(fd, 'note') });
    revalidatePath(`/collection/recovery/${caseId}`);
    const t = await getTranslations('recovery.detail');
    return { message: r.stepRecorded ? t('saleApproved') : t('saleApprovedWaiting', { left: r.needed - r.approvals }) };
  });
}

export async function recordRecoverySaleAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'recovery.sell', idempotency: { form: fd, action: 'recovery.sell' } }, async (u, db) => {
    const caseId = str(fd, 'caseId');
    let pricePaise: string;
    try { pricePaise = parseRupees(str(fd, 'price')).toString(); } catch { throw new ValidationError('Enter the price in rupees.', { price: 'Enter the price' }); }
    const method = str(fd, 'method');
    const r = await recordRecoverySale(db, u.actor, {
      caseId, method, buyerName: method === 'OWN_STOCK' ? 'MMGC' : str(fd, 'buyerName'), buyerIdRef: opt(fd, 'buyerIdRef'), buyerPhone: opt(fd, 'buyerPhone'),
      connectedBuyer: fd.get('connectedBuyer') === 'on', bidders: Number(str(fd, 'bidders') || '1'), pricePaise,
      proceedsAccountId: method === 'OWN_STOCK' ? null : opt(fd, 'proceedsAccountId'), reference: opt(fd, 'reference'), note: opt(fd, 'note'),
    });
    revalidatePath(`/collection/recovery/${caseId}`);
    const t = await getTranslations('recovery.sale');
    return { message: r.closed ? t('recordedClosed') : t('recordedShortfall') };
  });
}

export async function handOverToBuyerAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'custody.handover.give', idempotency: { form: fd, action: 'recovery.handOverToBuyer' } }, async (u, db) => {
    const caseId = str(fd, 'caseId');
    await handOverToBuyer(db, u.actor, { saleId: str(fd, 'saleId'), receiverStaffId: str(fd, 'receiverStaffId') });
    revalidatePath(`/collection/recovery/${caseId}`);
    return { message: (await getTranslations('recovery.sale.delivery'))('started') };
  });
}
