// Stage 7 · A: /funding/ipm-members — the people in whose name MMGC pledges gold (PDF §2.1), with their limits and the
// yearly KYC check; the Banker adds one here.
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { listIpmMembers } from '@mmgc/funding';
import { formatINR } from '@mmgc/domain';
import { can, listBranches } from '@mmgc/platform';
import { Badge, PageHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { CreateMemberForm } from '../forms';

export const dynamic = 'force-dynamic';

export default async function Page({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const user = await requireUser({ permission: 'ipm.view' });
  const t = await getTranslations('funding');
  const db = getDb();
  const q = (await searchParams).q?.slice(0, 60);
  const [rows, branches] = await Promise.all([listIpmMembers(db, user.actor, { q }), listBranches(db, { activeOnly: true })]);
  const mayAdd = can(user.actor, 'ipm.manage');
  const myBranches = branches.filter((b) => can(user.actor, 'ipm.manage', { branchId: b.id }));
  const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <PageHeader title={t('members.title')} subtitle={t('members.subtitle')} />
      <form className="flex gap-2" role="search">
        <input name="q" defaultValue={q} aria-label={t('members.search')} placeholder={t('members.search')} className="min-h-11 w-full max-w-sm rounded-lg border border-line bg-surface px-3 text-sm" />
      </form>
      {rows.length === 0 ? <p className="text-sm text-muted">{t('members.none')}</p> : (
        <div className="overflow-x-auto rounded-xl border border-line bg-surface">
          <table className="w-full text-sm">
            <thead className="text-left text-muted">
              <tr>{(['ref', 'name', 'phone', 'total', 'perInstitution', 'kyc', 'status'] as const).map((k) => <th key={k} className="px-3 py-2 font-medium">{t(`members.cols.${k}`)}</th>)}</tr>
            </thead>
            <tbody className="divide-y divide-line">
              {rows.map((m) => (
                <tr key={m.id}>
                  <td className="px-3 py-2"><Link href={`/funding/ipm-members/${m.id}`} className="inline-flex min-h-11 items-center font-medium text-accent underline-offset-2 hover:underline">{m.ref}</Link></td>
                  <td className="px-3 py-2">{m.fullName}</td>
                  <td className="px-3 py-2 tabular-nums">{m.phone}</td>
                  <td className="px-3 py-2 tabular-nums">{m.outstandingCapPaise === null ? '—' : formatINR(m.outstandingCapPaise)}</td>
                  <td className="px-3 py-2 tabular-nums">{m.perInstitutionCapPaise === null ? '—' : formatINR(m.perInstitutionCapPaise)}</td>
                  <td className="px-3 py-2">
                    {!m.kycVerified ? <Badge tone="warn">{t('members.kycPending')}</Badge>
                      : m.reviewDueOn && m.reviewDueOn <= today ? <Badge tone="danger">{t('members.reviewDue', { date: m.reviewDueOn })}</Badge>
                      : <Badge tone="ok">{t('members.kycOk', { date: m.reviewDueOn ?? '' })}</Badge>}
                  </td>
                  <td className="px-3 py-2"><Badge tone={m.status === 'ACTIVE' ? 'ok' : m.status === 'STOPPED' ? 'danger' : 'warn'}>{t(`memberStatus.${m.status}`)}</Badge></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {mayAdd && myBranches.length > 0 && (
        <section className="space-y-3 rounded-xl border border-line bg-surface p-4">
          <h2 className="text-base font-semibold">{t('members.add')}</h2>
          <CreateMemberForm branches={myBranches.map((b) => ({ id: b.id, name: b.name }))} />
        </section>
      )}
    </div>
  );
}
