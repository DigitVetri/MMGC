'use client';
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Alert, Badge, Field, Textarea } from '@mmgc/ui';
import type { DuplicateNotice } from '@/app/(app)/customers/new/register-input';

/**
 * The save found customers who may be the same person (T2 DuplicateCustomerError): list them and ask for the
 * "different person" confirmation + reason. The candidate ids go back with the form; the service checks they cover
 * every match it finds at save time.
 */
export function DuplicateConfirm({ idPrefix, duplicates }: { idPrefix: string; duplicates: DuplicateNotice[] }) {
  const t = useTranslations('registration.dup');
  const [confirmed, setConfirmed] = useState(false);
  return (
    <div className="space-y-3 rounded-lg border border-line p-3">
      <Alert tone="warn">{t('found', { count: duplicates.length })}</Alert>
      <ul className="space-y-1 text-sm">
        {duplicates.map((d) => (
          <li key={d.customerId} className="flex flex-wrap items-center gap-2">
            <span className="font-medium tabular-nums">{d.cid}</span>
            <span>{d.initials}</span>
            {d.reasons.map((r) => <Badge key={r} tone="warn">{t(`reasons.${r}`)}</Badge>)}
          </li>
        ))}
      </ul>
      <input type="hidden" name="candidateIds" value={JSON.stringify(duplicates.map((d) => d.customerId))} />
      <label className="flex min-h-11 items-center gap-2 text-sm">
        <input type="checkbox" name="overrideConfirmed" className="size-4" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
        {t('confirm')}
      </label>
      {confirmed && (
        <Field label={t('reason')} htmlFor={`${idPrefix}-overrideReason`} hint={t('reasonHint')}>
          <Textarea id={`${idPrefix}-overrideReason`} name="overrideReason" maxLength={300} required minLength={5} />
        </Field>
      )}
    </div>
  );
}

