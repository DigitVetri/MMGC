'use client';
// Owner: Stage 4 track D. The MD's policy forms: new / correct (an edit saves a new policy and withdraws this one),
// withdraw (two steps, with a reason), the policy document (route /custody/insurance/upload), and "run the check now".
import { useId, useState, type ChangeEvent } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Alert, Button, Field, Input, Select, Textarea } from '@mmgc/ui';
import { ConfirmButton } from '@/components/confirm-button';
import { useFormAction } from '@/components/use-form-action';
import { IDLE, type ActionState } from '@/lib/action-state';
import { IDEMPOTENCY_FIELD, newIdempotencyKey } from '@/lib/idempotency';
import { runInsuranceCheckAction, savePolicyAction, withdrawPolicyAction } from './actions';

export interface PolicyFormValues {
  id: string;
  insurer: string;
  policyNo: string;
  /** Rupees as typed ("50000000.00"). */
  cover: string;
  scope: 'LOCATIONS' | 'IN_TRANSIT';
  branchId: string | null;
  locationIds: string[];
  validFrom: string;
  validTo: string;
}

function Result({ state, clientError }: { state: ActionState; clientError: string | null }) {
  if (clientError) return <Alert tone="danger">{clientError}</Alert>;
  if (state.status === 'error') {
    const extra = Object.values(state.fieldErrors ?? {}).filter((m) => m !== state.message);
    return <Alert tone="danger">{[state.message, ...extra].join(' ')}</Alert>;
  }
  if (state.status === 'ok' && state.message) return <Alert tone="ok">{state.message}</Alert>;
  return null;
}

export function PolicyForm({ policy, locations, branches }: {
  policy: PolicyFormValues | null;
  locations: { id: string; branchId: string; label: string }[];
  branches: { id: string; name: string }[];
}) {
  const t = useTranslations('insurance.policies');
  const tc = useTranslations('common');
  const { state, pending, clientError, onSubmit } = useFormAction(savePolicyAction, IDLE as ActionState);
  const [scope, setScope] = useState<string>(policy?.scope ?? '');
  const [branch, setBranch] = useState<string>(policy?.branchId ?? '');
  const id = useId();
  const shown = locations.filter((l) => !branch || l.branchId === branch);
  if (state.status === 'ok' && !policy) {
    // A new policy was saved: the list shows it; offer the form again only on request (the panel closes on Back).
    return <Alert tone="ok">{state.message}</Alert>;
  }
  return (
    <form method="post" onSubmit={onSubmit} className="space-y-4">
      {policy && <input type="hidden" name="replacesPolicyId" value={policy.id} />}
      {policy && <p className="text-sm text-muted">{t('editHint')}</p>}
      <Field label={t('insurer')} htmlFor={`${id}-insurer`}>
        <Input id={`${id}-insurer`} name="insurer" defaultValue={policy?.insurer ?? ''} required maxLength={120} />
      </Field>
      <Field label={t('policyNo')} htmlFor={`${id}-no`}>
        <Input id={`${id}-no`} name="policyNo" defaultValue={policy?.policyNo ?? ''} required maxLength={60} />
      </Field>
      <Field label={t('cover')} htmlFor={`${id}-cover`} hint={t('coverHint')}>
        <Input id={`${id}-cover`} name="cover" inputMode="decimal" defaultValue={policy?.cover ?? ''} required className="tabular-nums" />
      </Field>
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium text-ink">{t('scope')}</legend>
        {(['LOCATIONS', 'IN_TRANSIT'] as const).map((s) => (
          <label key={s} className="flex min-h-11 items-start gap-2 text-sm sm:min-h-9">
            <input type="radio" name="scope" value={s} checked={scope === s} onChange={() => setScope(s)} className="mt-1 size-4 accent-[var(--color-navy)]" />
            <span>{t(`scopes.${s}`)}</span>
          </label>
        ))}
      </fieldset>
      <Field label={t('branch')} htmlFor={`${id}-branch`}>
        <Select id={`${id}-branch`} name="branchId" value={branch} onChange={(e: ChangeEvent<HTMLSelectElement>) => setBranch(e.target.value)}>
          <option value="">{t('allBranches')}</option>
          {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
        </Select>
      </Field>
      {scope === 'LOCATIONS' && (
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium text-ink">{t('lockers')}</legend>
          <p className="text-xs text-muted">{t('lockersHint')}</p>
          {shown.map((l) => (
            <label key={l.id} className="flex min-h-11 items-start gap-2 text-sm sm:min-h-9">
              <input type="checkbox" name="locationIds" value={l.id} defaultChecked={policy?.locationIds.includes(l.id)} className="mt-1 size-4 accent-[var(--color-navy)]" />
              <span>{l.label}</span>
            </label>
          ))}
        </fieldset>
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t('validFrom')} htmlFor={`${id}-from`}>
          <Input id={`${id}-from`} name="validFrom" type="date" defaultValue={policy?.validFrom ?? ''} required />
        </Field>
        <Field label={t('validTo')} htmlFor={`${id}-to`}>
          <Input id={`${id}-to`} name="validTo" type="date" defaultValue={policy?.validTo ?? ''} required />
        </Field>
      </div>
      <Result state={state} clientError={clientError} />
      <div className="flex justify-end">
        <Button type="submit" disabled={pending} aria-busy={pending}>{pending ? tc('saving') : tc('save')}</Button>
      </div>
    </form>
  );
}

export function WithdrawPolicyForm({ policyId }: { policyId: string }) {
  const t = useTranslations('insurance.policies');
  const tc = useTranslations('common');
  const { state, pending, clientError, onSubmit } = useFormAction(withdrawPolicyAction, IDLE as ActionState);
  const id = useId();
  return (
    <form method="post" onSubmit={onSubmit} className="space-y-3">
      <input type="hidden" name="policyId" value={policyId} />
      <Field label={t('withdrawReason')} htmlFor={`${id}-reason`}>
        <Textarea id={`${id}-reason`} name="reason" rows={2} maxLength={500} required />
      </Field>
      <Result state={state} clientError={clientError} />
      <ConfirmButton label={t('withdraw')} confirmLabel={t('withdrawConfirm')} cancelLabel={tc('cancel')} resetKey={policyId} pending={pending} />
    </form>
  );
}

/** The policy document, uploaded as soon as it is picked (a route handler: server actions cap the body at 1 MB). */
export function PolicyDocumentUpload({ policyId }: { policyId: string }) {
  const t = useTranslations('insurance.policies');
  const router = useRouter();
  const id = useId();
  const [status, setStatus] = useState<{ kind: 'idle' | 'uploading' | 'done' } | { kind: 'error'; message: string }>({ kind: 'idle' });
  const onChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 10 * 1024 * 1024) {
      setStatus({ kind: 'error', message: t('tooLarge') });
      return;
    }
    setStatus({ kind: 'uploading' });
    const fd = new FormData();
    fd.set('file', file);
    fd.set('policyId', policyId);
    fd.set(IDEMPOTENCY_FIELD, newIdempotencyKey());
    try {
      const res = await fetch('/custody/insurance/upload', { method: 'POST', body: fd, credentials: 'same-origin' });
      const body = (await res.json().catch(() => null)) as { ok?: boolean; message?: string } | null;
      if (res.ok && body?.ok) {
        setStatus({ kind: 'done' });
        router.refresh();
      } else setStatus({ kind: 'error', message: body?.message ?? t('uploadFailed') });
    } catch {
      setStatus({ kind: 'error', message: t('uploadFailed') });
    }
    e.target.value = '';
  };
  return (
    <Field label={t('document')} htmlFor={`${id}-file`} hint={t('documentHint')} error={status.kind === 'error' ? status.message : undefined}>
      <div>
        <input
          id={`${id}-file`}
          type="file"
          accept="application/pdf,image/jpeg,image/png,image/webp"
          onChange={onChange}
          disabled={status.kind === 'uploading'}
          className="block min-h-11 w-full text-sm text-ink file:mr-3 file:min-h-11 file:rounded-lg file:border file:border-line file:bg-sunken file:px-3 file:text-ink"
        />
        {status.kind === 'uploading' && <p className="mt-1 text-xs text-muted" role="status">{t('uploading')}</p>}
        {status.kind === 'done' && <p className="mt-1 text-xs text-ok" role="status">{t('uploaded')}</p>}
      </div>
    </Field>
  );
}

export function RunCheckForm() {
  const t = useTranslations('insurance.check');
  const { state, pending, clientError, onSubmit } = useFormAction(runInsuranceCheckAction, IDLE as ActionState);
  return (
    <form method="post" onSubmit={onSubmit} className="space-y-2">
      <Button type="submit" variant="secondary" disabled={pending} aria-busy={pending}>{t('runNow')}</Button>
      <Result state={state} clientError={clientError} />
    </form>
  );
}
