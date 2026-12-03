'use client';
// Final review P-M8: the EMI journey's customer step. The CID goes in the POST body (never the URL, like the gold-loan and
// purchase journeys); the server answers with a redirect that carries only the customer's id.
import { useTranslations } from 'next-intl';
import { Alert, Field, Input } from '@mmgc/ui';
import { SubmitButton } from '@/components/submit-button';
import { useFormAction } from '@/components/use-form-action';
import { IDLE, type ActionState } from '@/lib/action-state';
import { findEmiCustomerAction } from './actions';

export function EmiCustomerForm({ defaultCid, lookupError }: { defaultCid: string; lookupError: string | null }) {
  const t = useTranslations('emi');
  const { state, pending, onSubmit } = useFormAction(findEmiCustomerAction, IDLE as ActionState);
  const fe = state.status === 'error' ? state.fieldErrors ?? {} : {};
  const error = fe.cid ?? (state.status === 'error' ? state.message : null) ?? lookupError ?? undefined;
  return (
    <form method="post" onSubmit={onSubmit} className="flex flex-wrap items-end gap-3 rounded-xl border border-line bg-surface p-4" role="search" aria-label={t('book.customerStep')}>
      <Field label={t('book.cid')} htmlFor="emi-cid" hint={t('book.cidHint')} error={error}>
        <Input id="emi-cid" name="cid" defaultValue={defaultCid} autoComplete="off" autoCapitalize="characters" required className="w-48" />
      </Field>
      <SubmitButton pending={pending} variant="secondary">{t('book.find')}</SubmitButton>
    </form>
  );
}
