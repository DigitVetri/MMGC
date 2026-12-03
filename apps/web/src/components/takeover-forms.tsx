'use client';
// Owner: Stage 5 track A. Small client pieces shared by the takeover and lender screens: a keyed form (useFormAction) that
// shows its result, a two-step confirm form, and the two uploads (a lender receipt photo — optionally read by the AI —
// and a lender account proof), each posted to /takeovers/receipts and keyed.
import { useRouter } from 'next/navigation';
import { useState, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { Alert, Field } from '@mmgc/ui';
import { ConfirmButton } from '@/components/confirm-button';
import { SubmitButton } from '@/components/submit-button';
import { useFormAction } from '@/components/use-form-action';
import { IDLE, type ActionState } from '@/lib/action-state';
import { IDEMPOTENCY_FIELD, newIdempotencyKey } from '@/lib/idempotency';

type Action = (p: ActionState, fd: FormData) => Promise<ActionState>;
type Hidden = Record<string, string | number>;

export function Result({ state, clientError }: { state: ActionState; clientError?: string | null }) {
  if (clientError) return <Alert tone="danger">{clientError}</Alert>;
  if (state.status === 'error') return <Alert tone="danger">{state.message}</Alert>;
  if (state.status === 'ok' && state.message) return <Alert tone="ok">{state.message}</Alert>;
  return null;
}

/** A keyed form: hidden values, the fields (given the field errors), a submit button and the result. */
export function ActionForm({ action, hidden = {}, submitLabel, children, className, ariaLabel, variant }: {
  action: Action; hidden?: Hidden; submitLabel: string; children?: (fe: Record<string, string>) => ReactNode; className?: string; ariaLabel?: string;
  variant?: 'primary' | 'secondary' | 'danger';
}) {
  const { state, pending, clientError, onSubmit } = useFormAction(action, IDLE as ActionState);
  const fe = state.status === 'error' ? state.fieldErrors ?? {} : {};
  return (
    <form method="post" onSubmit={onSubmit} className={className ?? 'space-y-3'} aria-label={ariaLabel}>
      {Object.entries(hidden).map(([k, v]) => <input key={k} type="hidden" name={k} value={String(v)} />)}
      {children?.(fe)}
      <Result state={state} clientError={clientError} />
      <SubmitButton pending={pending} variant={variant}>{submitLabel}</SubmitButton>
    </form>
  );
}

/** A two-step (arm, then confirm) form for an action that changes something important. */
export function ConfirmForm({ action, hidden = {}, label, confirmLabel, children, variant = 'danger', resetKey }: {
  action: Action; hidden?: Hidden; label: string; confirmLabel: string; children?: ReactNode; variant?: 'primary' | 'danger'; resetKey?: string | number;
}) {
  const t = useTranslations('common');
  const { state, pending, clientError, onSubmit } = useFormAction(action, IDLE as ActionState);
  return (
    <form method="post" onSubmit={onSubmit} className="space-y-2">
      {Object.entries(hidden).map(([k, v]) => <input key={k} type="hidden" name={k} value={String(v)} />)}
      {children}
      <ConfirmButton label={label} confirmLabel={confirmLabel} cancelLabel={t('cancel')} variant={variant} pending={pending} resetKey={resetKey ?? null} />
      <Result state={state} clientError={clientError} />
    </form>
  );
}

async function post(url: string, body: FormData): Promise<{ ok: boolean; message?: string; [k: string]: unknown }> {
  body.set(IDEMPOTENCY_FIELD, newIdempotencyKey());
  try {
    const res = await fetch(url, { method: 'POST', body, credentials: 'same-origin' });
    const j = (await res.json().catch(() => null)) as { ok?: boolean; message?: string } | null;
    return { ...(j ?? {}), ok: res.ok && !!j?.ok };
  } catch {
    return { ok: false };
  }
}

/** A lender receipt photo for one lender loan (camera on phones); "read with AI" only when the setting allows it. */
export function ReceiptUpload({ lenderLoanId, aiAllowed, inputId }: { lenderLoanId: string; aiAllowed: boolean; inputId: string }) {
  const t = useTranslations('takeovers.receipts');
  const router = useRouter();
  const [ai, setAi] = useState(aiAllowed);
  const [dup, setDup] = useState(false);
  const [state, setState] = useState<{ kind: 'idle' | 'uploading' | 'saved' } | { kind: 'error'; message: string }>({ kind: 'idle' });
  const onChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setState({ kind: 'uploading' });
    const body = new FormData();
    body.set('file', file, file.name);
    body.set('lenderLoanId', lenderLoanId);
    body.set('readWithAi', String(ai));
    body.set('isDuplicate', String(dup));
    const r = await post('/takeovers/receipts', body);
    if (r.ok) { setState({ kind: 'saved' }); router.refresh(); } else setState({ kind: 'error', message: r.message ?? t('failed') });
    e.target.value = '';
  };
  return (
    <div className="space-y-2 rounded-lg border border-dashed border-line p-3">
      <Field label={t('photo')} htmlFor={inputId} hint={t('photoHint')} error={state.kind === 'error' ? state.message : undefined}>
        <input id={inputId} type="file" accept="image/jpeg,image/png,image/webp,application/pdf" capture="environment" onChange={onChange}
          disabled={state.kind === 'uploading'} className="block min-h-11 text-sm" />
      </Field>
      <div className="flex flex-wrap gap-4 text-sm">
        {aiAllowed && (
          <label className="flex min-h-11 items-center gap-2"><input type="checkbox" checked={ai} onChange={(e) => setAi(e.target.checked)} /> {t('readWithAi')}</label>
        )}
        <label className="flex min-h-11 items-center gap-2"><input type="checkbox" checked={dup} onChange={(e) => setDup(e.target.checked)} /> {t('duplicate')}</label>
      </div>
      {state.kind === 'uploading' && <p className="text-xs text-muted" role="status">{ai ? t('reading') : t('uploading')}</p>}
      {state.kind === 'saved' && <p className="text-xs text-ok" role="status">{t('saved')}</p>}
    </div>
  );
}

/** The proof of a lender account (passbook page, cancelled cheque or UPI screenshot): its stored key goes with the form. */
export function LenderAccountProof({ lenderId, inputId }: { lenderId: string; inputId: string }) {
  const t = useTranslations('lenders.accounts');
  const [state, setState] = useState<{ kind: 'idle' | 'uploading' } | { kind: 'saved'; key: string } | { kind: 'error'; message: string }>({ kind: 'idle' });
  const onChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setState({ kind: 'uploading' });
    const body = new FormData();
    body.set('file', file, file.name);
    body.set('lenderId', lenderId);
    const r = await post('/takeovers/receipts?purpose=proof', body);
    setState(r.ok && typeof r.proofFileKey === 'string' ? { kind: 'saved', key: r.proofFileKey } : { kind: 'error', message: r.message ?? t('proofFailed') });
  };
  return (
    <div className="space-y-1">
      <Field label={t('proof')} htmlFor={inputId} hint={t('proofHint')} error={state.kind === 'error' ? state.message : undefined}>
        <input id={inputId} type="file" accept="image/jpeg,image/png,image/webp,application/pdf" capture="environment" onChange={onChange}
          disabled={state.kind === 'uploading'} className="block min-h-11 text-sm" />
      </Field>
      {state.kind === 'uploading' && <p className="text-xs text-muted" role="status">{t('proofUploading')}</p>}
      {state.kind === 'saved' && (<><input type="hidden" name="proofFileKey" value={state.key} /><p className="text-xs text-ok" role="status">{t('proofSaved')}</p></>)}
    </div>
  );
}

/** A plain text filter over a list the page already has (no names in URLs). */
export function useFilter<T>(rows: T[], text: (r: T) => string) {
  const [q, setQ] = useState('');
  const needle = q.trim().toLowerCase();
  return { q, setQ, rows: needle ? rows.filter((r) => text(r).toLowerCase().includes(needle)) : rows };
}
