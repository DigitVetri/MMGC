// Stage 7 · B2d: one IPM member statement (DV 7.037 / 7.039) — the pledges in the member's name at the period end,
// printable for the member to sign, and a WhatsApp link with the same list for the Banker to send.
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { formatINR } from '@mmgc/domain';
import { getIpmStatement } from '@mmgc/funding';
import { NotFoundError } from '@mmgc/platform';
import { PageHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';

export const dynamic = 'force-dynamic';
const link = 'text-accent underline-offset-2 hover:underline';

export default async function IpmStatementPage({ params }: { params: Promise<{ id: string; sid: string }> }) {
  const user = await requireUser({ permission: 'ipm.view' });
  const { id, sid } = await params;
  const r = await getIpmStatement(getDb(), user.actor, sid).catch((e: unknown) => { if (e instanceof NotFoundError) return null; throw e; });
  if (!r || r.member.id !== id) notFound();
  const t = await getTranslations('funding.statement');
  const { statement: st, member } = r;
  const open = st.lines.filter((l) => l.status === 'OPEN');
  const text = [
    t('waHello', { name: member.name }),
    t('waIntro', { from: st.periodFrom, to: st.periodTo }),
    ...open.map((l, i) => `${i + 1}. ${l.institution} · ${l.institutionPledgeNo ?? l.ref} · ${formatINR(BigInt(l.principalPaise))}${l.dueDate ? ` · ${t('waDue', { date: l.dueDate })}` : ''}`),
    t('waTotal', { total: formatINR(st.totalPaise) }),
    t('waAsk'),
  ].join('\n');
  const wa = `https://wa.me/91${member.phone}?text=${encodeURIComponent(text)}`;
  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <PageHeader title={t('printTitle', { ref: member.ref })} subtitle={t('period', { from: st.periodFrom, to: st.periodTo })} />
      <p className="flex flex-wrap gap-4 text-sm print:hidden">
        <Link className={link} href={`/funding/ipm-members/${member.id}#statements`}>{t('back')}</Link>
        <a className={link} href={wa} target="_blank" rel="noreferrer">{t('sendWhatsApp')}</a>
      </p>
      <section className="space-y-3 rounded-xl border border-line bg-surface p-4 text-sm">
        <p>{t('printIntro', { name: member.name, ref: member.ref, from: st.periodFrom, to: st.periodTo })}</p>
        <table className="w-full text-left">
          <thead><tr className="border-b border-line text-muted"><th className="py-1 pr-2">{t('colInstitution')}</th><th className="py-1 pr-2">{t('colNo')}</th><th className="py-1 pr-2">{t('colDate')}</th><th className="py-1 pr-2 text-right">{t('colAmount')}</th><th className="py-1 pr-2">{t('colDue')}</th><th className="py-1">{t('colStatus')}</th></tr></thead>
          <tbody>
            {st.lines.map((l) => (
              <tr key={l.pledgeId} className="border-b border-line">
                <td className="py-1 pr-2">{l.institution}</td>
                <td className="py-1 pr-2">{l.institutionPledgeNo ?? '—'} <span className="text-muted">({l.ref})</span></td>
                <td className="py-1 pr-2">{l.receiptDate ?? '—'}</td>
                <td className="py-1 pr-2 text-right tabular-nums">{formatINR(BigInt(l.principalPaise))}</td>
                <td className="py-1 pr-2">{l.dueDate ?? '—'}</td>
                <td className="py-1">{t(`line_${l.status === 'RELEASED' ? 'RELEASED' : 'OPEN'}`)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot><tr><td colSpan={3} className="py-1 font-semibold">{t('total')}</td><td className="py-1 pr-2 text-right font-semibold tabular-nums">{formatINR(st.totalPaise)}</td><td colSpan={2} /></tr></tfoot>
        </table>
        <p>{t('printConfirm')}</p>
        <div className="grid grid-cols-2 gap-8 pt-10">
          <p className="border-t border-ink pt-1">{t('memberSign', { name: member.name })}</p>
          <p className="border-t border-ink pt-1">{t('signDate')}</p>
        </div>
      </section>
    </div>
  );
}
