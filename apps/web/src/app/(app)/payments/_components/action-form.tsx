'use client';
// Owner: 3b track A. One small keyed form (useFormAction, method="post"): hidden fields + the page's own inputs + a submit
// (or a two-step ConfirmButton for money-changing steps). Errors and field errors are shown in plain words above the button.
import type { ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { Alert } from '@mmgc/ui';
import { ConfirmButton } from '@/components/confirm-button';
import { SubmitButton } from '@/components/submit-button';
import { useFormAction } from '@/components/use-form-action';
import { IDLE, type ActionState } from '@/lib/action-state';

export function ActionForm({
  action, hidden, submitLabel, children, confirm, variant = 'primary', className, resetKey,
}: {
  action: (prev: ActionState, fd: FormData) => Promise<ActionState>;
  hidden: Record<string, string>;
  submitLabel: string;
  children?: ReactNode;
  /** Two-step confirm (no browser confirm()): the first click arms, the second submits. */
  confirm?: { confirmLabel: string };
  variant?: 'primary' | 'secondary' | 'danger';
  className?: string;
  /** Final review P-M14: inside a side panel, the record id — an armed confirm never carries to another record. */
  resetKey?: string | null;
}) {
  const tc = useTranslations('common');
  const { state, pending, onSubmit } = useFormAction(action, IDLE as ActionState);
  const errors = state.status === 'error'
    ? [state.message, ...Object.values(state.fieldErrors ?? {})].filter((m, i, a) => a.indexOf(m) === i).join(' ')
    : null;
  return (
    <form method="post" onSubmit={onSubmit} className={className ?? 'space-y-3'}>
      {Object.entries(hidden).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
      {children}
      {errors && <Alert tone="danger">{errors}</Alert>}
      {state.status === 'ok' && state.message && <Alert tone="ok">{state.message}</Alert>}
      {state.status !== 'ok' && (confirm
        ? <ConfirmButton label={submitLabel} confirmLabel={confirm.confirmLabel} cancelLabel={tc('cancel')} variant={variant} pending={pending} resetKey={resetKey} />
        : <SubmitButton pending={pending} variant={variant}>{submitLabel}</SubmitButton>)}
    </form>
  );
}
