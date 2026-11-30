'use client';
// Owner: T4. Link the customer to the referral partner who brought them (customers.edit).
import { useTranslations } from 'next-intl';
import { Alert, Field, Select } from '@mmgc/ui';
import { SubmitButton } from '@/components/submit-button';
import { useFormAction } from '@/components/use-form-action';
import { IDLE, type ActionState } from '@/lib/action-state';
import { linkReferralAction } from '../actions';

export function ReferralLinkForm({ customerId, current, partners }: { customerId: string; current: string | null; partners: { id: string; name: string }[] }) {
  const t = useTranslations('customer360.referral');
  const { state, pending, onSubmit } = useFormAction(linkReferralAction, IDLE as ActionState);
  const fe = state.status === 'error' ? state.fieldErrors ?? {} : {};
  return (
    <form method="post" onSubmit={onSubmit} className="flex flex-wrap items-end gap-3">
      <input type="hidden" name="customerId" value={customerId} />
      <Field label={t('pick')} htmlFor="referral-partner" error={fe.partnerId} className="min-w-56 flex-1">
        <Select id="referral-partner" name="partnerId" defaultValue={current ?? ''}>
          <option value="">{t('noneOption')}</option>
          {partners.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </Select>
      </Field>
      <SubmitButton variant="secondary" pending={pending}>{t('save')}</SubmitButton>
      <div className="basis-full empty:hidden">
        {state.status === 'error' && <Alert tone="danger">{state.message}</Alert>}
        {state.status === 'ok' && state.message && <Alert tone="ok">{state.message}</Alert>}
      </div>
    </form>
  );
}
