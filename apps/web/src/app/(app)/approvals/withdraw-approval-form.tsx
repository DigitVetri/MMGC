'use client';
// Final review P-I3: "Withdraw this approval" next to an approved request that was not carried out (a reason, then a
// two-step confirm). After it, the page offers a new request.
import { useId } from 'react';
import { useTranslations } from 'next-intl';
import { Field, Textarea } from '@mmgc/ui';
import { ActionForm } from '../payments/_components/action-form';
import { withdrawApprovalAction } from './withdraw-action';

export function WithdrawApprovalForm({ requestId, refText, back }: { requestId: string; refText: string; back: string }) {
  const t = useTranslations('workflow.withdraw');
  const id = useId();
  return (
    <details className="rounded-lg border border-line p-3">
      <summary className="flex min-h-11 cursor-pointer items-center text-sm font-medium">{t('heading', { ref: refText })}</summary>
      <div className="mt-2 space-y-2">
        <p className="text-sm text-muted">{t('hint')}</p>
        <ActionForm action={withdrawApprovalAction} hidden={{ requestId, back }} submitLabel={t('button')} confirm={{ confirmLabel: t('confirm') }} variant="danger"
          resetKey={requestId}>
          <Field label={t('reason')} htmlFor={`${id}-reason`}>
            <Textarea id={`${id}-reason`} name="reason" required minLength={3} maxLength={500} />
          </Field>
        </ActionForm>
      </div>
    </details>
  );
}
