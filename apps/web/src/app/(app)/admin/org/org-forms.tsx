'use client';
import { useTranslations } from 'next-intl';
import { Alert, Field, Input } from '@mmgc/ui';
import { SubmitButton } from '@/components/submit-button';
import { useFormAction } from '@/components/use-form-action';
import { IDLE, type ActionState } from '@/lib/action-state';
import { createBranchAction, createConcernAction, updateBranchAction, updateConcernAction } from './actions';

function Result({ state }: { state: ActionState }) {
  if (state.status === 'error') return <Alert tone="danger">{state.message}</Alert>;
  if (state.status === 'ok' && state.message) return <Alert tone="ok">{state.message}</Alert>;
  return null;
}

const fieldErrors = (s: ActionState) => (s.status === 'error' ? s.fieldErrors ?? {} : {});

export function CreateBranchForm() {
  const t = useTranslations('org');
  const { state, pending, onSubmit } = useFormAction(createBranchAction, IDLE as ActionState);
  const fe = fieldErrors(state);
  return (
    <form method="post" onSubmit={onSubmit} className="grid gap-3 sm:grid-cols-[8rem_1fr_1fr_auto] sm:items-end">
      <Field label={t('code')} htmlFor="b-code" hint={t('codeHintBranch')} error={fe.code}>
        <Input id="b-code" name="code" required aria-invalid={!!fe.code} />
      </Field>
      <Field label={t('name')} htmlFor="b-name" error={fe.name}>
        <Input id="b-name" name="name" required aria-invalid={!!fe.name} />
      </Field>
      <Field label={t('address')} htmlFor="b-address" error={fe.address}>
        <Input id="b-address" name="address" />
      </Field>
      <SubmitButton pending={pending}>{t('addBranch')}</SubmitButton>
      <div className="sm:col-span-4"><Result state={state.status === 'error' && Object.keys(fe).length ? IDLE : state} /></div>
    </form>
  );
}

export function EditBranchForm({ branch }: { branch: { id: string; name: string; address: string; active: boolean } }) {
  const t = useTranslations();
  const { state, pending, onSubmit } = useFormAction(updateBranchAction, IDLE as ActionState);
  const fe = fieldErrors(state);
  return (
    <form method="post" onSubmit={onSubmit} aria-label={branch.name} className="space-y-4">
      <input type="hidden" name="id" value={branch.id} />
      <Field label={t('org.name')} htmlFor={`bn-${branch.id}`} error={fe.name}>
        <Input id={`bn-${branch.id}`} name="name" defaultValue={branch.name} required aria-invalid={!!fe.name} />
      </Field>
      <Field label={t('org.address')} htmlFor={`ba-${branch.id}`} error={fe.address}>
        <Input id={`ba-${branch.id}`} name="address" defaultValue={branch.address} aria-invalid={!!fe.address} />
      </Field>
      <label className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" name="active" defaultChecked={branch.active} className="size-4" />{t('org.active')}</label>
      <Result state={state.status === 'error' && Object.keys(fe).length ? IDLE : state} />
      <SubmitButton variant="secondary" pending={pending}>{t('common.save')}</SubmitButton>
    </form>
  );
}

export function CreateConcernForm() {
  const t = useTranslations('org');
  const { state, pending, onSubmit } = useFormAction(createConcernAction, IDLE as ActionState);
  const fe = fieldErrors(state);
  return (
    <form method="post" onSubmit={onSubmit} className="grid gap-3 sm:grid-cols-[8rem_1fr_auto] sm:items-end">
      <Field label={t('code')} htmlFor="c-code" hint={t('codeHintConcern')} error={fe.code}><Input id="c-code" name="code" required aria-invalid={!!fe.code} /></Field>
      <Field label={t('name')} htmlFor="c-name" error={fe.name}><Input id="c-name" name="name" required aria-invalid={!!fe.name} /></Field>
      <SubmitButton pending={pending}>{t('addConcern')}</SubmitButton>
      <div className="sm:col-span-3"><Result state={state.status === 'error' && Object.keys(fe).length ? IDLE : state} /></div>
    </form>
  );
}

export function EditConcernForm({ concern }: { concern: { id: string; name: string; active: boolean } }) {
  const t = useTranslations();
  const { state, pending, onSubmit } = useFormAction(updateConcernAction, IDLE as ActionState);
  const fe = fieldErrors(state);
  return (
    <form method="post" onSubmit={onSubmit} aria-label={concern.name} className="space-y-4">
      <input type="hidden" name="id" value={concern.id} />
      <Field label={t('org.name')} htmlFor={`cn-${concern.id}`} error={fe.name}>
        <Input id={`cn-${concern.id}`} name="name" defaultValue={concern.name} required aria-invalid={!!fe.name} />
      </Field>
      <label className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" name="active" defaultChecked={concern.active} className="size-4" />{t('org.active')}</label>
      <Result state={state.status === 'error' && Object.keys(fe).length ? IDLE : state} />
      <SubmitButton variant="secondary" pending={pending}>{t('common.save')}</SubmitButton>
    </form>
  );
}
