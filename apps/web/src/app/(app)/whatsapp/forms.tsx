'use client';
import { useTranslations } from 'next-intl';
import { Field, Input, Select } from '@mmgc/ui';
import { ActionForm } from '../funding/forms';
import { consentAction, metaTemplateAction } from './actions';

export function ConsentForm() {
  const t = useTranslations('whatsapp');
  return (
    <ActionForm action={consentAction} hidden={{}} submit={t('saveConsent')}>
      <Field label={t('cid')} htmlFor="wc-cid"><Input id="wc-cid" name="cid" required maxLength={20} /></Field>
      <Field label={t('consent')} htmlFor="wc-g">
        <Select id="wc-g" name="given" required defaultValue=""><option value="" disabled>—</option><option value="YES">{t('consentYes')}</option><option value="NO">{t('consentNo')}</option></Select>
      </Field>
      <Field label={t('note')} htmlFor="wc-n"><Input id="wc-n" name="note" maxLength={200} /></Field>
    </ActionForm>
  );
}

export function MetaTemplateForm({ kind, language, current }: { kind: string; language: string; current: string | null }) {
  const t = useTranslations('whatsapp');
  return (
    <ActionForm action={metaTemplateAction} hidden={{ kind, language }} submit={t('saveMeta')}>
      <Field label={t('metaName')} htmlFor={`mt-${kind}-${language}`}><Input id={`mt-${kind}-${language}`} name="metaName" required maxLength={512} pattern="[a-z0-9_]+" defaultValue={current ?? ''} /></Field>
    </ActionForm>
  );
}
