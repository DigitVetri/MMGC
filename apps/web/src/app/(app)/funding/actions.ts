'use server';
// Stage 7 · A: IPM member and institution actions (the services check every rule, role and branch).
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { parseRupees } from '@mmgc/domain';
import {
  answerIpmStatement, markIpmStatementSent,
  addInstitutionBranch, addIpmMemberAccount, applyIpmMemberChange, approveInstitution, createIpmMember, cutIpmMemberLimits, decideRateCard,
  flagInstitution, proposeInstitution, proposeRateCard, raiseIpmMemberChange, restartInstitution, retireIpmMemberAccount, setIpmMemberFiles,
  stopInstitution, stopIpmMember, verifyIpmMemberAccount, verifyIpmMemberKyc,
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
  if (!Number.isFinite(n) || n < 0) throw new ValidationError('Enter a percentage.', { [k]: 'Enter a percentage' });
  return Math.round(n * 100);
};
const memberPath = (id: string) => `/funding/ipm-members/${id}`;
const institutionPath = (id: string) => `/funding/institutions/${id}`;

/** The fee from the change form (type + its amount / rate + optional TDS). */
function feeOf(fd: FormData) {
  const type = str(fd, 'feeType');
  const tds = str(fd, 'tdsSection').trim() ? { section: str(fd, 'tdsSection').trim(), rateBps: pct(fd, 'tdsRate'), thresholdPaise: money(fd, 'tdsThreshold') } : null;
  if (type === 'NONE') return { type };
  if (type === 'MONTHLY_FIXED') return { type, amountPaise: money(fd, 'feeAmount'), tds };
  return { type, rateBps: pct(fd, 'feeRate'), tds };
}

export async function createIpmMemberAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'ipm.manage', idempotency: { form: fd, action: 'ipm.create' } }, async (u, db) => {
    const res = await createIpmMember(db, u.actor, {
      fullName: str(fd, 'fullName'), phone: str(fd, 'phone'), branchId: str(fd, 'branchId'),
      standInName: opt(fd, 'standInName'), standInPhone: opt(fd, 'standInPhone'),
    });
    revalidatePath('/funding/ipm-members');
    redirect(memberPath(res.memberId));
  });
}

export async function setIpmMemberFilesAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'ipm.manage', idempotency: { form: fd, action: 'ipm.files' } }, async (u, db) => {
    const memberId = str(fd, 'memberId');
    await setIpmMemberFiles(db, u.actor, { memberId, kycFileKeys: fd.getAll('kycFileKey').map(String).filter(Boolean), agreementFileKey: opt(fd, 'agreementFileKey') });
    revalidatePath(memberPath(memberId));
    return { message: (await getTranslations('funding.member'))('filesSaved') };
  });
}

export async function verifyIpmKycAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'ipm.kyc.verify', idempotency: { form: fd, action: 'ipm.kyc' } }, async (u, db) => {
    const memberId = str(fd, 'memberId');
    const r = await verifyIpmMemberKyc(db, u.actor, { memberId });
    revalidatePath(memberPath(memberId));
    return { message: (await getTranslations('funding.member'))('kycVerified', { date: r.reviewDueOn }) };
  });
}

export async function raiseIpmChangeAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'ipm.manage', idempotency: { form: fd, action: 'ipm.change' } }, async (u, db) => {
    const memberId = str(fd, 'memberId');
    const r = await raiseIpmMemberChange(db, u.actor, {
      memberId, limits: { outstandingCapPaise: money(fd, 'outstandingCap'), perInstitutionCapPaise: money(fd, 'perInstitutionCap') }, fee: feeOf(fd), reason: str(fd, 'reason'),
    });
    revalidatePath(memberPath(memberId));
    return { message: (await getTranslations('funding.member'))('changeRaised', { ref: r.ref }) };
  });
}

export async function applyIpmChangeAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'ipm.manage', idempotency: { form: fd, action: 'ipm.apply' } }, async (u, db) => {
    const r = await applyIpmMemberChange(db, u.actor, { requestId: str(fd, 'requestId') });
    revalidatePath(memberPath(r.memberId));
    return { message: (await getTranslations('funding.member'))('applied') };
  });
}

export async function cutIpmLimitsAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'ipm.stop', idempotency: { form: fd, action: 'ipm.cut' } }, async (u, db) => {
    const memberId = str(fd, 'memberId');
    await cutIpmMemberLimits(db, u.actor, { memberId, limits: { outstandingCapPaise: money(fd, 'outstandingCap'), perInstitutionCapPaise: money(fd, 'perInstitutionCap') }, reason: str(fd, 'reason') });
    revalidatePath(memberPath(memberId));
    return { message: (await getTranslations('funding.member'))('cut') };
  });
}

export async function stopIpmMemberAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'ipm.stop', idempotency: { form: fd, action: 'ipm.stop' } }, async (u, db) => {
    const memberId = str(fd, 'memberId');
    await stopIpmMember(db, u.actor, { memberId, reason: str(fd, 'reason') });
    revalidatePath(memberPath(memberId));
    return { message: (await getTranslations('funding.member'))('stopped') };
  });
}

export async function addIpmAccountAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'ipm.manage', idempotency: { form: fd, action: 'ipm.account.add' } }, async (u, db) => {
    const memberId = str(fd, 'memberId');
    await addIpmMemberAccount(db, u.actor, {
      memberId, holderName: str(fd, 'holderName'), accountNumber: str(fd, 'accountNumber'), ifsc: str(fd, 'ifsc'), bankName: str(fd, 'bankName'), proofFileKey: str(fd, 'proofFileKey'),
    });
    revalidatePath(memberPath(memberId));
    return { message: (await getTranslations('funding.member'))('accountAdded') };
  });
}

export async function verifyIpmAccountAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'ipm.account.verify', idempotency: { form: fd, action: 'ipm.account.verify' } }, async (u, db) => {
    await verifyIpmMemberAccount(db, u.actor, { accountId: str(fd, 'accountId') });
    revalidatePath(memberPath(str(fd, 'memberId')));
    return { message: (await getTranslations('funding.member'))('accountVerified') };
  });
}

export async function retireIpmAccountAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'ipm.manage', idempotency: { form: fd, action: 'ipm.account.retire' } }, async (u, db) => {
    await retireIpmMemberAccount(db, u.actor, { accountId: str(fd, 'accountId'), reason: str(fd, 'reason') });
    revalidatePath(memberPath(str(fd, 'memberId')));
    return { message: (await getTranslations('funding.member'))('accountRetired') };
  });
}

// ------------------------------------------------------------------------------------------------------- institutions

export async function proposeInstitutionAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'institutions.manage', idempotency: { form: fd, action: 'institutions.propose' } }, async (u, db) => {
    const res = await proposeInstitution(db, u.actor, { type: str(fd, 'type'), name: str(fd, 'name'), registrationNo: opt(fd, 'registrationNo') });
    revalidatePath('/funding/institutions');
    redirect(institutionPath(res.institutionId));
  });
}

export async function institutionDecisionAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const what = str(fd, 'what');
  const permission = what === 'stop' ? 'institutions.stop' : 'institutions.approve';
  return gatedAction({ permission, idempotency: { form: fd, action: `institutions.${what}` } }, async (u, db) => {
    const institutionId = str(fd, 'institutionId');
    if (what === 'approve') await approveInstitution(db, u.actor, { institutionId });
    else if (what === 'stop') await stopInstitution(db, u.actor, { institutionId, reason: str(fd, 'reason') });
    else if (what === 'restart') await restartInstitution(db, u.actor, { institutionId, reason: str(fd, 'reason') });
    else await flagInstitution(db, u.actor, { institutionId, flag: str(fd, 'flag'), reason: str(fd, 'reason') });
    revalidatePath(institutionPath(institutionId));
    return { message: (await getTranslations('funding.institution'))(`done_${what === 'approve' || what === 'stop' || what === 'restart' ? what : 'flag'}`) };
  });
}

export async function addInstitutionBranchAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'institutions.manage', idempotency: { form: fd, action: 'institutions.branch' } }, async (u, db) => {
    const institutionId = str(fd, 'institutionId');
    await addInstitutionBranch(db, u.actor, {
      institutionId, name: str(fd, 'name'), town: str(fd, 'town'), contactName: opt(fd, 'contactName'), contactPhone: opt(fd, 'contactPhone'), mmgcBranchId: str(fd, 'mmgcBranchId'),
    });
    revalidatePath(institutionPath(institutionId));
    return { message: (await getTranslations('funding.institution'))('branchAdded') };
  });
}

const lines = (fd: FormData, k: string) => str(fd, k).split(/[\n,]/).map((x) => x.trim()).filter(Boolean);

export async function proposeRateCardAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'institutions.manage', idempotency: { form: fd, action: 'institutions.rateCard' } }, async (u, db) => {
    const perGram: Record<string, string> = {};
    for (const p of ['999', '916', '875', '750']) if (str(fd, `perGram${p}`).trim()) perGram[p] = money(fd, `perGram${p}`);
    const valuation = str(fd, 'valuationMethod') === 'PERCENT_OF_VALUE'
      ? { method: 'PERCENT_OF_VALUE', percentBps: pct(fd, 'valuePercent') } : { method: 'PER_GRAM_BY_PURITY', perGramPaise: perGram };
    const marginRule = str(fd, 'marginLtv').trim()
      ? { maxLoanToValueBps: pct(fd, 'marginLtv'), topUpDays: Number(str(fd, 'marginDays') || '0'), ifNotMet: str(fd, 'marginAction'), note: opt(fd, 'marginNote') } : null;
    const terms = {
      valuation, minPerPledgePaise: money(fd, 'minPerPledge'), maxPerPledgePaise: str(fd, 'maxPerPledge').trim() ? money(fd, 'maxPerPledge') : null,
      perPersonCapPaise: str(fd, 'perPersonCap').trim() ? money(fd, 'perPersonCap') : null,
      tenuresDays: lines(fd, 'tenures').map(Number),
      interest: { method: str(fd, 'interestMethod'), rateBpsPerYear: pct(fd, 'interestRate'), minimumDays: Number(str(fd, 'minimumDays') || '0') },
      penalRateBpsPerYear: pct(fd, 'penalRate'), otherChargesPaise: money(fd, 'otherCharges'), partRelease: str(fd, 'partRelease') === 'yes',
      earlyReleaseChargeBps: pct(fd, 'earlyRelease'), latestPledgeTime: str(fd, 'latestPledgeTime'), latestReleaseTime: str(fd, 'latestReleaseTime'),
      refusedJewels: lines(fd, 'refusedJewels'), marginRule,
    };
    const branchId = str(fd, 'branchId');
    const r = await proposeRateCard(db, u.actor, { branchId, terms, effectiveFrom: str(fd, 'effectiveFrom'), note: opt(fd, 'note') });
    revalidatePath(institutionPath(str(fd, 'institutionId')));
    return { message: (await getTranslations('funding.institution'))('cardProposed', { version: r.version }) };
  });
}

export async function decideRateCardAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'institutions.approve', idempotency: { form: fd, action: 'institutions.rateCardDecide' } }, async (u, db) => {
    const decision = str(fd, 'decision');
    await decideRateCard(db, u.actor, { rateCardId: str(fd, 'rateCardId'), decision, reason: opt(fd, 'reason') });
    revalidatePath(institutionPath(str(fd, 'institutionId')));
    return { message: (await getTranslations('funding.institution'))(decision === 'APPROVE' ? 'cardApproved' : 'cardRejected') };
  });
}

// ------------------------------------------------------------------- B2d member statements (DV 7.037 / 7.039)

export async function markIpmStatementSentAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'ipm.manage', idempotency: { form: fd, action: 'ipm.statementSent' } }, async (u, db) => {
    await markIpmStatementSent(db, u.actor, { statementId: str(fd, 'statementId') });
    revalidatePath(memberPath(str(fd, 'memberId')));
    return { message: (await getTranslations('funding.statement'))('sentDone') };
  });
}

export async function answerIpmStatementAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'ipm.manage', idempotency: { form: fd, action: 'ipm.statementAnswer' } }, async (u, db) => {
    const statementId = str(fd, 'statementId');
    const input = str(fd, 'outcome') === 'DISPUTED'
      ? { statementId, outcome: 'DISPUTED' as const, note: str(fd, 'note') }
      : { statementId, outcome: 'CONFIRMED' as const, signedFileKey: str(fd, 'signedFileKey'), note: opt(fd, 'note') ?? undefined };
    await answerIpmStatement(db, u.actor, input);
    revalidatePath(memberPath(str(fd, 'memberId')));
    return { message: (await getTranslations('funding.statement'))('answered') };
  });
}
