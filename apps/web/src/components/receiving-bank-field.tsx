'use client';
// H (3b integration): which MMGC bank account a UPI / bank payment came into — shown only when there is more than one
// (with one, the service uses it). Field name `receivingAccountId`; no account is pre-chosen.
import { useTranslations } from 'next-intl';
import { Field, Select } from '@mmgc/ui';

export interface BankOption { id: string; label: string }

export function ReceivingBankField({ id, banks, error }: { id: string; banks: readonly BankOption[]; error?: string }) {
  const t = useTranslations('payments');
  if (banks.length <= 1) return null;
  return (
    <Field label={t('form.bankAccount')} htmlFor={id} error={error}>
      <Select id={id} name="receivingAccountId" required defaultValue="">
        <option value="" disabled>{t('form.chooseBank')}</option>
        {banks.map((b) => <option key={b.id} value={b.id}>{b.label}</option>)}
      </Select>
    </Field>
  );
}
