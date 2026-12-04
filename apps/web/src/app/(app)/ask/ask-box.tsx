'use client';
// Stage 10 · F: ask a plain question (Tamil or English; the mic types it); the answer is a list from live data, within
// what you may see, each row linking to its record.
import { useTranslations } from 'next-intl';
import { Alert, Button, Field } from '@mmgc/ui';
import { useFormAction } from '@/components/use-form-action';
import { VoiceNote } from '@/components/voice/voice-note';
import { IDLE, type ActionState } from '@/lib/action-state';
import type { AskResult } from '@mmgc/collection';
import { askAction } from './actions';

export function AskBox() {
  const t = useTranslations('ai.ask');
  const { state, pending, onSubmit } = useFormAction(askAction, IDLE as ActionState<AskResult>);
  const r = state.status === 'ok' ? (state.data as AskResult | undefined) : undefined;
  return (
    <div className="space-y-4">
      <form method="post" onSubmit={onSubmit} className="space-y-3" aria-label={t('ask')}>
        <Field label={t('question')} htmlFor="ask-q" hint={t('examples')}><VoiceNote id="ask-q" name="question" rows={2} maxLength={500} required /></Field>
        <Button type="submit" disabled={pending}>{pending ? t('asking') : t('ask')}</Button>
      </form>
      {state.status === 'error' && <Alert tone="danger">{state.message}</Alert>}
      {r?.kind === 'REFUSED' && <Alert tone="warn">{t(`refused_${r.why}`)}</Alert>}
      {r?.kind === 'UNKNOWN' && <Alert tone="warn">{t('unknown', { reason: r.reason })}</Alert>}
      {r?.kind === 'ANSWER' && (
        <section className="space-y-2 rounded-xl border border-line bg-surface p-4">
          <h2 className="font-semibold">{r.answer.title}</h2>
          <p className="text-sm">{r.answer.summary}</p>
          <table className="w-full text-sm">
            <thead><tr className="text-left text-xs text-muted">{r.answer.columns.map((c) => <th key={c}>{c}</th>)}</tr></thead>
            <tbody>{r.answer.rows.map((row, i) => <tr key={i} className="border-b border-line">{row.cells.map((c, j) => <td key={j} className="py-1">{j === 0 && row.href ? <a className="underline" href={row.href}>{c}</a> : c}</td>)}</tr>)}</tbody>
          </table>
          <p className="text-xs text-muted">{t('fromData')}</p>
        </section>
      )}
    </div>
  );
}
