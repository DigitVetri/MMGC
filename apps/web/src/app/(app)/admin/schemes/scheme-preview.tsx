'use client';
// Owner: 3a track A. Live sample accrual for the rules being edited (pure domain code in the browser; nothing is saved).
import { useId, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { accrue, addDays, formatINR, isIsoDate, parseRupees, type Accrual, type SchemeConfigV2 } from '@mmgc/domain';
import { Field, Input } from '@mmgc/ui';
import { AccrualBreakdown } from '@/components/accrual-breakdown';

function sample(config: SchemeConfigV2, amount: string, days: string, date: string, closing: boolean): Accrual | null {
  try {
    const principal = parseRupees(amount);
    const n = Number(days);
    if (principal <= 0n || !/^\d+$/.test(days.trim()) || n > 3660 || !isIsoDate(date)) return null;
    return accrue(
      [{ seq: 1, kind: 'DISBURSAL', eventDate: date, principalPaise: principal, interestPaise: 0n, payload: {} }],
      { config, upgradedFrom: null, assumed: [] }, addDays(date, n), { closing },
    );
  } catch {
    return null;
  }
}

export function SchemePreview({ config, today }: { config: SchemeConfigV2 | null; today: string }) {
  const t = useTranslations('interest');
  const id = useId();
  const [amount, setAmount] = useState('1,00,000');
  const [days, setDays] = useState('45');
  const [date, setDate] = useState(today);
  const [closing, setClosing] = useState(false);
  const accrual = useMemo(() => (config ? sample(config, amount, days, date, closing) : null), [config, amount, days, date, closing]);
  return (
    <section className="space-y-3 rounded-xl border border-line bg-canvas p-4" aria-labelledby={`${id}-title`}>
      <h3 id={`${id}-title`} className="font-serif text-lg">{t('previewTitle')}</h3>
      <p className="text-xs text-muted">{t('previewHint')}</p>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label={t('sampleAmount')} htmlFor={`${id}-amount`}>
          <Input id={`${id}-amount`} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
        </Field>
        <Field label={t('sampleDays')} htmlFor={`${id}-days`}>
          <Input id={`${id}-days`} inputMode="numeric" value={days} onChange={(e) => setDays(e.target.value)} />
        </Field>
        <Field label={t('sampleDate')} htmlFor={`${id}-date`}>
          <Input id={`${id}-date`} type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </Field>
      </div>
      <label className="flex min-h-11 items-center gap-3 text-sm">
        <input type="checkbox" checked={closing} onChange={(e) => setClosing(e.target.checked)} className="h-4 w-4" />
        {t('sampleClosing')}
      </label>
      {/* Only the total is announced as the rules or sample change; the breakdown is read on demand. */}
      <p className="sr-only" aria-live="polite">{accrual ? t('liveTotal', { total: formatINR(accrual.totalPaise, { paise: 'always' }) }) : ''}</p>
      <div>
        {!config ? (
          <p className="text-sm text-muted">{t('previewIncomplete')}</p>
        ) : accrual ? (
          <AccrualBreakdown accrual={accrual} />
        ) : (
          <p className="text-sm text-danger">{t('sampleInvalid')}</p>
        )}
      </div>
    </section>
  );
}
