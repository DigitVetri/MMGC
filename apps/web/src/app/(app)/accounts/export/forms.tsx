'use client';
import { useTranslations } from 'next-intl';
import { Input } from '@mmgc/ui';
import { ActionForm } from '../../funding/forms';
import { setMappingAction } from './actions';

export function MappingForm({ accountId, ledger, group }: { accountId: string; ledger: string | null; group: string | null }) {
  const t = useTranslations('expenses.tally');
  return (
    <ActionForm action={setMappingAction} hidden={{ accountId }} submit={t('save')} keepOpen>
      <div className="flex flex-wrap gap-2">
        <Input aria-label={t('ledger')} name="tallyLedger" placeholder={t('ledger')} defaultValue={ledger ?? ''} required maxLength={120} />
        <Input aria-label={t('group')} name="tallyGroup" placeholder={t('group')} defaultValue={group ?? ''} maxLength={120} />
      </div>
    </ActionForm>
  );
}
