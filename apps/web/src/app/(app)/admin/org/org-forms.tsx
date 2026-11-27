'use client';
import { useActionState } from 'react';
import { useTranslations } from 'next-intl';
import { Alert, Field, Input } from '@mmgc/ui';
import { SubmitButton } from '@/components/submit-button';
import { IDLE, type ActionState } from '@/lib/action-state';
import { createBranchAction, createConcernAction, updateBranchAction, updateConcernAction } from './actions';

function Result({ state }: { state: ActionState }) {
  if (state.status === 'error') return <Alert tone="danger">{state.message}</Alert>;
  if (state.status === 'ok' && state.message) return <Alert tone="ok">{state.message}</Alert>;
  return null;
}

export function CreateBranchForm() {
  const t = useTranslations('org');
  const [state, action] = useActionState(createBranchAction, IDLE);
  const fe = state.status === 'error' ? state.fieldErrors ?? {} : {};
  return (
    <form action={action} className="grid gap-3 sm:grid-cols-[8rem_1fr_1fr_auto] sm:items-end">
      <Field label={t('code')} htmlFor="b-code" hint={t('codeHintBranch')} error={fe.code}>
        <Input id="b-code" name="code" required />
      </Field>
      <Field label={t('name')} htmlFor="b-name" error={fe.name}>
        <Input id="b-name" name="name" required />
      </Field>
      <Field label={t('address')} htmlFor="b-address">
        <Input id="b-address" name="address" />
      </Field>
      <SubmitButton>{t('addBranch')}</SubmitButton>
      <div className="sm:col-span-4"><Result state={state.status === 'error' && Object.keys(fe).length ? IDLE : state} /></div>
    </form>
  );
}

export function EditBranchForm({ branch }: { branch: { id: string; name: string; address: string; active: boolean } }) {
  const t = useTranslations();
  const [state, action] = useActionState(updateBranchAction, IDLE);
  return (
    <form action={action} className="grid gap-3 sm:grid-cols-[1fr_1fr_auto_auto] sm:items-end">
      <input type="hidden" name="id" value={branch.id} />
      <Field label={t('org.name')} htmlFor={`bn-${branch.id}`}><Input id={`bn-${branch.id}`} name="name" defaultValue={branch.name} /></Field>
      <Field label={t('org.address')} htmlFor={`ba-${branch.id}`}><Input id={`ba-${branch.id}`} name="address" defaultValue={branch.address} /></Field>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="active" defaultChecked={branch.active} className="size-4" />{t('org.active')}</label>
      <SubmitButton variant="secondary">{t('common.save')}</SubmitButton>
      <div className="sm:col-span-4"><Result state={state} /></div>
    </form>
  );
}

export function CreateConcernForm() {
  const t = useTranslations('org');
  const [state, action] = useActionState(createConcernAction, IDLE);
  const fe = state.status === 'error' ? state.fieldErrors ?? {} : {};
  return (
    <form action={action} className="grid gap-3 sm:grid-cols-[8rem_1fr_auto] sm:items-end">
      <Field label={t('code')} htmlFor="c-code" hint={t('codeHintConcern')} error={fe.code}><Input id="c-code" name="code" required /></Field>
      <Field label={t('name')} htmlFor="c-name" error={fe.name}><Input id="c-name" name="name" required /></Field>
      <SubmitButton>{t('addConcern')}</SubmitButton>
      <div className="sm:col-span-3"><Result state={state.status === 'error' && Object.keys(fe).length ? IDLE : state} /></div>
    </form>
  );
}

export function EditConcernForm({ concern }: { concern: { id: string; name: string; active: boolean } }) {
  const t = useTranslations();
  const [state, action] = useActionState(updateConcernAction, IDLE);
  return (
    <form action={action} className="grid gap-3 sm:grid-cols-[1fr_auto_auto] sm:items-end">
      <input type="hidden" name="id" value={concern.id} />
      <Field label={t('org.name')} htmlFor={`cn-${concern.id}`}><Input id={`cn-${concern.id}`} name="name" defaultValue={concern.name} /></Field>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="active" defaultChecked={concern.active} className="size-4" />{t('org.active')}</label>
      <SubmitButton variant="secondary">{t('common.save')}</SubmitButton>
      <div className="sm:col-span-3"><Result state={state} /></div>
    </form>
  );
}
