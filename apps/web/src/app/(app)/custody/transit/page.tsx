// Owner: Stage 4 track C. The OH / MD board: gold held by runners on the move (runner, since, last checkpoint, value from
// track D's valuation, past the MD's transit limits), and the open offline sync conflicts for the OH to note.
// Gate: goldPosition.view (contract §10.24 — the MDs who get transit alerts open it too).
import { getTranslations } from 'next-intl/server';
import { custodySettings, inTransitBoard, isRunnerOnly, listSyncConflicts, transitOverdueLevel } from '@mmgc/custody';
import { formatGrams, formatINR } from '@mmgc/domain';
import { can } from '@mmgc/platform';
import { Alert, Card, CardBody, CardHeader, PageHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { istTime } from '../../field/_lib/snapshot';
import { SyncConflicts, type ConflictView } from './_components/sync-conflicts';
import { TransitBoard, type TransitRowView } from './_components/transit-board';

export const dynamic = 'force-dynamic';

export default async function Page() {
  const user = await requireUser({ permission: 'goldPosition.view' });
  const t = await getTranslations('transit');
  const db = getDb();
  const now = new Date();
  // One query after another (never Promise.all over one pg client).
  const settings = await custodySettings(db);
  const board = await inTransitBoard(db, user.actor, now);
  const showConflicts = can(user.actor, 'custody.view') && !isRunnerOnly(user.actor);
  const conflicts = showConflicts ? await listSyncConflicts(db, user.actor) : [];
  const rule = settings.transitAlert;

  const age = (since: Date) => {
    const minutes = Math.max(0, Math.floor((now.getTime() - since.getTime()) / 60_000));
    return minutes < 60 ? t('board.minutes', { count: minutes }) : t('board.hoursMinutes', { hours: Math.floor(minutes / 60), minutes: minutes % 60 });
  };
  const rows: TransitRowView[] = board.rows.map((r) => ({
    lotId: r.lotId, lotNo: r.lotNo, runnerName: r.runnerName, since: istTime(r.since), age: age(r.since),
    lastPing: r.lastPing ? t(`board.ping.${r.lastPing.kind}`, { time: istTime(r.lastPing.at) }) : null,
    net: formatGrams(r.referenceNetMg), value: r.valuePaise === null ? null : formatINR(r.valuePaise, { paise: 'auto' }),
    frozen: r.frozen, overdue: transitOverdueLevel(r.since, now, rule),
  }));
  const conflictViews: ConflictView[] = conflicts.map((c) => ({
    id: c.id, kind: c.kind, result: c.result, reason: c.reason, lotNo: c.lotNo, lotFrozen: c.lotFrozen, runnerName: c.runnerName,
    phoneTime: istTime(c.deviceRecordedAt), serverTime: istTime(c.receivedAt), clockAhead: c.deviceAheadOfServer,
  }));

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <PageHeader title={t('title')} subtitle={t('subtitle')} />
      <Card>
        <CardHeader title={t('board.title')} />
        <CardBody className="space-y-3">
          {rule
            ? <p className="text-sm text-muted">{t('board.alertRule', { oh: rule.ohAfterMinutes, md: rule.mdAfterMinutes })}</p>
            : <Alert tone="warn">{t('board.alertNotSet')}</Alert>}
          {board.valuesUnavailable && <Alert tone="warn">{t('board.valuesUnavailable')}</Alert>}
          <TransitBoard rows={rows} />
        </CardBody>
      </Card>
      {showConflicts && (
        <Card id="sync-conflicts">
          <CardHeader title={t('conflicts.title')} />
          <CardBody className="space-y-3">
            <p className="text-sm text-muted">{t('conflicts.help')}</p>
            <SyncConflicts conflicts={conflictViews} canResolve={can(user.actor, 'custody.conflicts.resolve')} />
          </CardBody>
        </Card>
      )}
    </div>
  );
}
