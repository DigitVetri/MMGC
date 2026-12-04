// Stage 7 · D3: /investors/[id]/statement — the investor's statement for a quarter or a financial year (DV 7.232, 7.236):
// payouts paid in the period with interest, principal, TDS and UTR, and what runs now. Sent on WhatsApp only with consent.
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { formatINR } from '@mmgc/domain';
import { investorStatement, statementPeriods } from '@mmgc/funding';
import { NotFoundError } from '@mmgc/platform';
import { PageHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';

export const dynamic = 'force-dynamic';
const link = 'text-accent underline-offset-2 hover:underline';

export default async function InvestorStatementPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ p?: string }> }) {
  const user = await requireUser({ permission: 'investors.view' });
  const t = await getTranslations('investors.statement');
  const tf = await getTranslations('investors');
  const { id } = await params;
  const { p } = await searchParams;
  const periods = statementPeriods();
  const period = periods.find((x) => x.key === p) ?? periods[0]!;
  const s = await investorStatement(getDb(), user.actor, { investorId: id, from: period.from, to: period.to }).catch((e) => { if (e instanceof NotFoundError) notFound(); throw e; });
  const text = t('waText', {
    name: s.investor.fullName, from: s.from, to: s.to, interest: formatINR(s.totals.interestPaise), tds: formatINR(s.totals.tdsPaise),
    principal: formatINR(s.totals.principalPaise), net: formatINR(s.totals.netPaise), count: s.payouts.length, running: s.running.length,
  });
  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <PageHeader title={t('title', { name: s.investor.fullName, ref: s.investor.ref })} subtitle={t('period', { from: s.from, to: s.to })} />
      <nav className="flex flex-wrap gap-4 text-sm print:hidden">
        <Link className={link} href={`/investors/${id}`}>{t('back')}</Link>
        {periods.map((x) => <Link key={x.key} className={`${link} ${x.key === period.key ? 'font-semibold' : ''}`} href={`?p=${x.key}`}>{t(`p_${x.key}`)}</Link>)}
        {s.investor.whatsappConsent
          ? <a className={link} href={`https://wa.me/91${s.investor.phone}?text=${encodeURIComponent(text)}`} target="_blank" rel="noopener noreferrer">{t('send')}</a>
          : <span className="text-muted">{t('noConsent')}</span>}
      </nav>
      <dl className="grid gap-2 rounded-xl border border-line bg-surface p-4 text-sm sm:grid-cols-4">
        <div><dt className="text-muted">{t('interest')}</dt><dd className="tabular-nums">{formatINR(s.totals.interestPaise)}</dd></div>
        <div><dt className="text-muted">{t('tds')}</dt><dd className="tabular-nums">{formatINR(s.totals.tdsPaise)}</dd></div>
        <div><dt className="text-muted">{t('principal')}</dt><dd className="tabular-nums">{formatINR(s.totals.principalPaise)}</dd></div>
        <div><dt className="text-muted">{t('net')}</dt><dd className="tabular-nums font-semibold">{formatINR(s.totals.netPaise)}</dd></div>
      </dl>
      <section className="space-y-2">
        <h2 className="text-base font-semibold">{t('payoutsTitle')}</h2>
        {s.payouts.length === 0 ? <p className="text-sm text-muted">{t('noPayouts')}</p> : (
          <div className="overflow-x-auto rounded-xl border border-line bg-surface">
            <table className="w-full text-sm">
              <thead className="text-left text-muted"><tr>{(['paidOn', 'investment', 'interest', 'tds', 'principal', 'net', 'utr'] as const).map((k) => <th key={k} className="px-3 py-2 font-medium">{t(`cols.${k}`)}</th>)}</tr></thead>
              <tbody className="divide-y divide-line">
                {s.payouts.map((x, n) => (
                  <tr key={n}>
                    <td className="px-3 py-2 tabular-nums">{x.paidOn}</td><td className="px-3 py-2">{x.investmentRef}</td>
                    <td className="px-3 py-2 tabular-nums">{formatINR(x.interestPaise)}</td><td className="px-3 py-2 tabular-nums">{formatINR(x.tdsPaise)}</td>
                    <td className="px-3 py-2 tabular-nums">{formatINR(x.principalPaise)}</td><td className="px-3 py-2 tabular-nums">{formatINR(x.netPaise)}</td>
                    <td className="px-3 py-2">{x.paymentRef}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      <section className="space-y-2">
        <h2 className="text-base font-semibold">{t('runningTitle')}</h2>
        {s.running.length === 0 ? <p className="text-sm text-muted">{t('noRunning')}</p> : (
          <ul className="space-y-1 text-sm">
            {s.running.map((r) => <li key={r.ref}>{t('runningLine', { ref: r.ref, amount: formatINR(r.amountPaise), rate: (r.rateBpsPerYear / 100).toFixed(2), frequency: tf(`frequency_${r.frequency}` as never), maturity: r.maturityDate ?? '—', next: r.nextPayDate ?? '—' })}</li>)}
          </ul>
        )}
      </section>
    </div>
  );
}
