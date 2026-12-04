'use client';
import { useTranslations } from 'next-intl';
import { Field, Input, Select } from '@mmgc/ui';
import { ActionForm } from '../../funding/forms';
import { decideRefundAction } from './actions';

export function DecideRefundForm({ id }: { id: string }) {
  const t = useTranslations('online');
  return (
    <ActionForm action={decideRefundAction} hidden={{ id }} submit={t('decide')}>
      <Field label={t('decision')} htmlFor={`dr-${id}`}>
        <Select id={`dr-${id}`} name="decision" required defaultValue="">
          <option value="" disabled>—</option><option value="APPROVE">{t('approveRefund')}</option><option value="REJECT">{t('rejectRefund')}</option>
        </Select>
      </Field>
      <Field label={t('note')} htmlFor={`dn-${id}`} hint={t('noteHint')}><Input id={`dn-${id}`} name="note" maxLength={300} /></Field>
    </ActionForm>
  );
}
