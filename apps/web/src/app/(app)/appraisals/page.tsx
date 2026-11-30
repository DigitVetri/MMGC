// Owner: 3a track B. The appraiser's queue (listAppraisalQueue): customers Operations sent, then the actor's own drafts.
import Link from 'next/link';
import { getFormatter, getTranslations } from 'next-intl/server';
import { listAppraisalQueue, type AppraisalQueueRow } from '@mmgc/lending';
import { Badge, Card, CardBody, CardHeader, EmptyState, PageHeader, buttonClass } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { StartAppraisalForm, TakeButton } from './queue-forms';

export default async function AppraisalQueuePage() {
  const user = await requireUser({ permission: 'appraisal.create' });
  const t = await getTranslations('appraisal');
  const tc = await getTranslations('common');
  const format = await getFormatter();
  const rows = await listAppraisalQueue(getDb(), user.actor);
  const waiting = rows.filter((r) => r.kind === 'WAITING');
  const mine = rows.filter((r) => r.kind === 'MINE');

  const table = (list: AppraisalQueueRow[], kind: 'WAITING' | 'MINE') => (
    <div tabIndex={0} role="region" aria-label={kind === 'WAITING' ? t('queue.waitingTitle') : t('queue.mineTitle')} className="overflow-x-auto focus-visible:outline-2 focus-visible:outline-accent">
      <table className="w-full text-sm" data-cards>
        <thead className="bg-sunken text-left text-xs uppercase text-muted">
          <tr>
            <th className="w-10 px-3 py-2">{tc('number')}</th>
            <th className="px-3 py-2">{t('queue.customer')}</th>
            {kind === 'WAITING' && <th className="px-3 py-2">{t('queue.requestedBy')}</th>}
            <th className="px-3 py-2">{t('queue.since')}</th>
            <th className="px-3 py-2 text-right">{t('queue.action')}</th>
          </tr>
        </thead>
        <tbody>
          {list.map((r, i) => (
            <tr key={r.appraisalId} className="border-t border-line" data-row-id={r.appraisalId}>
              <td data-label={tc('number')} className="px-3 py-2 tabular-nums text-muted">{i + 1}</td>
              <td data-label={t('queue.customer')} className="px-3 py-2">
                <span className="font-medium tabular-nums">{r.customerCid}</span> · {r.customerName}
              </td>
              {kind === 'WAITING' && <td data-label={t('queue.requestedBy')} className="px-3 py-2">{r.requestedByName ?? '—'}</td>}
              <td data-label={t('queue.since')} className="px-3 py-2 tabular-nums">
                <time dateTime={r.since.toISOString()}>{format.relativeTime(r.since)}</time>
              </td>
              <td data-label={t('queue.action')} className="px-3 py-2 text-right">
                {kind === 'WAITING' ? (
                  <TakeButton appraisalId={r.appraisalId} version={r.version} label={t('queue.take')} ariaLabel={t('queue.takeLabel', { cid: r.customerCid })} />
                ) : (
                  <Link href={`/appraisals/${r.appraisalId}`} className={buttonClass('secondary', 'sm')} aria-label={t('queue.openLabel', { cid: r.customerCid })}>
                    {t('queue.open')}
                  </Link>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <PageHeader title={t('queueTitle')} subtitle={t('queueSubtitle')} />
      <Card>
        <CardHeader title={t('queue.waitingTitle')} actions={<Badge tone={waiting.length ? 'warn' : 'neutral'}>{waiting.length}</Badge>} />
        {waiting.length === 0 ? <EmptyState title={t('queue.noWaiting')} /> : table(waiting, 'WAITING')}
      </Card>
      <Card>
        <CardHeader title={t('queue.mineTitle')} />
        {mine.length === 0 ? <EmptyState title={t('queue.noMine')} /> : table(mine, 'MINE')}
      </Card>
      <Card>
        <CardHeader title={t('start.title')} />
        <CardBody><StartAppraisalForm /></CardBody>
      </Card>
    </div>
  );
}
