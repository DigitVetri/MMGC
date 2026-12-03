'use client';
// Owner: Stage 6 track A. The "Revalue now" button on /risk/bands (OH, MD).
import { useTranslations } from 'next-intl';
import { Button } from '@mmgc/ui';
import { Result } from '@/components/takeover-forms';
import { useFormAction } from '@/components/use-form-action';
import { IDLE, type ActionState } from '@/lib/action-state';
import { revalueNowAction } from '../actions';

export function RevalueButton() {
  const t = useTranslations('risk.revalue');
  const { state, pending, clientError, onSubmit } = useFormAction(revalueNowAction, IDLE as ActionState);
  return (
    <form method="post" onSubmit={onSubmit} className="space-y-2">
      <Button type="submit" variant="secondary" disabled={pending}>{t('button')}</Button>
      <Result state={state} clientError={clientError} />
    </form>
  );
}
