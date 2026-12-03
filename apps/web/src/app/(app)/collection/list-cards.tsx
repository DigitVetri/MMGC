'use client';
// Owner: Stage 6 track B. The collector's list as phone-first cards: one-thumb Call and WhatsApp, the customer's loans,
// amount due, days overdue, LTV and band. The search box filters on this screen only (names and numbers never go in a URL).
import Link from 'next/link';
import { useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Badge, Input, buttonClass } from '@mmgc/ui';
import { BandBadge } from '@/components/risk/band-badge';
import { LogForm, type OutcomeChoice } from './log-form';

export interface CardRow {
  id: string; customerId: string; customerName: string; customerCid: string; mobile: string | null; collectorName: string | null; overflow: boolean;
  loans: { id: string; subHead: string }[]; reason: string; carried: boolean; due: string; daysOverdue: number; ltv: string | null; band: number | null;
  rank: number; done: boolean; visitDue: boolean;
}

export interface LogSetup { outcomes: OutcomeChoice[]; today: string; maxDate: string }

export function ListCards({ rows, bandLabels, showCollector, log }: { rows: CardRow[]; bandLabels: string[] | null; showCollector: boolean; log: LogSetup | null }) {
  const t = useTranslations('collection');
  const [q, setQ] = useState('');
  const shown = useMemo(() => {
    const s = q.trim().toLowerCase();
    if (!s) return rows;
    return rows.filter((r) => [r.customerName, r.customerCid, r.mobile ?? '', ...r.loans.map((l) => l.subHead)].some((x) => x.toLowerCase().includes(s)));
  }, [q, rows]);
  return (
    <div className="space-y-3">
      <label className="block max-w-md">
        <span className="sr-only">{t('list.search')}</span>
        <Input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('list.search')} autoComplete="off" />
      </label>
      {shown.length === 0 && <p className="text-sm text-muted">{rows.length === 0 ? t('list.empty') : t('list.noMatch')}</p>}
      <ul className="grid gap-3 lg:grid-cols-2">
        {shown.map((r) => (
          <li key={r.id} className="space-y-2 rounded-xl border border-line bg-surface p-4">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="text-xs text-muted tabular-nums">#{r.rank}</p>
                <Link href={`/customers/${r.customerId}`} className="font-semibold hover:underline">{r.customerName}</Link>
                <p className="text-sm text-muted">{r.customerCid}{showCollector ? ` · ${r.collectorName ?? t('list.pool')}` : ''}</p>
              </div>
              <div className="flex flex-wrap gap-1">
                {r.carried && <Badge tone="warn">{t('list.carried')}</Badge>}
                {r.overflow && <Badge tone="navy">{t('list.overflow')}</Badge>}
                {r.visitDue && <Badge tone="warn">{t('list.visitDue')}</Badge>}
                {r.done && <Badge tone="ok">{t('list.doneBadge')}</Badge>}
                <Badge tone={r.reason === 'BAND' || r.reason === 'BROKEN' ? 'danger' : 'neutral'}>{t(`reason.${r.reason}`)}</Badge>
                <BandBadge band={r.band} labels={bandLabels} />
              </div>
            </div>
            <dl className="grid grid-cols-3 gap-2 text-sm">
              <div><dt className="text-muted">{t('list.due')}</dt><dd className="tabular-nums">{r.due}</dd></div>
              <div><dt className="text-muted">{t('list.days')}</dt><dd className="tabular-nums">{r.daysOverdue}</dd></div>
              <div><dt className="text-muted">{t('list.ltv')}</dt><dd className="tabular-nums">{r.ltv ?? '—'}</dd></div>
            </dl>
            <p className="flex flex-wrap gap-2 text-sm">
              {r.loans.map((l) => <Link key={l.id} href={`/loans/${l.id}`} className="font-mono underline-offset-2 hover:underline">{l.subHead}</Link>)}
            </p>
            {r.mobile ? (
              <div className="flex gap-2">
                <a href={`tel:+91${r.mobile}`} className={buttonClass('primary')}>{t('list.call')}</a>
                <a href={`https://wa.me/91${r.mobile}`} target="_blank" rel="noreferrer" className={buttonClass('secondary')}>{t('list.whatsapp')}</a>
              </div>
            ) : <p className="text-sm text-warn-ink">{t('list.noPhone')}</p>}
            {log && (
              <details className="group">
                <summary className="inline-flex min-h-11 cursor-pointer items-center text-sm font-medium underline-offset-2 hover:underline">{t('log.open')}</summary>
                <LogForm customerId={r.customerId} loans={r.loans} outcomes={log.outcomes} today={log.today} maxDate={log.maxDate} />
              </details>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
