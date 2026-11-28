'use client';
import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Alert, Button, Field, Textarea } from '@mmgc/ui';
import { SubmitButton } from '@/components/submit-button';
import { useFormAction } from '@/components/use-form-action';
import { IDLE, type ActionState } from '@/lib/action-state';
import { revealKycAction } from './actions';

/** How long a revealed value stays on screen before it is hidden again. */
const SHOW_MS = 60_000;

/**
 * Compliance-only "Show full number": a typed reason, then the value for a minute (audited on the server).
 * Exported for the Customer 360 (T4) to reuse: `<RevealKyc customerId secretId masked />`.
 */
export function RevealKyc({ customerId, secretId, masked, label }: { customerId: string; secretId: string; masked: string; label: string }) {
  const t = useTranslations('customers');
  const [openForm, setOpenForm] = useState(false);
  const [shown, setShown] = useState<string | null>(null);
  const { state, pending, onSubmit } = useFormAction(revealKycAction, IDLE as ActionState<{ secretId: string; secret: string }>);

  useEffect(() => {
    if (state.status === 'ok' && state.data?.secretId === secretId) {
      setShown(state.data.secret);
      setOpenForm(false);
      const timer = setTimeout(() => setShown(null), SHOW_MS);
      return () => clearTimeout(timer);
    }
  }, [state, secretId]);

  const fieldId = `reveal-reason-${secretId}`;
  const fe = state.status === 'error' ? state.fieldErrors ?? {} : {};
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium tabular-nums">{shown ?? masked}</span>
        {shown ? (
          <Button size="sm" variant="ghost" onClick={() => setShown(null)}>{t('reveal.hide')}</Button>
        ) : !openForm && (
          <Button size="sm" variant="secondary" onClick={() => setOpenForm(true)} aria-label={t('reveal.showFor', { label })}>{t('reveal.show')}</Button>
        )}
      </div>
      {shown && <p className="text-xs text-muted">{t('reveal.auditedNote')}</p>}
      {openForm && !shown && (
        <form method="post" onSubmit={onSubmit} className="space-y-2 rounded-lg border border-line p-3">
          <input type="hidden" name="customerId" value={customerId} />
          <input type="hidden" name="secretId" value={secretId} />
          <Field label={t('reveal.reason')} htmlFor={fieldId} hint={t('reveal.reasonHint')} error={fe.reason}>
            <Textarea id={fieldId} name="reason" required minLength={5} maxLength={300} />
          </Field>
          {state.status === 'error' && !fe.reason && <Alert tone="danger">{state.message}</Alert>}
          <div className="flex flex-wrap gap-2">
            <SubmitButton pending={pending}>{t('reveal.confirm')}</SubmitButton>
            <Button variant="ghost" onClick={() => setOpenForm(false)}>{t('reveal.cancel')}</Button>
          </div>
        </form>
      )}
    </div>
  );
}
