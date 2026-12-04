// Stage 8 · G: /accounts/export — each account's Tally ledger (Accounts, with the CA) and the Tally Prime XML download.
import { getTranslations } from 'next-intl/server';
import { addDays, todayIST } from '@mmgc/domain';
import { tallyMappingList } from '@mmgc/ledger';
import { can, getSetting } from '@mmgc/platform';
import { Badge, PageHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { MappingForm } from './forms';

export const dynamic = 'force-dynamic';
const card = 'space-y-3 rounded-xl border border-line bg-surface p-4';
const input = 'mt-1 block min-h-11 rounded-md border border-line px-2';

export default async function TallyExportPage() {
  const user = await requireUser({ permission: 'accounts.reports' });
  const t = await getTranslations('expenses.tally');
  const db = getDb();
  const [rows, cfg] = await Promise.all([tallyMappingList(db, user.actor), getSetting(db, 'tally.export')]);
  const today = todayIST();
  const unmapped = rows.filter((r) => !r.tally_ledger && r.used).length;
  const mayMap = can(user.actor, 'accounts.mapping');
  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <PageHeader title={t('title')} subtitle={t('subtitle')} />
      {can(user.actor, 'accounts.export') && (
        <section className={card}>
          <h2 className="text-base font-semibold">{t('download')}</h2>
          <p className="text-xs text-muted">{cfg ? t('company', { name: cfg.companyName }) : t('noCompany')}</p>
          {unmapped > 0 && <p className="text-sm text-danger">{t('unmapped', { n: unmapped })}</p>}
          <form method="get" action="/accounts/export/xml" className="flex flex-wrap items-end gap-3">
            <label className="text-sm">{t('from')}<input className={input} type="date" name="from" defaultValue={addDays(today, -1)} max={today} required /></label>
            <label className="text-sm">{t('to')}<input className={input} type="date" name="to" defaultValue={addDays(today, -1)} max={today} required /></label>
            <button type="submit" className="min-h-11 rounded-md bg-navy px-4 text-sm font-semibold text-white">{t('downloadXml')}</button>
          </form>
        </section>
      )}
      <section className={card}>
        <h2 className="text-base font-semibold">{t('mapping')}</h2>
        <ul className="divide-y divide-line text-sm">
          {rows.map((r) => (
            <li key={r.id} className="space-y-1 py-2">
              <p className="flex flex-wrap items-center justify-between gap-2">
                <span>{r.name} <span className="text-xs text-muted">({r.code} · {r.type})</span></span>
                {r.tally_ledger ? <Badge tone="ok">{r.tally_ledger}{r.tally_group ? ` · ${r.tally_group}` : ''}</Badge> : <Badge tone={r.used ? 'danger' : 'neutral'}>{t('notMapped')}</Badge>}
              </p>
              {mayMap && <MappingForm accountId={r.id} ledger={r.tally_ledger} group={r.tally_group} />}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
