// Owner: Stage 5 track A. /takeovers — my cases and the open cases of my branch (all branches for all-branch roles), each
// opening its takeover page; a new takeover; an enquiry that did not go ahead (DV 5.143). Tables become cards on phones.
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { formatINR } from '@mmgc/domain';
import { can, getSetting } from '@mmgc/platform';
import { listLenders, listTakeovers } from '@mmgc/takeovers';
import { Badge, Card, CardBody, CardHeader, PageHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { EnquiryForm } from './_a/views';
import { statusTone } from './_a/status';

export const dynamic = 'force-dynamic';

export default async function Page({ searchParams }: { searchParams: Promise<{ view?: string }> }) {
  const user = await requireUser({ permission: 'takeover.view' });
  const t = await getTranslations('takeovers');
  const db = getDb();
  const mine = (await searchParams).view === 'mine';
  const [{ rows, total }, lists] = await Promise.all([listTakeovers(db, user.actor, { mine, status: 'OPEN' }), getSetting(db, 'takeover.lists')]);
  const mayRaise = can(user.actor, 'takeover.raise');
  const lenders = mayRaise ? await listLenders(db, user.actor, { status: 'ACTIVE' }) : [];
  const tab = (on: boolean) => `inline-flex min-h-11 items-center rounded-lg px-3 text-sm ${on ? 'bg-navy-600 text-white' : 'border border-line'}`;
  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <PageHeader title={t('title')} subtitle={t('subtitle')}
        actions={mayRaise ? <Link href="/takeovers/new" className="inline-flex min-h-11 items-center rounded-lg bg-navy-600 px-4 text-sm font-medium text-white">{t('newTitle')}</Link> : undefined} />
      <nav className="flex gap-2" aria-label={t('list.views')}>
        <Link href="/takeovers" className={tab(!mine)} aria-current={!mine ? 'page' : undefined}>{t('list.open')}</Link>
        <Link href="/takeovers?view=mine" className={tab(mine)} aria-current={mine ? 'page' : undefined}>{t('list.mine')}</Link>
      </nav>
      <Card>
        <CardHeader title={t('list.count', { count: total })} />
        <CardBody>
          {rows.length === 0 ? <p className="text-sm text-muted">{t('list.empty')}</p> : (
            <ul className="divide-y divide-line">
              {rows.map((r) => (
                <li key={r.id}>
                  <Link href={`/takeovers/${r.id}`} className="grid min-h-11 gap-1 py-3 hover:bg-sunken sm:grid-cols-[8rem_1fr_8rem_8rem_7rem] sm:items-center sm:gap-3">
                    <span className="font-mono font-medium">{r.ref}</span>
                    <span>{r.customerName}</span>
                    <span className="text-sm text-muted">{t('list.lenders', { count: r.lenders })}</span>
                    <span className="tabular-nums sm:text-right">{formatINR(r.amountPaise)}</span>
                    <span><Badge tone={statusTone(r.status)}>{t(`status.${r.status}`)}</Badge></span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </CardBody>
      </Card>
      {mayRaise && (
        <Card>
          <CardHeader title={t('enquiry.title')} />
          <CardBody>
            <p className="mb-3 text-sm text-muted">{t('enquiry.hint')}</p>
            <EnquiryForm lenders={lenders.map((l) => ({ value: l.id, label: [l.name, l.branchName, l.town].filter(Boolean).join(', ') }))}
              reasons={lists.dropReasons.map((r) => ({ code: r.code, label: r.label }))} />
          </CardBody>
        </Card>
      )}
    </div>
  );
}
