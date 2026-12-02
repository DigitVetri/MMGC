'use client';
// Owner: 3b track E. "Print the quote": queues today's FORECLOSURE_QUOTE PDF (document_jobs outbox; it appears with the
// loan's documents once generated).
import { useTranslations } from 'next-intl';
import { Alert } from '@mmgc/ui';
import { SubmitButton } from '@/components/submit-button';
import { useFormAction } from '@/components/use-form-action';
import { IDLE, type ActionState } from '@/lib/action-state';
import { requestForeclosureQuoteAction } from './emi-actions';

export function ForeclosurePrint({ loanId }: { loanId: string }) {
  const t = useTranslations('emi.foreclosure');
  const { state, pending, onSubmit } = useFormAction(requestForeclosureQuoteAction, IDLE as ActionState);
  return (
    <form method="post" onSubmit={onSubmit} className="space-y-2">
      <input type="hidden" name="loanId" value={loanId} />
      <SubmitButton variant="secondary" pending={pending}>{t('print')}</SubmitButton>
      {state.status === 'ok' && state.message && <Alert tone="ok">{state.message}</Alert>}
      {state.status === 'error' && <Alert tone="danger">{state.message}</Alert>}
    </form>
  );
}
