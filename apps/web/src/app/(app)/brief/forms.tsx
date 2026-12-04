'use client';
import { useTranslations } from 'next-intl';
import { ActionForm } from '../funding/forms';
import { buildBriefAction } from './actions';

export function BuildBriefForm() {
  const t = useTranslations('ai.brief');
  return <ActionForm action={buildBriefAction} hidden={{}} submit={t('build')} />;
}
