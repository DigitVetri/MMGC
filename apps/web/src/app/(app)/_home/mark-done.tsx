'use client';
import { useTranslations } from 'next-intl';
import { Check } from 'lucide-react';
import { SubmitButton } from '@/components/submit-button';
import { useFormAction } from '@/components/use-form-action';
import { IDLE, type ActionState } from '@/lib/action-state';
import { completeActionItemAction } from './actions';

/** "Mark done" for one My-actions item (the item's own link stays the main tap target). */
export function MarkDone({ itemId, itemText }: { itemId: string; itemText: string }) {
  const t = useTranslations('home');
  const { state, pending, onSubmit } = useFormAction(completeActionItemAction, IDLE as ActionState);
  return (
    <form method="post" onSubmit={onSubmit} className="flex shrink-0 flex-col items-end gap-1">
      <input type="hidden" name="itemId" value={itemId} />
      <SubmitButton variant="secondary" pending={pending} className="min-h-11 sm:min-h-0">
        <Check aria-hidden className="size-4" />
        <span className="sr-only">{t('markDoneFor', { item: itemText })}</span>
        <span aria-hidden>{t('markDone')}</span>
      </SubmitButton>
      {state.status === 'error' && <p role="alert" className="text-xs text-danger">{state.message}</p>}
    </form>
  );
}
