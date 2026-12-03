// Stage 7 · A: /funding/institutions — banks, NBFCs and pawn brokers MMGC may pledge with; the Banker proposes one, an MD
// approves it (only for a kind of lender the Pledging setting allows).
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { listInstitutions } from '@mmgc/funding';
import { can, getSetting } from '@mmgc/platform';
import { Alert, Badge, PageHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { ProposeInstitutionForm } from '../forms';

export const dynamic = 'force-dynamic';

export default async function Page() {
  const user = await requireUser({ permission: 'institutions.view' });
  const t = await getTranslations('funding');
  const db = getDb();
  const [rows, pledging] = await Promise.all([listInstitutions(db, user.actor), getSetting(db, 'pledging.enabled').catch(() => null)]);
  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <PageHeader title={t('institutions.title')} subtitle={t('institutions.subtitle')} />
      {!pledging ? <Alert tone="warn">{t('institutions.pledgingNotSet')}</Alert>
        : !pledging.enabled ? <Alert tone="warn">{t('institutions.pledgingOff')}</Alert>
        : <p className="text-sm text-muted">{t('institutions.pledgingOn', { types: pledging.allowedInstitutionTypes.map((k) => t(`institution.types.${k}`)).join(', ') })}</p>}
      {rows.length === 0 ? <p className="text-sm text-muted">{t('institutions.none')}</p> : (
        <div className="overflow-x-auto rounded-xl border border-line bg-surface">
          <table className="w-full text-sm">
            <thead className="text-left text-muted">
              <tr>{(['name', 'type', 'branches', 'flag', 'status'] as const).map((k) => <th key={k} className="px-3 py-2 font-medium">{t(`institutions.cols.${k}`)}</th>)}</tr>
            </thead>
            <tbody className="divide-y divide-line">
              {rows.map((i) => (
                <tr key={i.id}>
                  <td className="px-3 py-2"><Link href={`/funding/institutions/${i.id}`} className="inline-flex min-h-11 items-center font-medium text-accent underline-offset-2 hover:underline">{i.name}</Link></td>
                  <td className="px-3 py-2">{t(`institution.types.${i.type}`)}</td>
                  <td className="px-3 py-2 tabular-nums">{i.branchCount}</td>
                  <td className="px-3 py-2">{i.flag === 'NORMAL' ? '—' : <Badge tone={i.flag === 'PREFERRED' ? 'ok' : 'danger'}>{t(`institution.flags.${i.flag}`)}</Badge>}</td>
                  <td className="px-3 py-2"><Badge tone={i.status === 'ACTIVE' ? 'ok' : i.status === 'STOPPED' ? 'danger' : 'warn'}>{t(`institutionStatus.${i.status}`)}</Badge></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {can(user.actor, 'institutions.manage') && (
        <section className="space-y-3 rounded-xl border border-line bg-surface p-4">
          <h2 className="text-base font-semibold">{t('institutions.add')}</h2>
          <ProposeInstitutionForm />
        </section>
      )}
    </div>
  );
}
