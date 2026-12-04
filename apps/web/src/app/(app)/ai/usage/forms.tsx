'use client';
import { useTranslations } from 'next-intl';
import { Field, Input } from '@mmgc/ui';
import { ActionForm } from '../../funding/forms';
import { resumeAiTypeAction } from './actions';

export function ResumeTypeForm({ pauseId }: { pauseId: string }) {
  const t = useTranslations('ai.usage');
  return (
    <ActionForm action={resumeAiTypeAction} hidden={{ pauseId }} submit={t('resume')}>
      <Field label={t('reason')} htmlFor={`rt-${pauseId}`}><Input id={`rt-${pauseId}`} name="reason" minLength={5} required /></Field>
    </ActionForm>
  );
}
