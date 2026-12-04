'use client';
import { useTranslations } from 'next-intl';
import { Field, Input, Select } from '@mmgc/ui';
import { ActionForm } from '../../funding/forms';
import { placeGatewayPaymentAction, postGatewayPaymentAction, prepareRefundAction } from './actions';

export function PostForm({ id }: { id: string }) {
  const t = useTranslations('online');
  return (
    <ActionForm action={postGatewayPaymentAction} hidden={{ id }} submit={t('post')}>
      <Field label={t('excess')} htmlFor={`ex-${id}`} hint={t('excessHint')}>
        <Select id={`ex-${id}`} name="excessChoice" defaultValue="">
          <option value="">—</option><option value="CUSTOMER_CREDIT">{t('excess_CUSTOMER_CREDIT')}</option><option value="REFUND">{t('excess_REFUND')}</option>
        </Select>
      </Field>
    </ActionForm>
  );
}

export function PlaceForm({ id }: { id: string }) {
  const t = useTranslations('online');
  return (
    <ActionForm action={placeGatewayPaymentAction} hidden={{ id }} submit={t('place')}>
      <Field label={t('loanNo')} htmlFor={`pl-${id}`}><Input id={`pl-${id}`} name="subHead" required maxLength={40} /></Field>
      <Field label={t('reason')} htmlFor={`pr-${id}`}><Input id={`pr-${id}`} name="reason" required minLength={5} maxLength={300} /></Field>
    </ActionForm>
  );
}

export function RefundForm({ id }: { id: string }) {
  const t = useTranslations('online');
  return (
    <ActionForm action={prepareRefundAction} hidden={{ id }} submit={t('refund')}>
      <Field label={t('refundReason')} htmlFor={`rf-${id}`}><Input id={`rf-${id}`} name="reason" required minLength={5} maxLength={300} /></Field>
    </ActionForm>
  );
}
