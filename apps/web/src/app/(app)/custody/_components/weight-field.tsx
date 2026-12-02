'use client';
// Owner: Stage 4 track A. The big scale-weight input (grams, 3 decimals, strict) with a live "difference vs reference"
// readout that says, before confirming, whether this weight will freeze the lot (|difference| > tolerance, both signs).
import { useId, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Field, Input } from '@mmgc/ui';
import { liveDifference, signedGrams } from './format';

export function WeightField({ name, label, hint, referenceGrossMg, toleranceMg, error }: {
  name: string;
  label: string;
  hint?: string;
  referenceGrossMg: number;
  toleranceMg: number;
  error?: string;
}) {
  const t = useTranslations('custody.receive');
  const inputId = useId();
  const [text, setText] = useState('');
  const d = liveDifference(text, referenceGrossMg, toleranceMg);
  return (
    <div className="space-y-2">
      <Field label={label} htmlFor={inputId} hint={hint} error={error}>
        <Input
          id={inputId}
          name={name}
          inputMode="decimal"
          autoComplete="off"
          placeholder="0.000"
          value={text}
          onChange={(e) => setText(e.target.value)}
          className="h-14 text-2xl tabular-nums sm:h-14"
        />
      </Field>
      <p aria-live="polite" className="min-h-6 text-sm tabular-nums">
        {d && (
          <span className={d.freezes ? 'font-medium text-danger' : 'text-ok'}>
            {t('difference', { diff: signedGrams(d.differenceMg) })} · {d.freezes ? t('differenceFreeze') : t('differenceOk')}
          </span>
        )}
      </p>
    </div>
  );
}
