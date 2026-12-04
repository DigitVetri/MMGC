'use client';
import { useTranslations } from 'next-intl';
import { Field, Select, Textarea } from '@mmgc/ui';
import { ActionForm } from '../../funding/forms';
import { decideFlagAction } from './actions';

export function DecideFlagForm({ flagId }: { flagId: string }) {
  const t = useTranslations('compliance');
  return (
    <details><summary className="cursor-pointer text-sm font-medium">{t('decide')}</summary>
      <ActionForm action={decideFlagAction} hidden={{ flagId }} submit={t('decide')}>
        <Field label={t('decision')} htmlFor={`fd-${flagId}`}><Select id={`fd-${flagId}`} name="decision" required defaultValue=""><option value="" disabled>{t('choose')}</option><option value="CLEARED">{t('status.CLEARED')}</option><option value="CONFIRMED">{t('status.CONFIRMED')}</option></Select></Field>
        <Field label={t('reason')} htmlFor={`fr-${flagId}`}><Textarea id={`fr-${flagId}`} name="reason" rows={2} minLength={3} required /></Field>
      </ActionForm>
    </details>
  );
}
