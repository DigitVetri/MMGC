// Owner: Stage 4 track B. Surprise audits: due / in progress / done (an audit whose window has not opened is shown only
// to MDs). Each opens its own page (the phone-first runner, the countersign step or the report).
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { custodySettings, listAudits } from '@mmgc/custody';
import { can, listBranches } from '@mmgc/platform';
import { Alert, PageHeader, buttonClass } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { AuditsTable, type AuditView } from './audits-table';

export default async function Page() {
  // The Locker person runs audits (custody.audit.run) and reaches them here too (final review minor 6); listAudits scopes.
  const user = await requireUser();
  if (!can(user.roles, 'custody.audit.view') && !can(user.roles, 'custody.audit.run')) notFound();
  const t = await getTranslations('audits');
  const db = getDb();
  const [rows, branches, settings] = await Promise.all([
    listAudits(db, user.actor),
    listBranches(db),
    custodySettings(db),
  ]);
  const branchCode = Object.fromEntries(branches.map((b) => [b.id, b.code]));
  const view: AuditView[] = rows.map((r) => ({ ...r, branchCode: branchCode[r.branchId] ?? '—' }));
  const group = (statuses: string[]) => view.filter((r) => statuses.includes(r.status));
  const isMd = can(user.roles, 'custody.audit.schedule');
  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <PageHeader title={t('title')} subtitle={t('subtitle')} />
      {!settings.audit && (
        <Alert tone="warn">
          <span className="block">{t('settingUnset')}</span>
          {isMd && <Link href="/admin/settings" className={buttonClass('secondary', 'sm', 'mt-2')}>{t('openSettings')}</Link>}
        </Alert>
      )}
      <AuditsTable title={t('groups.due')} rows={group(['SCHEDULED'])} empty={t('groups.dueEmpty')} />
      <AuditsTable title={t('groups.inProgress')} rows={group(['IN_PROGRESS', 'AWAITING_COUNTERSIGN'])} empty={t('groups.inProgressEmpty')} />
      <AuditsTable title={t('groups.done')} rows={group(['COMPLETED', 'CANCELLED'])} empty={t('groups.doneEmpty')} />
    </div>
  );
}
