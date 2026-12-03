'use server';
// Stage 7 · B: pledge actions (the services check every rule, role, branch and person).
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { parseRupees } from '@mmgc/domain';
import {
  acceptPledgeGap, applyPledgeApproval, applyPledgeRelease, cancelPledge, confirmPledgeMoney, confirmPledgeReceipt, confirmPledgeReleasePayment, proposePledge,
  recordPledgeReceipt, recordPledgeReleasePayment, requestPledgeRelease, startPledgeCollection, startPledgeDelivery,
} from '@mmgc/funding';
import { ValidationError } from '@mmgc/platform';
import type { ActionState } from '@/lib/action-state';
import { gatedAction, str } from '@/server/action';

const opt = (fd: FormData, k: string) => str(fd, k).trim() || null;
const money = (fd: FormData, k: string): string => {
  try { return parseRupees(str(fd, k)).toString(); } catch { throw new ValidationError('Enter the amount in rupees.', { [k]: 'Enter the amount in rupees' }); }
};
const pct = (fd: FormData, k: string): number => {
  const n = Number(str(fd, k));
  if (!Number.isFinite(n) || n <= 0) throw new ValidationError('Enter a percentage.', { [k]: 'Enter a percentage' });
  return Math.round(n * 100);
};
const int = (fd: FormData, k: string): number => {
  const n = Number(str(fd, k));
  if (!Number.isInteger(n)) throw new ValidationError('Enter a whole number.', { [k]: 'Enter a whole number' });
  return n;
};
const path = (id: string) => `/funding/pledges/${id}`;
/** The phone's location from the shared GeoField (geoSchema JSON; the service validates it). */
const geoOf = (fd: FormData): unknown => {
  try { return JSON.parse(str(fd, 'geo')); } catch { return { status: 'UNAVAILABLE', reason: null }; }
};
const done = async (pledgeId: string) => {
  revalidatePath(path(pledgeId));
  return { message: (await getTranslations('funding.pledge'))('done') };
};

export async function proposePledgeAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'pledges.manage', idempotency: { form: fd, action: 'pledge.propose' } }, async (u, db) => {
    const r = await proposePledge(db, u.actor, {
      memberId: str(fd, 'memberId'), institutionBranchId: str(fd, 'institutionBranchId'), lotIds: fd.getAll('lotId').map(String).filter(Boolean),
      amountPaise: money(fd, 'amount'), tenureDays: int(fd, 'tenureDays'),
      rateBpsPerYear: str(fd, 'ratePct').trim() ? pct(fd, 'ratePct') : null, rateReason: opt(fd, 'rateReason'),
    });
    revalidatePath('/funding/pledges');
    redirect(path(r.pledgeId));
  });
}

type Perm = Parameters<typeof gatedAction>[0]['permission'];
async function run(fd: FormData, permission: Perm, action: string, fn: (u: { actor: never }, db: never, pledgeId: string) => Promise<unknown>): Promise<ActionState> {
  return gatedAction({ permission, idempotency: { form: fd, action } }, async (u, db) => {
    const pledgeId = str(fd, 'pledgeId');
    await fn(u as never, db as never, pledgeId);
    return done(pledgeId);
  });
}

export async function applyPledgeApprovalAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return run(fd, 'pledges.manage', 'pledge.applyApproval', (u, db, pledgeId) => applyPledgeApproval(db, u.actor, { pledgeId }));
}
export async function cancelPledgeAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return run(fd, 'pledges.view', 'pledge.cancel', (u, db, pledgeId) => cancelPledge(db, u.actor, { pledgeId, reason: str(fd, 'reason') }));
}
export async function confirmPledgeReceiptAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return run(fd, 'pledges.receipt.confirm', 'pledge.confirmReceipt', (u, db, pledgeId) => confirmPledgeReceipt(db, u.actor, { pledgeId }));
}
export async function acceptPledgeGapAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return run(fd, 'pledges.gap.accept', 'pledge.acceptGap', (u, db, pledgeId) => acceptPledgeGap(db, u.actor, { pledgeId, note: str(fd, 'reason') }));
}
export async function confirmPledgeMoneyAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return run(fd, 'pledges.money', 'pledge.money', (u, db, pledgeId) => confirmPledgeMoney(db, u.actor, { pledgeId, moneyInDate: str(fd, 'moneyInDate'), accountId: str(fd, 'accountId') }));
}
export async function requestPledgeReleaseAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return run(fd, 'pledges.manage', 'pledge.requestRelease', (u, db, pledgeId) => requestPledgeRelease(db, u.actor, { pledgeId, reason: str(fd, 'reason') }));
}
export async function applyPledgeReleaseAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return run(fd, 'pledges.manage', 'pledge.applyRelease', (u, db, pledgeId) => applyPledgeRelease(db, u.actor, { pledgeId }));
}
export async function confirmPledgeReleasePaymentAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return run(fd, 'pledges.money', 'pledge.confirmReleasePayment', (u, db, pledgeId) => confirmPledgeReleasePayment(db, u.actor, { pledgeId }));
}

export async function recordPledgeReceiptAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'pledges.manage', idempotency: { form: fd, action: 'pledge.receipt' } }, async (u, db) => {
    const pledgeId = str(fd, 'pledgeId');
    await recordPledgeReceipt(db, u.actor, {
      pledgeId, receiptFileKey: str(fd, 'receiptFileKey'), institutionPledgeNo: str(fd, 'institutionPledgeNo'), receiptDate: str(fd, 'receiptDate'),
      receivedPaise: money(fd, 'received'), rateBpsPerYear: pct(fd, 'ratePct'), chargesPaise: str(fd, 'charges').trim() ? money(fd, 'charges') : '0', dueDate: str(fd, 'dueDate'),
      institutionGrossGrams: str(fd, 'grossGrams'), institutionNetGrams: str(fd, 'netGrams'),
      institutionValuationPaise: str(fd, 'valuation').trim() ? money(fd, 'valuation') : null, nameOnReceipt: str(fd, 'nameOnReceipt'),
    });
    return done(pledgeId);
  });
}

export async function recordPledgeReleasePaymentAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'pledges.money', idempotency: { form: fd, action: 'pledge.releasePay' } }, async (u, db) => {
    const pledgeId = str(fd, 'pledgeId');
    await recordPledgeReleasePayment(db, u.actor, {
      pledgeId, paidOn: str(fd, 'paidOn'), interestPaise: money(fd, 'interest'), fromAccountId: str(fd, 'accountId'), paymentRef: str(fd, 'paymentRef'), slipFileKey: str(fd, 'slipFileKey'),
    });
    return done(pledgeId);
  });
}

export async function startPledgeDeliveryAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'custody.handover.give', idempotency: { form: fd, action: 'pledge.deliver' } }, async (u, db) => {
    const pledgeId = str(fd, 'pledgeId');
    await startPledgeDelivery(db, u.actor, { pledgeId, lotId: str(fd, 'lotId'), receiverStaffId: str(fd, 'staffId'), geo: geoOf(fd) });
    return done(pledgeId);
  });
}

export async function startPledgeCollectionAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'custody.handover.give', idempotency: { form: fd, action: 'pledge.collect' } }, async (u, db) => {
    const pledgeId = str(fd, 'pledgeId');
    await startPledgeCollection(db, u.actor, { pledgeId, lotId: str(fd, 'lotId'), carrierStaffId: str(fd, 'staffId'), geo: geoOf(fd) });
    return done(pledgeId);
  });
}
