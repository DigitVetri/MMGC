'use client';
// Owner: T4. Add / edit a referral partner.
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { REFERRAL_PARTNER_TYPES, type ReferralPartnerType } from '@mmgc/domain';
import { Alert, Field, Input, Select, Textarea } from '@mmgc/ui';
import { SubmitButton } from '@/components/submit-button';
import { useFormAction } from '@/components/use-form-action';
import { IDLE, type ActionState } from '@/lib/action-state';
import { createPartnerAction, updatePartnerAction } from './actions';

export interface PartnerView {
  id: string;
  name: string;
  phone: string | null;
  type: ReferralPartnerType;
  notes: string;
  active: boolean;
  customerCount: number;
}

function PartnerFields({ p, fe }: { p?: PartnerView; fe: Record<string, string> }) {
  const t = useTranslations('relationships.referrals');
  return (
    <>
      <Field label={t('name')} htmlFor="partner-name" error={fe.name}>
        <Input id="partner-name" name="name" required maxLength={120} defaultValue={p?.name} />
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t('phone')} htmlFor="partner-phone" error={fe.phone}>
          <Input id="partner-phone" name="phone" inputMode="tel" autoComplete="off" defaultValue={p?.phone ?? ''} />
        </Field>
        <Field label={t('type')} htmlFor="partner-type" error={fe.type}>
          <Select id="partner-type" name="type" defaultValue={p?.type ?? 'JEWELLER'}>
            {REFERRAL_PARTNER_TYPES.map((x) => <option key={x} value={x}>{t(`types.${x}`)}</option>)}
          </Select>
        </Field>
      </div>
      <Field label={t('notes')} htmlFor="partner-notes" hint={t('commissionLater')} error={fe.notes}>
        <Textarea id="partner-notes" name="notes" maxLength={1000} defaultValue={p?.notes ?? ''} />
      </Field>
      <label className="flex min-h-11 items-center gap-2 text-sm">
        <input type="checkbox" name="active" defaultChecked={p?.active ?? true} className="size-4" />
        {t('active')}
      </label>
    </>
  );
}

export function CreatePartnerForm() {
  const t = useTranslations('relationships.referrals');
  const { state, pending, onSubmit } = useFormAction(createPartnerAction, IDLE as ActionState<{ partnerId: string }>);
  const fe = state.status === 'error' ? state.fieldErrors ?? {} : {};
  if (state.status === 'ok' && state.data) {
    return (
      <div className="space-y-4">
        <Alert tone="ok">{state.message}</Alert>
        <Link className="text-sm text-accent underline" href={`/referrals?open=${state.data.partnerId}`} scroll={false} replace>{t('openPartner')}</Link>
      </div>
    );
  }
  return (
    <form method="post" onSubmit={onSubmit} className="space-y-4">
      <PartnerFields fe={fe} />
      {state.status === 'error' && <Alert tone="danger">{state.message}</Alert>}
      <SubmitButton pending={pending}>{t('create')}</SubmitButton>
    </form>
  );
}

export function EditPartnerForm({ partner }: { partner: PartnerView }) {
  const t = useTranslations('relationships.referrals');
  const { state, pending, onSubmit } = useFormAction(updatePartnerAction, IDLE as ActionState);
  const fe = state.status === 'error' ? state.fieldErrors ?? {} : {};
  return (
    <form method="post" onSubmit={onSubmit} className="space-y-4">
      <input type="hidden" name="partnerId" value={partner.id} />
      <p className="text-sm text-muted">{t('customers')}: <span className="tabular-nums text-ink">{partner.customerCount}</span></p>
      <PartnerFields p={partner} fe={fe} />
      {state.status === 'error' && <Alert tone="danger">{state.message}</Alert>}
      {state.status === 'ok' && state.message && <Alert tone="ok">{state.message}</Alert>}
      <SubmitButton pending={pending}>{t('save')}</SubmitButton>
    </form>
  );
}
