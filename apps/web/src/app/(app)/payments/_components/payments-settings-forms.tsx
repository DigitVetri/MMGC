'use client';
// Owner: 3b track A. The payments settings (each required with no default — "Not set" until an MD saves it): back-dating
// limit, MMGC's UPI id for the receipt QR, when interest income is recorded (CA), how interest on a corrected opening
// balance is charged. Saved through the shared settings action (versioned, audited, stale-save refused).
import { useTranslations } from 'next-intl';
import { Alert, Badge, Field, Input } from '@mmgc/ui';
import { SubmitButton } from '@/components/submit-button';
import { useFormAction } from '@/components/use-form-action';
import { IDLE, type ActionState } from '@/lib/action-state';
import { updateSettingAction } from '../../admin/settings/actions';

type Kind = { kind: 'int'; min: number; max: number } | { kind: 'text' } | { kind: 'choice'; options: readonly string[] };

export function PaymentSettingForm({ settingKey, label, version, value, input }: {
  settingKey: string; label: string; version: number; value: unknown; input: Kind;
}) {
  const t = useTranslations('payments.settings');
  const id = settingKey.replace(/\W/g, '-');
  const { state, pending, clientError, onSubmit } = useFormAction(updateSettingAction, IDLE as ActionState, {
    prepare: (fd) => {
      const raw = String(fd.get('raw') ?? '').trim();
      let v: unknown = raw;
      if (input.kind === 'int') {
        if (!/^\d+$/.test(raw)) throw new Error(t('wholeDays'));
        v = settingKey === 'payments.backdate' ? { maxDaysBack: Number(raw) } : Number(raw);
      }
      if (input.kind === 'choice' && !input.options.includes(raw)) throw new Error(t('choose'));
      fd.set('value', JSON.stringify(v));
      fd.set('key', settingKey);
    },
  });
  const current = value === null || value === undefined ? null
    : settingKey === 'payments.backdate' ? String((value as { maxDaysBack: number }).maxDaysBack) : String(value);
  const error = clientError ?? (state.status === 'error' ? [state.message, ...Object.values(state.fieldErrors ?? {})].join(' ') : null);
  return (
    <form key={version} method="post" onSubmit={onSubmit} className="space-y-2 rounded-lg border border-line p-3">
      <input type="hidden" name="expectedVersion" value={version} />
      <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
        {label} {current === null ? <Badge tone="warn">{t('notSet')}</Badge> : <Badge tone="ok">{t('set')}</Badge>}
      </p>
      {input.kind === 'choice' ? (
        <fieldset className="space-y-1">
          <legend className="sr-only">{label}</legend>
          {input.options.map((o) => (
            <label key={o} className="flex min-h-11 items-center gap-2 text-sm">
              <input type="radio" name="raw" value={o} defaultChecked={current === o} /> {t(`options.${o}`)}
            </label>
          ))}
        </fieldset>
      ) : (
        <Field label={label} htmlFor={`${id}-value`}>
          <Input id={`${id}-value`} name="raw" defaultValue={current ?? ''} inputMode={input.kind === 'int' ? 'numeric' : 'text'} autoComplete="off" />
        </Field>
      )}
      <Field label={t('reason')} htmlFor={`${id}-reason`}><Input id={`${id}-reason`} name="reason" /></Field>
      {error && <Alert tone="danger">{error}</Alert>}
      {state.status === 'ok' && <Alert tone="ok">{state.message}</Alert>}
      <SubmitButton pending={pending} variant="secondary">{t('save')}</SubmitButton>
    </form>
  );
}
