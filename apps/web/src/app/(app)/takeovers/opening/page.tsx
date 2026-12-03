// Owner: Stage 5 track E. /takeovers/opening — takeovers running at go-live (S5-Q4): Accounts record each one; an OH (another
// person) confirms it, which creates the takeover (PAID) and its money at risk from the real payment date.
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { formatINR, todayIST } from '@mmgc/domain';
import { can } from '@mmgc/platform';
import { listOpeningTakeovers } from '@mmgc/takeovers';
import { listLocations } from '@mmgc/custody';
import { Badge, Card, CardBody, CardHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { DecideOpening, RecordOpening } from '../_e/views';

export const dynamic = 'force-dynamic';

export default async function Page() {
  const user = await requireUser({ anyPermission: ['takeover.opening.record', 'takeover.opening.confirm'] });
  const t = await getTranslations('takeoverReports');
  const db = getDb();
  const rows = await listOpeningTakeovers(db, user.actor);
  const places = rows.some((r) => r.goldPlace === 'WITH_MMGC' && r.status === 'PENDING_CONFIRMATION') && can(user.actor, 'custody.view') ? await listLocations(db, user.actor) : [];
  const mayRecord = can(user.actor, 'takeover.opening.record');
  const concerns = mayRecord ? (await db.query.concerns.findMany({ columns: { id: true, code: true, name: true, active: true } })).filter((c) => c.active) : [];
  const lenders = mayRecord ? await db.query.lenders.findMany({ where: (l, { eq }) => eq(l.status, 'ACTIVE'), columns: { id: true, name: true } }) : [];
  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold">{t('openingTitle')}</h1>
      <p className="text-sm text-muted">{t('openingSubtitle')}</p>
      {mayRecord && (
        <Card><CardHeader title={t('form.title')} /><CardBody>
          <RecordOpening concerns={concerns.map((c) => ({ value: c.id, label: `${c.code} · ${c.name}` }))} lenders={lenders.map((l) => ({ value: l.id, label: l.name }))} today={todayIST()} />
        </CardBody></Card>
      )}
      <Card><CardHeader title={t('openingList')} /><CardBody>
        {rows.length === 0 ? <p className="text-sm text-muted">{t('none')}</p> : (
          <ul className="space-y-3 text-sm">
            {rows.map((r) => (
              <li key={r.id} className="space-y-2 border-t border-border pt-3">
                <p className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">{r.customerName}</span>
                  <span>{t('openingLine', { amount: formatINR(r.totalPaidPaise), on: r.paidOn, lines: r.lineCount, by: r.recordedBy })}</span>
                  <Badge tone={r.status === 'CONFIRMED' ? 'ok' : r.status === 'REJECTED' ? 'danger' : 'warn'}>{t(`openingStatus.${r.status}`)}</Badge>
                  {r.goldPlace === 'WITH_MMGC' && <Badge tone="neutral">{t('form.withMmgc')}</Badge>}
                  {r.takeoverId && <Link className="underline" href={`/takeovers/${r.takeoverId}`}>{t('openTakeover')}</Link>}
                </p>
                {r.status === 'PENDING_CONFIRMATION' && can(user.actor, 'takeover.opening.confirm') && r.recordedById !== user.actor.staffId && <DecideOpening openingId={r.id} version={r.version} withMmgc={r.goldPlace === 'WITH_MMGC'} places={places.filter((p) => p.branchId === r.branchId && p.active).map((p) => ({ value: p.id, label: `${p.kind === 'COUNTER' ? t('counter') : t('locker')} ${p.name}` }))} />}
              </li>
            ))}
          </ul>
        )}
      </CardBody></Card>
    </div>
  );
}
