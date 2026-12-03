'use client';
// Owner: Stage 6 track F. Set a collector's monthly target (MD / OH); the latest entry counts.
import { useTranslations } from 'next-intl';
import { Field, Input, Select } from '@mmgc/ui';
import { ActionForm } from '@/components/takeover-forms';
import { setTargetAction } from './actions';

export function TargetForm({ collectors, month }: { collectors: { id: string; name: string }[]; month: string }) {
  const t = useTranslations('collection.reports.target');
  return (
    <section className="space-y-2 rounded-xl border border-line bg-surface p-4">
      <h2 className="font-serif text-lg">{t('title')}</h2>
      <ActionForm action={setTargetAction} submitLabel={t('save')} className="grid items-end gap-3 sm:grid-cols-4">
        {(fe) => (
          <>
            <Field label={t('collector')} htmlFor="tg-c" error={fe.collectorStaffId}>
              <Select id="tg-c" name="collectorStaffId" required defaultValue=""><option value="" disabled>{t('choose')}</option>{collectors.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select>
            </Field>
            <Field label={t('month')} htmlFor="tg-m" error={fe.month}><Input id="tg-m" name="month" type="month" defaultValue={month} required /></Field>
            <Field label={t('amount')} htmlFor="tg-a" error={fe.amountPaise}><Input id="tg-a" name="amount" inputMode="decimal" required /></Field>
          </>
        )}
      </ActionForm>
    </section>
  );
}
