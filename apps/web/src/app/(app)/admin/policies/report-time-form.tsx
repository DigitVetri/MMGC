'use client';
// Owner: 3b track F. policies.dailyReportTime (IST; an operational placeholder of 08:00 until MMGC answers F-4): the time
// the daily auto-approval report is sent to the OH and every MD. Saved through the Settings screen's own action.
import { useTranslations } from 'next-intl';
import { Alert, Button, Field, Input } from '@mmgc/ui';
import { useFormAction } from '@/components/use-form-action';
import { IDLE, type ActionState } from '@/lib/action-state';
import { updateSettingAction } from '../settings/actions';

export function ReportTimeForm({ value, version, isPlaceholder }: { value: string; version: number; isPlaceholder: boolean }) {
  const t = useTranslations('policies.settings');
  const tc = useTranslations('common');
  const { state, pending, onSubmit } = useFormAction(updateSettingAction, IDLE as ActionState, {
    prepare: (fd) => {
      fd.set('key', 'policies.dailyReportTime');
      fd.set('value', JSON.stringify(String(fd.get('time') ?? '')));
    },
  });
  const error = state.status === 'error' ? [state.message, ...Object.values(state.fieldErrors ?? {})].filter((m, i, a) => a.indexOf(m) === i).join(' ') : null;
  return (
    <form key={version} method="post" onSubmit={onSubmit} className="space-y-3" aria-label={t('title')}>
      <input type="hidden" name="expectedVersion" value={version} />
      <div className="flex flex-wrap items-end gap-3">
        <Field label={t('time')} htmlFor="policies-report-time" hint={isPlaceholder ? t('placeholder') : undefined}>
          <Input id="policies-report-time" name="time" type="time" defaultValue={value} className="max-w-40 tabular-nums" />
        </Field>
        <Field label={t('reason')} htmlFor="policies-report-reason" className="min-w-48 flex-1">
          <Input id="policies-report-reason" name="reason" />
        </Field>
        <Button type="submit" disabled={pending} aria-busy={pending}>{pending ? tc('saving') : tc('save')}</Button>
      </div>
      {error && <Alert tone="danger">{error}</Alert>}
      {state.status === 'ok' && <Alert tone="ok">{state.message}</Alert>}
    </form>
  );
}
