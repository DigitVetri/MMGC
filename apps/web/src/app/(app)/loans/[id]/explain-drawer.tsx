'use client';
// Owner: 3a track F. "Explain this amount": every breakdown line of the accrual with its formula (spec §2.5).
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { formatBps, formatINR } from '@mmgc/domain';
import { Button, SidePanel } from '@mmgc/ui';

export interface ExplainLine {
  kind: 'INTEREST' | 'PENAL' | 'MINIMUM_DAYS' | 'ROUNDING';
  from: string;
  to: string;
  days: number;
  basePaise: string;
  rateBps: number;
  basis: 'MONTHLY_RATE' | 'ANNUAL_RATE';
  months: number;
  amountPaise: string;
  formula: string;
}

export function ExplainDrawer({
  lines, asOf, principalPaise, totalPaise,
}: { lines: ExplainLine[]; asOf: string; principalPaise: string; totalPaise: string }) {
  const t = useTranslations('goldLoan');
  const tc = useTranslations('common');
  const [open, setOpen] = useState(false);
  const money = (p: string) => formatINR(BigInt(p));
  return (
    <>
      <Button variant="secondary" onClick={() => setOpen(true)} aria-haspopup="dialog">{t('loan.explain')}</Button>
      <SidePanel
        open={open}
        title={t('loan.explainTitle')}
        subtitle={t('loan.asOf', { date: asOf })}
        onClose={() => setOpen(false)}
        labels={{ close: tc('close'), prev: tc('panelPrev'), next: tc('panelNext'), expand: tc('panelExpand'), position: (i, n) => tc('panelPosition', { index: i, total: n }) }}
      >
        <div className="space-y-4">
          <p className="text-sm text-muted">{t('loan.explainIntro')}</p>
          {lines.length === 0 ? (
            <p className="text-sm text-ink">{t('loan.explainNone')}</p>
          ) : (
            <ol className="space-y-3">
              {lines.map((l, i) => (
                <li key={i} className="rounded-lg border border-line p-3">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <p className="font-medium text-ink">{t(`loan.lineKinds.${l.kind}`)}</p>
                    <p className="font-semibold tabular-nums text-ink">{money(l.amountPaise)}</p>
                  </div>
                  {l.kind !== 'ROUNDING' && (
                    <p className="text-sm tabular-nums text-muted">
                      {t('loan.linePeriod', { from: l.from, to: l.to, days: l.days })}
                      {' · '}{t('loan.lineBase', { base: money(l.basePaise) })}
                      {' · '}{t(l.basis === 'MONTHLY_RATE' ? 'loan.lineRateMonth' : 'loan.lineRateYear', { rate: formatBps(l.rateBps) })}
                      {l.months > 0 && <> · {t('loan.lineMonths', { count: l.months })}</>}
                    </p>
                  )}
                  <p className="mt-1 text-sm tabular-nums text-ink">{l.formula}</p>
                </li>
              ))}
            </ol>
          )}
          <dl className="grid grid-cols-2 gap-2 border-t border-line pt-3 text-sm tabular-nums">
            <dt className="text-muted">{t('loan.principal')}</dt><dd className="text-right text-ink">{money(principalPaise)}</dd>
            <dt className="font-medium text-ink">{t('loan.totalDue')}</dt><dd className="text-right font-semibold text-ink">{money(totalPaise)}</dd>
          </dl>
        </div>
      </SidePanel>
    </>
  );
}
