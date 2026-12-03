'use client';
// Stage 6 · E1: the margin-call buttons (approve the notice, mark it sent) and the extension form.
import { useTranslations } from 'next-intl';
import { Alert, Button, Field, Input, Textarea } from '@mmgc/ui';
import { useFormAction } from '@/components/use-form-action';
import { IDLE, type ActionState } from '@/lib/action-state';
import { approveMarginCallAction, extendMarginCallAction, markMarginCallSentAction } from './actions';

function OneButton({ id, action, label, variant = 'primary' }: { id: string; action: typeof approveMarginCallAction; label: string; variant?: 'primary' | 'secondary' }) {
  const { state, pending, clientError, onSubmit } = useFormAction(action, IDLE as ActionState);
  if (state.status === 'ok') return <Alert tone="ok">{state.message}</Alert>;
  return (
    <form method="post" onSubmit={onSubmit} className="space-y-2">
      <input type="hidden" name="id" value={id} />
      {(clientError || state.status === 'error') && <Alert tone="danger">{clientError ?? (state.status === 'error' ? state.message : '')}</Alert>}
      <Button type="submit" variant={variant} disabled={pending}>{label}</Button>
    </form>
  );
}

export function ApproveNoticeButton({ id }: { id: string }) {
  const t = useTranslations('marginCalls.detail');
  return <OneButton id={id} action={approveMarginCallAction} label={t('approveConfirm')} />;
}

export function MarkSentButton({ id }: { id: string }) {
  const t = useTranslations('marginCalls.detail');
  return <OneButton id={id} action={markMarginCallSentAction} label={t('markSent')} variant="secondary" />;
}

export function ExtendForm({ id, maxDays }: { id: string; maxDays: number }) {
  const t = useTranslations('marginCalls.detail');
  const { state, pending, clientError, onSubmit } = useFormAction(extendMarginCallAction, IDLE as ActionState);
  const err = (k: string) => (state.status === 'error' ? state.fieldErrors?.[k] : undefined);
  if (state.status === 'ok') return <Alert tone="ok">{state.message}</Alert>;
  return (
    <form method="post" onSubmit={onSubmit} className="space-y-3">
      <input type="hidden" name="id" value={id} />
      <Field label={t('days')} htmlFor={`mc-days-${id}`} error={err('days')}>
        <Input id={`mc-days-${id}`} name="days" type="number" min={1} max={maxDays} required className="w-32" />
      </Field>
      <Field label={t('reason')} htmlFor={`mc-reason-${id}`} error={err('reason')}>
        <Textarea id={`mc-reason-${id}`} name="reason" rows={2} minLength={3} maxLength={500} required />
      </Field>
      {(clientError || state.status === 'error') && <Alert tone="danger">{clientError ?? (state.status === 'error' ? state.message : '')}</Alert>}
      <Button type="submit" variant="secondary" disabled={pending}>{t('extendSubmit')}</Button>
    </form>
  );
}
