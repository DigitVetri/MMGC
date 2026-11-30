'use client';
// D-7: the loan page's "Generate documents again" (shown when a booked loan is missing any of its three PDFs).
import { useTranslations } from 'next-intl';
import { Alert } from '@mmgc/ui';
import { SubmitButton } from '@/components/submit-button';
import { useFormAction } from '@/components/use-form-action';
import { IDLE, type ActionState } from '@/lib/action-state';
import { generateDocumentsAgainAction } from '../actions';

export function GenerateDocumentsForm({ loanId }: { loanId: string }) {
  const t = useTranslations('goldLoan');
  const { state, pending, onSubmit } = useFormAction(generateDocumentsAgainAction, IDLE as ActionState);
  return (
    <form method="post" onSubmit={onSubmit} className="space-y-2">
      <input type="hidden" name="loanId" value={loanId} />
      {state.status === 'error' && <Alert tone="danger">{state.message}</Alert>}
      {state.status === 'ok' && state.message && <Alert tone="ok">{state.message}</Alert>}
      <SubmitButton pending={pending} variant="secondary">{t('loan.generateAgain')}</SubmitButton>
    </form>
  );
}
