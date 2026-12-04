// Stage 10 · B: /signals — risk signals routed to this person's team (MDs see all); each dismissed with a reason.
import { getTranslations } from 'next-intl/server';
import { listRiskSignals } from '@mmgc/collection';
import { getSetting, can } from '@mmgc/platform';
import { PageHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { DismissSignalForm, ScanSignalsForm } from './forms';

export const dynamic = 'force-dynamic';

const show = (d: Record<string, unknown>) => Object.entries(d).filter(([k]) => k !== 'loanId').map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(', ') : String(v)}`).join(' · ');

export default async function SignalsPage({ searchParams }: { searchParams: Promise<{ status?: string }> }) {
  const user = await requireUser({ permission: 'signals.view' });
  const t = await getTranslations('ai.signals');
  const db = getDb();
  const status = (await searchParams).status === 'DISMISSED' ? 'DISMISSED' : 'OPEN';
  const [list, on] = await Promise.all([listRiskSignals(db, user.actor, { status }), getSetting(db, 'ai.riskSignals')]);
  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <PageHeader title={t('title')} subtitle={t('subtitle')} actions={can(user.actor, 'signals.scan') ? <ScanSignalsForm /> : undefined} />
      {!on?.enabled && <p className="rounded-lg border border-warn bg-warn-soft p-3 text-sm">{t('off')}</p>}
      <nav className="flex gap-3 text-sm"><a className={status === 'OPEN' ? 'font-semibold underline' : 'underline'} href="/signals">{t('open')}</a><a className={status === 'DISMISSED' ? 'font-semibold underline' : 'underline'} href="/signals?status=DISMISSED">{t('dismissedTab')}</a></nav>
      {list.length === 0 ? <p className="text-sm text-muted">{t('none')}</p> : (
        <ul className="space-y-3">
          {list.map((s) => (
            <li key={s.id} className="space-y-2 rounded-xl border border-line bg-surface p-4 text-sm">
              <div className="flex flex-wrap justify-between gap-2"><b>{t(`kind_${s.kind}`)}</b><span className="text-xs text-muted">{t(`route_${s.routeRole}`)}</span></div>
              <p className="text-muted">{show(s.details)}</p>
              {s.status === 'OPEN' ? <DismissSignalForm id={s.id} /> : <p className="text-xs">{t('dismissedWhy', { reason: s.dismissReason ?? '' })}</p>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
