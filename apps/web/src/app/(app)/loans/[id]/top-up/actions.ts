'use server';
// Owner: 3b track B. Top-up actions. The check is read-only (no key); sending raises / resubmits LOAN_TOPUP with the
// figures the person confirmed — I6: the request and the idempotency key commit in one transaction (the body's db).
import { getTranslations } from 'next-intl/server';
import { quoteTopUp, requestTopUp, resubmitTopUp } from '@mmgc/lending';
import type { ActionState } from '@/lib/action-state';
import { gatedAction, int, str } from '@/server/action';

export interface TopUpCheck {
  amountPaise: string;
  eligible: boolean;
  reasons: string[];
  maxTopUpPaise: string;
  settleInterestPaise: string;
  settlePenalPaise: string;
  netPayoutPaise: string;
  newPrincipalPaise: string;
  ltvAfterBps: number | null;
}

export async function checkTopUpAction(_p: ActionState<TopUpCheck>, fd: FormData): Promise<ActionState<TopUpCheck>> {
  return gatedAction({ permission: 'topup.request' }, async (u, db) => {
    const q = await quoteTopUp(db, u.actor, { loanId: str(fd, 'loanId'), amountPaise: str(fd, 'amountPaise') });
    return {
      data: {
        amountPaise: q.topUpPaise.toString(), eligible: q.eligible, reasons: q.reasons, maxTopUpPaise: q.maxTopUpPaise.toString(),
        settleInterestPaise: q.settleInterestPaise.toString(), settlePenalPaise: q.settlePenalPaise.toString(), netPayoutPaise: q.netPayoutPaise.toString(),
        newPrincipalPaise: q.newPrincipalPaise.toString(), ltvAfterBps: q.ltvAfterBps,
      },
    };
  });
}

export async function sendTopUpAction(_p: ActionState<{ requestId: string; ref: string }>, fd: FormData): Promise<ActionState<{ requestId: string; ref: string }>> {
  return gatedAction({ permission: 'topup.request', idempotency: { form: fd, action: 'topUp.request' } }, async (u, db) => {
    const t = await getTranslations('topUp.form');
    const requestId = str(fd, 'requestId');
    const common = { amountPaise: str(fd, 'amountPaise'), expectedNetPayoutPaise: str(fd, 'expectedNetPayoutPaise') };
    if (requestId) {
      const r = await resubmitTopUp(db, u.actor, { requestId, expectedVersion: int(fd, 'expectedVersion'), ...common });
      return { data: r, message: t('resent', { ref: r.ref }) };
    }
    const r = await requestTopUp(db, u.actor, { loanId: str(fd, 'loanId'), ...common });
    return { data: r, message: t('sent', { ref: r.ref }) };
  });
}
