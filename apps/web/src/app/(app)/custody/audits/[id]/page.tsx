// Owner: Stage 4 track B. One audit: start (Locker), weigh / not found one lot per screen (the auditor's phone),
// countersign and complete (the second person's own phone), cancel (MD), and the report with the revealed seed.
import { isInvalidTextRepresentation } from '@mmgc/db';
import { getTranslations } from 'next-intl/server';
import { auditActions, auditMovedLots, auditPopulation, auditRunSheet, getAudit } from '@mmgc/custody';
import { DomainError, listBranches } from '@mmgc/platform';
import { Alert, Badge, Card, CardBody, CardHeader, PageHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { istDay, istDayTime } from '../_components/dates';
import { STATUS_TONE } from '../audits-table';
import { AuditReport, AuditRunner, CancelAuditForm, CountersignForm, StartAuditForm } from './audit-run';

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser({ permission: 'custody.view' });
  const t = await getTranslations('audits');
  const { id } = await params;
  const db = getDb();
  const audit = await getAudit(db, user.actor, id).catch((e: unknown) => {
    // Not found, not visible yet, another branch or a malformed id: an in-page message (never the 404 page).
    if ((e instanceof DomainError && (e.code === 'NOT_FOUND' || e.code === 'FORBIDDEN')) || isInvalidTextRepresentation(e)) return null;
    throw e;
  });
  if (!audit) {
    return (
      <div className="mx-auto max-w-3xl space-y-4">
        <PageHeader title={t('detailTitle')} />
        <Alert tone="warn">{t('notFound')}</Alert>
      </div>
    );
  }
  const [sheet, can, branches, population, movedLots] = await Promise.all([
    auditRunSheet(db, user.actor, id), auditActions(db, user.actor, id), listBranches(db), auditPopulation(db, user.actor, id),
    auditMovedLots(db, user.actor, id),
  ]);
  const moved = movedLots.map((m) => ({ ...m, lastEventOn: istDay(m.lastEventAt) }));
  const branch = branches.find((b) => b.id === audit.branchId);
  const recorded = audit.items?.filter((i) => i.result !== null).length ?? 0;
  return (
    <div className="mx-auto max-w-3xl space-y-4 pb-24">
      <PageHeader title={t('detailTitle')} subtitle={`${audit.ref} · ${branch ? `${branch.code} · ${branch.name}` : ''} · ${audit.periodKey}`} />
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <Badge tone={STATUS_TONE[audit.status]}>{t(`statuses.${audit.status}`)}</Badge>
        <span className="tabular-nums text-muted">{t('dueByAt', { at: istDayTime(audit.dueAt) })}</span>
        {audit.items && <span className="tabular-nums text-muted">{t('progress', { recorded, total: audit.items.length })}</span>}
      </div>
      {can.deviceMissing && (can.canStart || can.isAuditor || can.canCountersign) && <Alert tone="warn">{t('signInAgain')}</Alert>}

      {audit.status === 'SCHEDULED' && (
        <Card>
          <CardBody className="space-y-3">
            <p className="text-sm">{audit.items === null ? t('hiddenUntilStart') : t('mdSeesSample', { count: audit.items.length })}</p>
            {can.canStart && <StartAuditForm auditId={audit.id} />}
          </CardBody>
        </Card>
      )}

      {audit.status === 'IN_PROGRESS' && can.isAuditor && sheet && (
        can.onAuditDevice
          ? <AuditRunner auditId={audit.id} items={audit.items ?? []} sheet={sheet} />
          : <Alert tone="warn">{t('useAuditPhone')}</Alert>
      )}
      {audit.status === 'IN_PROGRESS' && !can.isAuditor && <Alert tone="info">{t('inProgressBy', { name: audit.startedByName ?? '—' })}</Alert>}

      {audit.status === 'AWAITING_COUNTERSIGN' && (
        can.canCountersign
          ? <CountersignForm auditId={audit.id} />
          : <Alert tone="info">{t('waitingCountersign')}</Alert>
      )}

      {audit.items && audit.status !== 'IN_PROGRESS' && <AuditReport audit={audit} population={population} moved={moved} />}
      {audit.items && audit.status === 'IN_PROGRESS' && !can.isAuditor && <AuditReport audit={audit} population={population} moved={moved} />}

      {can.canCancel && (
        <Card>
          <CardHeader title={t('cancel.title')} />
          <CardBody><CancelAuditForm auditId={audit.id} /></CardBody>
        </Card>
      )}
    </div>
  );
}
