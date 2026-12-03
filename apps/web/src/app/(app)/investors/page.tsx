// Stage 7 · D: /investors — people who lend money to MMGC (PDF §2.1, §7.7): KYC, holds, what they have invested now.
// Investment enters an investor here, of a relation and form the eligibility setting allows.
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { formatINR } from '@mmgc/domain';
import { listInvestors } from '@mmgc/funding';
import { can, getSetting, listBranches } from '@mmgc/platform';
import { Alert, Badge, PageHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { CreateInvestorForm } from './forms';

export const dynamic = 'force-dynamic';

export default async function InvestorsPage({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const user = await requireUser({ permission: 'investors.view' });
  const t = await getTranslations('investors');
  const db = getDb();
  const q = (await searchParams).q?.slice(0, 60);
  const [rows, branches, eligible] = await Promise.all([listInvestors(db, user.actor, { q }), listBranches(db, { activeOnly: true }), getSetting(db, 'investors.eligibility')]);
  const myBranches = branches.filter((b) => can(user.actor, 'investors.manage', { branchId: b.id }));
  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <PageHeader title={t('title')} subtitle={t('subtitle')} />
      <div className="flex flex-wrap gap-3 text-sm"><Link className="text-accent underline-offset-2 hover:underline" href="/investments">{t('allInvestments')}</Link></div>
      <form className="flex gap-2" role="search">
        <input name="q" defaultValue={q} aria-label={t('search')} placeholder={t('search')} className="min-h-11 w-full max-w-sm rounded-lg border border-line bg-surface px-3 text-sm" />
      </form>
      {rows.length === 0 ? <p className="text-sm text-muted">{t('none')}</p> : (
        <div className="overflow-x-auto rounded-xl border border-line bg-surface">
          <table className="w-full text-sm">
            <thead className="text-left text-muted"><tr>{(['ref', 'name', 'relation', 'invested', 'kyc', 'status'] as const).map((k) => <th key={k} className="px-3 py-2 font-medium">{t(`cols.${k}`)}</th>)}</tr></thead>
            <tbody className="divide-y divide-line">
              {rows.map((v) => (
                <tr key={v.id}>
                  <td className="px-3 py-2"><Link href={`/investors/${v.id}`} className="inline-flex min-h-11 items-center font-medium text-accent underline-offset-2 hover:underline">{v.ref}</Link></td>
                  <td className="px-3 py-2">{v.fullName}</td>
                  <td className="px-3 py-2">{t(`relation_${v.relation}`)} · {t(`form_${v.form}`)}</td>
                  <td className="px-3 py-2 tabular-nums">{formatINR(v.livePaise)} ({v.liveInvestments})</td>
                  <td className="px-3 py-2">{v.kycVerified ? <Badge tone="ok">{t('kycOk')}</Badge> : <Badge tone="warn">{t('kycPending')}</Badge>}</td>
                  <td className="px-3 py-2"><Badge tone={v.status === 'ACTIVE' ? (v.openHolds > 0 ? 'warn' : 'ok') : 'danger'}>{v.openHolds > 0 ? t('onHold', { n: v.openHolds }) : t(`status_${v.status}`)}</Badge></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {can(user.actor, 'investors.manage') && myBranches.length > 0 && (
        <section className="space-y-3 rounded-xl border border-line bg-surface p-4">
          <h2 className="text-base font-semibold">{t('add')}</h2>
          {eligible === null ? <Alert tone="warn">{t('eligibilityNotSet')}</Alert>
            : <CreateInvestorForm branches={myBranches.map((b) => ({ id: b.id, name: b.name }))} relations={eligible.relations} forms={eligible.forms} />}
        </section>
      )}
    </div>
  );
}
