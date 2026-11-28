'use client';
import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Alert, Button, Field, Textarea } from '@mmgc/ui';
import { SubmitButton } from '@/components/submit-button';
import { useFormAction } from '@/components/use-form-action';
import { IDLE, type ActionState } from '@/lib/action-state';
import { revealKycAction } from './actions';

/** How long a revealed value stays on screen before it is hidden again. */
export const REVEAL_SHOW_MS = 60_000;

type Props = { customerId: string; secretId: string; masked: string; label: string };

/**
 * Compliance-only "Show full number": a typed reason, then the value for a minute (audited on the server).
 * Hiding (button or timeout) remounts the inner form, so the value is dropped from component state as well as the
 * screen. Exported for the Customer 360 (T4) to reuse: `<RevealKyc customerId secretId masked label />`.
 */
export function RevealKyc(props: Props) {
  const [generation, setGeneration] = useState(0);
  const hide = useCallback(() => setGeneration((g) => g + 1), []);
  return <RevealKycInner key={generation} {...props} onHide={hide} />;
}

function RevealKycInner({ customerId, secretId, masked, label, onHide }: Props & { onHide: () => void }) {
  const t = useTranslations('customers');
  const [openForm, setOpenForm] = useState(false);
  const { state, pending, onSubmit } = useFormAction(revealKycAction, IDLE as ActionState<{ secretId: string; secret: string }>);
  const shown = state.status === 'ok' && state.data?.secretId === secretId ? state.data.secret : null;

  useEffect(() => {
    if (!shown) return;
    const timer = setTimeout(onHide, REVEAL_SHOW_MS);
    return () => clearTimeout(timer);
  }, [shown, onHide]);

  const fieldId = `reveal-reason-${secretId}`;
  const fe = state.status === 'error' ? state.fieldErrors ?? {} : {};
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium tabular-nums">{shown ?? masked}</span>
        {shown ? (
          <Button size="sm" variant="ghost" onClick={onHide}>{t('reveal.hide')}</Button>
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
