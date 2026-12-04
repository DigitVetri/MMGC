'use client';
// Stage 8 · C: the daily close's small forms.
import { useTranslations } from 'next-intl';
import { DENOMINATIONS } from '@mmgc/domain';
import { Field, Input, Select, Textarea } from '@mmgc/ui';
import { ActionForm } from '../../funding/forms';
import { cashCountAction, explainAction, prepareCloseAction, reopenAction, signAction, witnessAction } from './actions';

export function PrepareCloseForm({ branches, today }: { branches: { id: string; name: string }[]; today: string }) {
  const t = useTranslations('close');
  return (
    <ActionForm action={prepareCloseAction} hidden={{}} submit={t('prepare')}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={t('branch')} htmlFor="pc-b"><Select id="pc-b" name="branchId" required defaultValue={branches[0]?.id ?? ''}>{branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</Select></Field>
        <Field label={t('day')} htmlFor="pc-d"><Input id="pc-d" name="businessDate" type="date" required defaultValue={today} max={today} /></Field>
      </div>
    </ActionForm>
  );
}

export function CashCountForm({ closeId, accountId }: { closeId: string; accountId: string }) {
  const t = useTranslations('close');
  return (
    <details><summary className="cursor-pointer text-sm font-medium">{t('count')}</summary>
      <ActionForm action={cashCountAction} hidden={{ closeId, accountId }} submit={t('saveCount')}>
        <p className="text-xs text-muted">{t('countHint')}</p>
        <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
          {DENOMINATIONS.map((d) => (
            <Field key={d.key} label={t(d.key.startsWith('n') ? 'noteLabel' : 'coin', { value: d.rupees })} htmlFor={`cc-${accountId}-${d.key}`}>
              <Input id={`cc-${accountId}-${d.key}`} name={d.key} inputMode="numeric" pattern="[0-9]*" defaultValue="0" />
            </Field>
          ))}
        </div>
      </ActionForm>
    </details>
  );
}

export function WitnessForm({ closeId, countId }: { closeId: string; countId: string }) {
  const t = useTranslations('close');
  return <ActionForm action={witnessAction} hidden={{ closeId, countId }} submit={t('witness')} variant="secondary" />;
}

export function ExplainForm({ closeId, code }: { closeId: string; code: string }) {
  const t = useTranslations('close');
  return (
    <details><summary className="cursor-pointer text-sm">{t('explain')}</summary>
      <ActionForm action={explainAction} hidden={{ closeId, code }} submit={t('explain')}>
        <Field label={t('note')} htmlFor={`ex-${code}`}><Textarea id={`ex-${code}`} name="note" rows={2} minLength={3} required /></Field>
        <Field label={t('clearsBy')} htmlFor={`exd-${code}`}><Input id={`exd-${code}`} name="clearsBy" type="date" /></Field>
      </ActionForm>
    </details>
  );
}

export function SignForm({ closeId, label }: { closeId: string; label: string }) {
  return <ActionForm action={signAction} hidden={{ closeId }} submit={label} />;
}

export function ReopenForm({ closeId }: { closeId: string }) {
  const t = useTranslations('close');
  return (
    <details><summary className="cursor-pointer text-sm">{t('reopen')}</summary>
      <ActionForm action={reopenAction} hidden={{ closeId }} submit={t('reopen')} variant="danger">
        <Field label={t('reason')} htmlFor="ro-r"><Textarea id="ro-r" name="reason" rows={2} minLength={3} required /></Field>
      </ActionForm>
    </details>
  );
}
