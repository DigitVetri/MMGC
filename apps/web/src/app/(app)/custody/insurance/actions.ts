'use server';
// Owner: Stage 4 track D. Insurance policy actions (insurance.manage, MD): save (an edit replaces), withdraw, run the
// check now. I6: each runs in the idempotency key's transaction (the body's `db`).
import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import { policyFileKeyForEdit, runInsuranceCheck, savePolicy, withdrawPolicy } from '@mmgc/custody';
import { MoneyParseError, isUuid, parseRupees } from '@mmgc/domain';
import { ValidationError, recordAudit } from '@mmgc/platform';
import type { ActionState } from '@/lib/action-state';
import { gatedAction, str, strs } from '@/server/action';

const rupeesToPaise = (v: string): string => {
  try {
    const p = parseRupees(v);
    return p > 0n ? p.toString() : '0';
  } catch (e) {
    if (e instanceof MoneyParseError) throw new ValidationError(e.message, { coverPaise: e.message });
    throw e;
  }
};

export async function savePolicyAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'insurance.manage', idempotency: { form: fd, action: 'insurance.savePolicy' } }, async (user, db) => {
    const t = await getTranslations('insurance.policies');
    const scope = str(fd, 'scope');
    const replaces = str(fd, 'replacesPolicyId');
    const replacesPolicyId = replaces && isUuid(replaces) ? replaces : null;
    // An edit keeps the replaced policy's document (looked up here, never taken from the form).
    const fileKey = replacesPolicyId ? await policyFileKeyForEdit(db, user.actor, replacesPolicyId) : null;
    const branch = str(fd, 'branchId');
    await savePolicy(db, user.actor, {
      insurer: str(fd, 'insurer'), policyNo: str(fd, 'policyNo'), coverPaise: rupeesToPaise(str(fd, 'cover')), scope: scope || undefined,
      branchId: branch || null, locationIds: scope === 'LOCATIONS' ? strs(fd, 'locationIds') : null,
      validFrom: str(fd, 'validFrom'), validTo: str(fd, 'validTo'), fileKey, replacesPolicyId,
    });
    revalidatePath('/custody/insurance');
    return { message: t('saved') };
  });
}

export async function withdrawPolicyAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'insurance.manage', idempotency: { form: fd, action: 'insurance.withdrawPolicy' } }, async (user, db) => {
    const t = await getTranslations('insurance.policies');
    await withdrawPolicy(db, user.actor, { policyId: str(fd, 'policyId'), reason: str(fd, 'reason') });
    revalidatePath('/custody/insurance');
    return { message: t('withdrawn') };
  });
}

/** The MD runs today's check now (the job also runs it every morning). Rows of the same day are not repeated. */
export async function runInsuranceCheckAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'insurance.manage', idempotency: { form: fd, action: 'insurance.runCheck' } }, async (user, db) => {
    const t = await getTranslations('insurance.check');
    const r = await runInsuranceCheck(db);
    await recordAudit(db, {
      actorStaffId: user.actor.staffId, action: 'insurance.check_run', entityType: 'insurance_check', entityId: null,
      after: { checkDate: r.checkDate, coverages: r.rows.length, raised: r.raised }, ip: user.actor.ip,
    });
    revalidatePath('/custody/insurance');
    return { message: t('ran', { count: r.raised }) };
  });
}
