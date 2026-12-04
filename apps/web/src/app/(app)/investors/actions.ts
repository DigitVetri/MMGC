'use server';
// Stage 7 · D: investor and investment actions (the services check every rule, role, branch and two-person split).
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { parseRupees } from '@mmgc/domain';
import {
  addInvestorAccount, cancelRecordedInvestment, clearInvestorHold, confirmInvestment, createInvestor, placeInvestorHold, recordInvestment,
  retireInvestorAccount, setInvestorConsent, preparePayoutRun, recordInvestorPayment, confirmInvestorPayment, rejectInvestorPayment,
  cancelInvestorPayout, cancelPayoutRun, recordMaturityInstruction, markInvestorDeath, registerOpeningInvestment, confirmOpeningInvestment, setInvestorFiles, setInvestorTds, verifyInvestorAccount, verifyInvestorKyc,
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
  if (str(fd, k).trim() === '' || !Number.isFinite(n) || n < 0 || n > 100) throw new ValidationError('Enter a percentage.', { [k]: 'Enter a percentage' });
  return Math.round(n * 100);
};
const investorPath = (id: string) => `/investors/${id}`;
const investmentPath = (id: string) => `/investments/${id}`;
const tr = async (k: string, v?: Record<string, string | number>) => (await getTranslations('investors'))(k as never, v as never);

export async function createInvestorAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'investors.manage', idempotency: { form: fd, action: 'investor.create' } }, async (u, db) => {
    const agentName = opt(fd, 'agentName');
    const r = await createInvestor(db, u.actor, {
      fullName: str(fd, 'fullName'), phone: str(fd, 'phone'), email: opt(fd, 'email'), branchId: str(fd, 'branchId'), relation: str(fd, 'relation'), form: str(fd, 'form'),
      dateOfBirth: opt(fd, 'dateOfBirth'), pan: opt(fd, 'pan'), nomineeName: opt(fd, 'nomineeName'), nomineeRelation: opt(fd, 'nomineeRelation'), nomineePhone: opt(fd, 'nomineePhone'),
      agent: agentName ? { name: agentName, fee: { type: 'ONCE_PERCENT_OF_PLEDGE', rateBps: pct(fd, 'agentPct'), tds: null } } : null,
    });
    revalidatePath('/investors');
    redirect(investorPath(r.investorId));
  });
}

export async function setInvestorFilesAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'investors.manage', idempotency: { form: fd, action: 'investor.files' } }, async (u, db) => {
    const investorId = str(fd, 'investorId');
    await setInvestorFiles(db, u.actor, { investorId, kycFileKeys: fd.getAll('kycFileKey').map(String).filter(Boolean) });
    revalidatePath(investorPath(investorId));
    return { message: await tr('filesSaved') };
  });
}

export async function verifyInvestorKycAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'investors.kyc.verify', idempotency: { form: fd, action: 'investor.kyc' } }, async (u, db) => {
    const investorId = str(fd, 'investorId');
    await verifyInvestorKyc(db, u.actor, { investorId });
    revalidatePath(investorPath(investorId));
    return { message: await tr('kycVerified') };
  });
}

export async function setInvestorConsentAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'investors.manage', idempotency: { form: fd, action: 'investor.consent' } }, async (u, db) => {
    const investorId = str(fd, 'investorId');
    await setInvestorConsent(db, u.actor, { investorId, given: str(fd, 'given') === 'true' });
    revalidatePath(investorPath(investorId));
    return { message: await tr('consentSaved') };
  });
}

export async function setInvestorTdsAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'investors.tds', idempotency: { form: fd, action: 'investor.tds' } }, async (u, db) => {
    const investorId = str(fd, 'investorId');
    const certFrom = opt(fd, 'certFrom');
    await setInvestorTds(db, u.actor, {
      investorId, panStatus: str(fd, 'panStatus'), rateBps: str(fd, 'rate').trim() === '' ? null : pct(fd, 'rate'),
      form15Fy: opt(fd, 'form15Fy'), form15FileKey: opt(fd, 'form15FileKey'),
      lowerCert: certFrom ? { rateBps: pct(fd, 'certRate'), from: certFrom, to: str(fd, 'certTo') } : null,
    });
    revalidatePath(investorPath(investorId));
    return { message: await tr('tdsSaved') };
  });
}

export async function placeInvestorHoldAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'investors.hold', idempotency: { form: fd, action: 'investor.hold' } }, async (u, db) => {
    const investorId = str(fd, 'investorId');
    await placeInvestorHold(db, u.actor, { investorId, kind: str(fd, 'kind'), note: str(fd, 'note') });
    revalidatePath(investorPath(investorId));
    return { message: await tr('holdPlaced') };
  });
}

export async function clearInvestorHoldAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'investors.hold', idempotency: { form: fd, action: 'investor.unhold' } }, async (u, db) => {
    await clearInvestorHold(db, u.actor, { holdId: str(fd, 'holdId'), note: str(fd, 'note') });
    revalidatePath(investorPath(str(fd, 'investorId')));
    return { message: await tr('holdCleared') };
  });
}

export async function addInvestorAccountAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'investors.manage', idempotency: { form: fd, action: 'investor.account' } }, async (u, db) => {
    const investorId = str(fd, 'investorId');
    await addInvestorAccount(db, u.actor, {
      investorId, holderName: str(fd, 'holderName'), accountNumber: str(fd, 'accountNumber'), ifsc: str(fd, 'ifsc'), bankName: str(fd, 'bankName'),
      proofKind: str(fd, 'proofKind'), proofFileKey: str(fd, 'proofFileKey'),
    });
    revalidatePath(investorPath(investorId));
    return { message: await tr('accountAdded') };
  });
}

export async function verifyInvestorAccountAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'investors.account.verify', idempotency: { form: fd, action: 'investor.accountVerify' } }, async (u, db) => {
    await verifyInvestorAccount(db, u.actor, { accountId: str(fd, 'accountId') });
    revalidatePath(investorPath(str(fd, 'investorId')));
    return { message: await tr('accountVerified') };
  });
}

export async function retireInvestorAccountAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'investors.manage', idempotency: { form: fd, action: 'investor.accountRetire' } }, async (u, db) => {
    await retireInvestorAccount(db, u.actor, { accountId: str(fd, 'accountId'), reason: str(fd, 'reason') });
    revalidatePath(investorPath(str(fd, 'investorId')));
    return { message: await tr('accountRetired') };
  });
}

export async function recordInvestmentAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'investments.record', idempotency: { form: fd, action: 'investment.record' } }, async (u, db) => {
    const r = await recordInvestment(db, u.actor, {
      investorId: str(fd, 'investorId'), amountPaise: money(fd, 'amount'), rateBpsPerYear: pct(fd, 'rate'), tenureMonths: Number(str(fd, 'tenureMonths')),
      frequency: str(fd, 'frequency'), mode: str(fd, 'mode'), intoAccountId: str(fd, 'intoAccountId'), paymentRef: str(fd, 'paymentRef'),
      claimedDate: str(fd, 'claimedDate'), receiptDate: str(fd, 'receiptDate'),
    });
    revalidatePath('/investments');
    redirect(investmentPath(r.investmentId));
  });
}

export async function confirmInvestmentAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'investments.confirm', idempotency: { form: fd, action: 'investment.confirm' } }, async (u, db) => {
    const investmentId = str(fd, 'investmentId');
    const r = await confirmInvestment(db, u.actor, { investmentId, moneyDate: str(fd, 'moneyDate') });
    revalidatePath(investmentPath(investmentId));
    return { message: await tr('confirmed', { n: r.lines }) };
  });
}

export async function cancelInvestmentAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'investors.view', idempotency: { form: fd, action: 'investment.cancel' } }, async (u, db) => {
    const investmentId = str(fd, 'investmentId');
    await cancelRecordedInvestment(db, u.actor, { investmentId, reason: str(fd, 'reason') });
    revalidatePath(investmentPath(investmentId));
    return { message: await tr('cancelled') };
  });
}

// ------------------------------------------------------------------------------------------------ D2: payout runs

const runPath = (id: string) => `/investments/payout-runs/${id}`;
const trr = async (k: string, v?: Record<string, string | number>) => (await getTranslations('investors.payoutRuns'))(k as never, v as never);

export async function preparePayoutRunAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'investments.payout.prepare', idempotency: { form: fd, action: 'investorPayoutRun.prepare' } }, async (u, db) => {
    const r = await preparePayoutRun(db, u.actor, { branchId: str(fd, 'branchId'), upTo: str(fd, 'upTo') });
    revalidatePath('/investments/payout-runs');
    redirect(runPath(r.runId));
  });
}

export async function recordInvestorPaymentAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'investments.payout.pay', idempotency: { form: fd, action: 'investorPayout.pay' } }, async (u, db) => {
    await recordInvestorPayment(db, u.actor, {
      payoutId: str(fd, 'payoutId'), fromAccountId: str(fd, 'fromAccountId'), paidOn: str(fd, 'paidOn'), paymentRef: str(fd, 'paymentRef'), proofFileKey: str(fd, 'proofFileKey'),
    });
    revalidatePath(runPath(str(fd, 'runId')));
    return { message: await trr('paymentRecorded') };
  });
}

export async function confirmInvestorPaymentAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'investments.payout.pay', idempotency: { form: fd, action: 'investorPayout.confirm' } }, async (u, db) => {
    const r = await confirmInvestorPayment(db, u.actor, { payoutId: str(fd, 'payoutId') });
    revalidatePath(runPath(str(fd, 'runId')));
    return { message: await trr(r.runCompleted ? 'runCompleted' : 'paymentConfirmed') };
  });
}

export async function rejectInvestorPaymentAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'investments.payout.pay', idempotency: { form: fd, action: 'investorPayout.reject' } }, async (u, db) => {
    await rejectInvestorPayment(db, u.actor, { payoutId: str(fd, 'payoutId'), reason: str(fd, 'reason') });
    revalidatePath(runPath(str(fd, 'runId')));
    return { message: await trr('paymentRejected') };
  });
}

export async function cancelInvestorPayoutAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'investments.payout.pay', idempotency: { form: fd, action: 'investorPayout.cancel' } }, async (u, db) => {
    await cancelInvestorPayout(db, u.actor, { payoutId: str(fd, 'payoutId'), reason: str(fd, 'reason') });
    revalidatePath(runPath(str(fd, 'runId')));
    return { message: await trr('payoutCancelled') };
  });
}

export async function cancelPayoutRunAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'investments.payout.prepare', idempotency: { form: fd, action: 'investorPayoutRun.cancel' } }, async (u, db) => {
    const runId = str(fd, 'runId');
    await cancelPayoutRun(db, u.actor, { runId, reason: str(fd, 'reason') });
    revalidatePath(runPath(runId));
    return { message: await trr('runCancelled') };
  });
}

// ------------------------------------------------------------------------------------------------ D3: maturity, death

export async function recordMaturityInstructionAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'investments.record', idempotency: { form: fd, action: 'investment.maturityInstruction' } }, async (u, db) => {
    const investmentId = str(fd, 'investmentId');
    await recordMaturityInstruction(db, u.actor, { investmentId, instruction: str(fd, 'instruction'), note: str(fd, 'note') });
    revalidatePath(investmentPath(investmentId));
    return { message: await tr('maturity.saved') };
  });
}

export async function markInvestorDeathAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'investors.hold', idempotency: { form: fd, action: 'investor.death' } }, async (u, db) => {
    const investorId = str(fd, 'investorId');
    await markInvestorDeath(db, u.actor, { investorId, diedOn: str(fd, 'diedOn'), note: str(fd, 'note'), certificateFileKey: str(fd, 'certificateFileKey') });
    revalidatePath(investorPath(investorId));
    return { message: await tr('death.saved') };
  });
}

// ------------------------------------------------------------------------------------------------ D4: opening investments

export async function registerOpeningInvestmentAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'investments.record', idempotency: { form: fd, action: 'investment.opening' } }, async (u, db) => {
    const r = await registerOpeningInvestment(db, u.actor, {
      investorId: str(fd, 'investorId'), amountPaise: money(fd, 'amount'), rateBpsPerYear: pct(fd, 'ratePct'), tenureMonths: Number(str(fd, 'tenureMonths')),
      frequency: str(fd, 'frequency'), startDate: str(fd, 'startDate'), oldRef: str(fd, 'oldRef'), paidUpTo: opt(fd, 'paidUpTo'),
      paidPaise: opt(fd, 'paid') === null ? null : money(fd, 'paid'), fyInterestPaise: money(fd, 'fyInterest'), fyTdsPaise: money(fd, 'fyTds'), fileKey: str(fd, 'fileKey'),
    });
    revalidatePath('/investments/opening');
    redirect(investmentPath(r.investmentId));
  });
}

export async function confirmOpeningInvestmentAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'investments.confirm', idempotency: { form: fd, action: 'investment.openingConfirm' } }, async (u, db) => {
    const investmentId = str(fd, 'investmentId');
    const r = await confirmOpeningInvestment(db, u.actor, { investmentId });
    revalidatePath(investmentPath(investmentId));
    return { message: await tr('opening.confirmed', { n: r.lines, paid: r.paidBefore }) };
  });
}
