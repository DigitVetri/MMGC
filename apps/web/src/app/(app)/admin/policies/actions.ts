'use server';
// Owner: 3b track F. Policy editor actions (MD): save a version, pause, resume, and the read-only 30-day preview.
import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import { POLICY_TYPES, type PolicyType } from '@mmgc/domain';
import { ValidationError } from '@mmgc/platform';
import { pausePolicy, previewPolicy, resumePolicy, savePolicyVersion, type PolicyPreview } from '@mmgc/workflow';
import type { ActionState } from '@/lib/action-state';
import { gatedAction, int, str } from '@/server/action';
import { SERVICE_FIELD, conditionsFromFields, type EditablePolicyType, type PolicyFormFields } from './policy-form-model';

const EDITABLE: readonly string[] = ['TOP_UP', 'RENEWAL', 'REPEAT_CUSTOMER_GOLD_LOAN'];

const fields = (fd: FormData): PolicyFormFields => ({
  months: str(fd, 'months'), ltvPercent: str(fd, 'ltvPercent'), amountRupees: str(fd, 'amountRupees'), minClosedLoans: str(fd, 'minClosedLoans'),
});

/** The conditions typed in the form, or a ValidationError naming each field to fix. */
async function conditionsOf(fd: FormData): Promise<{ type: PolicyType; conditions: unknown }> {
  const t = await getTranslations('policies.editor');
  const type = str(fd, 'type');
  if (!(POLICY_TYPES as readonly string[]).includes(type)) throw new ValidationError(t('type'), { type: t('type') });
  // INTEREST_UPI_POSTING (not selectable) goes to the service as it is, which refuses it with its plain message.
  if (!EDITABLE.includes(type)) return { type: type as PolicyType, conditions: {} };
  const r = conditionsFromFields(type as EditablePolicyType, fields(fd));
  if (!r.ok) {
    throw new ValidationError(
      t('fixFields'),
      Object.fromEntries(Object.entries(r.fieldErrors).map(([k, v]) => [k, t(v!)])),
    );
  }
  return { type: type as PolicyType, conditions: r.conditions };
}

/** The service's field errors (condition paths) under the form's field names. */
function formErrors(e: unknown): never {
  if (e instanceof ValidationError && e.fieldErrors) {
    const mapped = Object.fromEntries(Object.entries(e.fieldErrors).map(([k, v]) => [SERVICE_FIELD[k] ?? k, v]));
    throw new ValidationError(e.message, mapped);
  }
  throw e;
}

/** Creates a policy (expectedVersion 0) or saves a change as a new version. */
export async function savePolicyAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'policies.manage', idempotency: { form: fd, action: 'policies.save' } }, async (user, db) => {
    const t = await getTranslations('policies.editor');
    const { type, conditions } = await conditionsOf(fd);
    const expectedVersion = int(fd, 'expectedVersion') ?? 0;
    const r = await savePolicyVersion(db, user.actor, { code: str(fd, 'code'), type, conditions, reason: str(fd, 'reason'), expectedVersion })
      .catch(formErrors);
    revalidatePath('/admin/policies');
    return { message: expectedVersion === 0 ? t('created', { code: str(fd, 'code').trim().toUpperCase(), version: r.version }) : t('saved', { version: r.version }) };
  });
}

export async function pausePolicyAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'policies.pause', idempotency: { form: fd, action: 'policies.pause' } }, async (user, db) => {
    const t = await getTranslations('policies.pause');
    await pausePolicy(db, user.actor, { policyId: str(fd, 'policyId'), reason: str(fd, 'reason') });
    revalidatePath('/admin/policies');
    return { message: t('done') };
  });
}

export async function resumePolicyAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'policies.manage', idempotency: { form: fd, action: 'policies.resume' } }, async (user, db) => {
    const t = await getTranslations('policies.pause');
    const r = await resumePolicy(db, user.actor, { policyId: str(fd, 'policyId'), reason: str(fd, 'reason'), expectedVersion: int(fd, 'expectedVersion') ?? -1 });
    revalidatePath('/admin/policies');
    return { message: t('resumed', { version: r.version }) };
  });
}

/** Wire shape of the preview (bigint and Date as strings). */
export interface PreviewWire {
  type: PolicyType;
  fromDate: string;
  toDate: string;
  considered: number;
  matched: number;
  matchedAmountPaise: string;
  truncated: boolean;
  rows: { requestId: string; ref: string; raisedAt: string; amountPaise: string | null; matches: boolean; failed: string[] | null }[];
}

const toWire = (p: PolicyPreview): PreviewWire => ({
  ...p, matchedAmountPaise: p.matchedAmountPaise.toString(),
  rows: p.rows.map((r) => ({
    requestId: r.requestId, ref: r.ref, raisedAt: r.raisedAt.toISOString(), amountPaise: r.amountPaise?.toString() ?? null, matches: r.matches, failed: r.failed,
  })),
});

/** Read-only: what the numbers in the form would have done in the last 30 days (nothing is written, so no key is stored). */
export async function previewPolicyAction(_p: ActionState<PreviewWire>, fd: FormData): Promise<ActionState<PreviewWire>> {
  return gatedAction<PreviewWire>({ permission: 'policies.manage', idempotency: false }, async (user, db) => {
    const { type, conditions } = await conditionsOf(fd);
    const p = await previewPolicy(db, user.actor, { type, conditions }).catch(formErrors);
    return { data: toWire(p) };
  });
}
