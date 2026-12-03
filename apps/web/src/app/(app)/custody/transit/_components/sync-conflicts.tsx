'use client';
// Owner: Stage 4 track C. Open offline sync conflicts (never overwritten): what the runner's phone recorded, why it did
// not apply, both clocks; the OH records what was found (two-step confirm). The stale step is never applied again.
import { useCallback, useId, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Alert, Badge, Field, Input } from '@mmgc/ui';
import { ConfirmButton } from '@/components/confirm-button';
import { useFormAction } from '@/components/use-form-action';
import { IDLE, type ActionState } from '@/lib/action-state';
import { resolveSyncConflictAction } from '../actions';

export interface ConflictView {
  id: string;
  kind: 'START_HANDOVER' | 'RECEIVE_HANDOVER' | 'CHECKPOINT' | 'COLLECTION';
  result: 'CONFLICT' | 'REJECTED';
  reason: string;
  lotNo: string | null;
  lotFrozen: boolean;
  runnerName: string;
  phoneTime: string;
  serverTime: string;
  clockAhead: boolean;
}

function reasonKey(reason: string): string | null {
  return /^[A-Z_]+$/.test(reason) ? reason : null;
}

function ResolveForm({ c, onResolved }: { c: ConflictView; onResolved: (message: string) => void }) {
  const t = useTranslations('transit.conflicts');
  const tc = useTranslations('common');
  const id = useId();
  // The resolved conflict leaves the list in the same refresh that returns the result (this item unmounts before its
  // own state could show it), so the confirmation is handed to the list as soon as the action returns.
  const act = useCallback(async (prev: ActionState, fd: FormData): Promise<ActionState> => {
    const r = await resolveSyncConflictAction(prev, fd);
    if (r.status === 'ok' && r.message) onResolved(r.message);
    return r;
  }, [onResolved]);
  const { state, pending, clientError, onSubmit } = useFormAction(act, IDLE as ActionState);
  if (state.status === 'ok') return null;
  const error = clientError ?? (state.status === 'error' ? state.message : null);
  return (
    <form method="post" onSubmit={onSubmit} className="space-y-2">
      <input type="hidden" name="offlineActionId" value={c.id} />
      <Field label={t('note')} htmlFor={`${id}-note`} hint={t('noteHint')}>
        <Input id={`${id}-note`} name="note" maxLength={1000} required minLength={3} />
      </Field>
      {error && <Alert tone="danger">{error}</Alert>}
      <ConfirmButton
        label={t('resolve')} confirmLabel={t('resolveConfirm')} cancelLabel={tc('cancel')} variant="primary" pending={pending} resetKey={c.id}
        ariaLabel={t('resolveLabel', { lotNo: c.lotNo ?? '—' })}
      />
    </form>
  );
}

export function SyncConflicts({ conflicts, canResolve }: { conflicts: ConflictView[]; canResolve: boolean }) {
  const t = useTranslations('transit.conflicts');
  const [resolved, setResolved] = useState<string | null>(null);
  const done = resolved && <Alert tone="ok">{resolved}</Alert>;
  if (!conflicts.length) return <>{done}<p className="text-sm text-muted">{t('empty')}</p></>;
  return (
    <>
    {done}
    <ul className="space-y-3">
      {conflicts.map((c) => {
        const key = reasonKey(c.reason);
        const text = key && t.has(`reasons.${key}` as never) ? t(`reasons.${key}` as never) : c.reason.replace(/^(?:REFUSED|INVALID): /, '');
        return (
          <li key={c.id} className="space-y-2 rounded-lg border border-line p-3">
            <p className="flex flex-wrap items-center gap-2">
              <span className="font-semibold text-ink">{c.lotNo ?? t('noLot')}</span>
              <Badge tone={c.result === 'CONFLICT' ? 'danger' : 'warn'}>{t(c.result)}</Badge>
              {c.lotFrozen && <Badge tone="danger">{t('lotFrozen')}</Badge>}
            </p>
            <p className="text-sm text-ink">{t(`kind.${c.kind}`)} · {t('by', { name: c.runnerName })}</p>
            <p className="text-sm text-ink">{text}</p>
            <p className="text-xs text-muted">
              {t('phoneTime', { time: c.phoneTime })} · {t('serverTime', { time: c.serverTime })}
              {c.clockAhead && <> · <span className="text-warn-ink">{t('clockAhead')}</span></>}
            </p>
            {canResolve ? <ResolveForm c={c} onResolved={setResolved} /> : <p className="text-xs text-muted">{t('onlyOh')}</p>}
          </li>
        );
      })}
    </ul>
    </>
  );
}
