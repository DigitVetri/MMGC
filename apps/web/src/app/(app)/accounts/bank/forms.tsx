'use client';
// Stage 8 · B: bank statement import (column mapping) and the matching workbench's small forms.
import { useTranslations } from 'next-intl';
import { Field, Input, Select, Textarea } from '@mmgc/ui';
import { ActionForm } from '../../funding/forms';
import { confirmMatchAction, importStatementAction, postLineAction, proposeMatchAction, unmatchAction } from './actions';

type Mapping = { date: string; description: string; reference: string | null; amount: string | null; debit: string | null; credit: string | null; balance: string } | null;

export function ImportStatementForm({ accountId, last }: { accountId: string; last: Mapping }) {
  const t = useTranslations('bank');
  const col = (name: string, label: string, value: string | null | undefined, required = false) => (
    <Field label={label} htmlFor={`c-${name}`}><Input id={`c-${name}`} name={name} defaultValue={value ?? ''} required={required} /></Field>
  );
  return (
    <ActionForm action={importStatementAction} hidden={{ accountId }} submit={t('import')} keepOpen>
      <Field label={t('file')} htmlFor="st-f" hint={t('fileHint')}><input id="st-f" name="file" type="file" accept=".xlsx,.csv" required className="min-h-11 text-sm" /></Field>
      <p className="text-xs text-muted">{t('mappingHint')}</p>
      <div className="grid gap-3 sm:grid-cols-4">
        {col('colDate', t('colDate'), last?.date, true)}{col('colDescription', t('colDescription'), last?.description, true)}{col('colReference', t('colReference'), last?.reference)}
        {col('colBalance', t('colBalance'), last?.balance, true)}{col('colAmount', t('colAmount'), last?.amount)}{col('colDebit', t('colDebit'), last?.debit)}{col('colCredit', t('colCredit'), last?.credit)}
      </div>
    </ActionForm>
  );
}

export function ProposeMatchForm({ accountId, lineId, entryId, label }: { accountId: string; lineId: string; entryId: string; label: string }) {
  return <ActionForm action={proposeMatchAction} hidden={{ accountId, lineId, entryId }} submit={label} variant="secondary" />;
}

export function ConfirmMatchForm({ accountId, matchId }: { accountId: string; matchId: string }) {
  const t = useTranslations('bank');
  return (
    <div className="flex flex-wrap gap-2">
      <ActionForm action={confirmMatchAction} hidden={{ accountId, matchId }} submit={t('confirm')} />
      <details><summary className="cursor-pointer text-sm">{t('unmatch')}</summary>
        <ActionForm action={unmatchAction} hidden={{ accountId, matchId }} submit={t('unmatch')} variant="danger">
          <Field label={t('reason')} htmlFor={`um-${matchId}`}><Textarea id={`um-${matchId}`} name="reason" rows={2} minLength={3} required /></Field>
        </ActionForm>
      </details>
    </div>
  );
}

export function PostLineForm({ accountId, lineId, moneyIn, branches }: { accountId: string; lineId: string; moneyIn: boolean; branches: { id: string; name: string }[] }) {
  const t = useTranslations('bank');
  return (
    <details><summary className="cursor-pointer text-sm">{moneyIn ? t('postInterest') : t('postCharge')}</summary>
      <ActionForm action={postLineAction} hidden={{ accountId, lineId, kind: moneyIn ? 'INTEREST' : 'CHARGE' }} submit={moneyIn ? t('postInterest') : t('postCharge')}>
        <Field label={t('branch')} htmlFor={`pb-${lineId}`}><Select id={`pb-${lineId}`} name="branchId" required defaultValue="">
          <option value="" disabled>{t('chooseBranch')}</option>{branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
        </Select></Field>
      </ActionForm>
    </details>
  );
}
