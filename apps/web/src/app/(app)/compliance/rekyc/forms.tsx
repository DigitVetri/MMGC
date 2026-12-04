'use client';
import { useTranslations } from 'next-intl';
import { Field, Input, Select, Textarea } from '@mmgc/ui';
import { ActionForm } from '../../funding/forms';
import { confirmDeathAction, rekycAction, reportDeathAction, setRiskAction } from './actions';

export function SetRiskForm() {
  const t = useTranslations('compliance.rekyc');
  return (
    <ActionForm action={setRiskAction} hidden={{}} submit={t('setRisk')} keepOpen>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="CID" htmlFor="sr-c"><Input id="sr-c" name="cid" required /></Field>
        <Field label={t('level')} htmlFor="sr-l"><Select id="sr-l" name="level" required defaultValue=""><option value="" disabled>{t('choose')}</option>{(['LOW', 'MEDIUM', 'HIGH'] as const).map((l) => <option key={l} value={l}>{t(`levels.${l}`)}</option>)}</Select></Field>
      </div>
      <Field label={t('reason')} htmlFor="sr-r"><Textarea id="sr-r" name="reason" rows={2} minLength={3} required /></Field>
    </ActionForm>
  );
}

export function RekycForm({ customerId }: { customerId: string }) {
  const t = useTranslations('compliance.rekyc');
  return (
    <details><summary className="cursor-pointer text-sm">{t('recordRekyc')}</summary>
      <ActionForm action={rekycAction} hidden={{ customerId }} submit={t('recordRekyc')}>
        <Field label={t('collected')} htmlFor={`rk-${customerId}`}><Textarea id={`rk-${customerId}`} name="note" rows={2} minLength={3} required /></Field>
      </ActionForm>
    </details>
  );
}

export function ReportDeathForm({ today }: { today: string }) {
  const t = useTranslations('compliance.rekyc');
  return (
    <details><summary className="cursor-pointer text-sm font-medium">{t('reportDeath')}</summary>
      <ActionForm action={reportDeathAction} hidden={{}} submit={t('reportDeath')}>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="CID" htmlFor="rd-c"><Input id="rd-c" name="cid" required /></Field>
          <Field label={t('diedOn')} htmlFor="rd-d"><Input id="rd-d" name="diedOn" type="date" max={today} required /></Field>
        </div>
        <Field label={t('howKnown')} htmlFor="rd-n"><Textarea id="rd-n" name="note" rows={2} minLength={3} required /></Field>
      </ActionForm>
    </details>
  );
}

export function ConfirmDeathForm({ deathId }: { deathId: string }) {
  const t = useTranslations('compliance.rekyc');
  return <ActionForm action={confirmDeathAction} hidden={{ deathId }} submit={t('confirmDeath')} variant="danger" />;
}
