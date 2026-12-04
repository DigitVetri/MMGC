// Stage 7 · D: /investments/[id] — one investment: who recorded and confirmed it (two people), the MD's approval when
// needed, the terms it was taken on (frozen), and its payout schedule with how each line was counted.
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { formatINR } from '@mmgc/domain';
import { getInvestment } from '@mmgc/funding';
import { NotFoundError, can } from '@mmgc/platform';
import { Badge, PageHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { CancelInvestmentForm, ConfirmInvestmentForm, ConfirmOpeningInvestmentForm, MaturityInstructionForm } from '../../investors/forms';

export const dynamic = 'force-dynamic';
const card = 'space-y-3 rounded-xl border border-line bg-surface p-4';
const link = 'text-accent underline-offset-2 hover:underline';

export default async function InvestmentPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser({ permission: 'investors.view' });
  const t = await getTranslations('investors');
  const { id } = await params;
  const d = await getInvestment(getDb(), user.actor, id).catch((e) => { if (e instanceof NotFoundError) notFound(); throw e; });
  const i = d.investment;
  const waiting = i.status === 'RECORDED' || i.status === 'AWAITING_APPROVAL';
  const totalInterest = d.lines.reduce((s, l) => s + l.interestPaise, 0n);
  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <PageHeader title={`${i.ref} · ${formatINR(i.amountPaise)}`} subtitle={`${d.investor.fullName} · ${d.investor.ref}`} />
      <p className="flex flex-wrap items-center gap-2 text-sm"><Badge tone={i.status === 'CONFIRMED' ? 'ok' : i.status === 'CANCELLED' ? 'neutral' : 'warn'}>{t(`invStatus_${i.status}`)}</Badge>
        <Link className={link} href={`/investors/${d.investor.id}`}>{t('openInvestor')}</Link>
        {d.request && <Link className={link} href={`/approvals?open=${d.request.id}`}>{t('mdRequest', { ref: d.request.ref, status: d.request.status })}</Link>}</p>

      <section className={card}>
        <h2 className="text-base font-semibold">{t('termsTitle')}</h2>
        <dl className="grid gap-2 text-sm sm:grid-cols-3">
          <div><dt className="text-muted">{t('rate')}</dt><dd>{(i.rateBpsPerYear / 100).toFixed(2)} %{i.cardRateBps !== null && i.cardRateBps !== i.rateBpsPerYear && <> ({t('cardWas', { rate: (i.cardRateBps / 100).toFixed(2) })})</>}</dd></div>
          <div><dt className="text-muted">{t('tenure')}</dt><dd>{t('months', { n: i.tenureMonths })}</dd></div>
          <div><dt className="text-muted">{t('frequency')}</dt><dd>{t(`frequency_${i.frequency}`)}</dd></div>
          <div><dt className="text-muted">{t('method')}</dt><dd>{t(`method_${d.terms.method}`)}{d.terms.leapYear366 && d.terms.method === 'DAILY_365' ? ` (${t('leap366')})` : ''}</dd></div>
          <div><dt className="text-muted">{t('interestFrom')}</dt><dd>{t(`interestFrom_${d.terms.interestFrom}`)}</dd></div>
          <div><dt className="text-muted">{t('rounding')}</dt><dd>{t(`rounding_${d.terms.rounding}`)}</dd></div>
          <div><dt className="text-muted">{t('intoAccount')}</dt><dd>{d.intoAccountName} · {t(`mode_${i.mode}`)} · {i.paymentRef}</dd></div>
          <div><dt className="text-muted">{t('recordedBy')}</dt><dd>{d.recordedByName}, {i.recordedAt.toISOString().slice(0, 10)}</dd></div>
          <div><dt className="text-muted">{t('confirmedBy')}</dt><dd>{d.confirmedByName ? `${d.confirmedByName} · ${t('moneyOn', { date: i.moneyDate ?? '' })}` : '—'}</dd></div>
        </dl>
        {i.cancelReason && <p className="text-sm text-danger">{t('cancelledBecause', { reason: i.cancelReason })}</p>}
      </section>

      {waiting && (
        <section className={card}>
          <h2 className="text-base font-semibold">{t('confirmTitle')}</h2>
          <p className="text-sm text-muted">{i.status === 'AWAITING_APPROVAL' && d.request?.status !== 'COMPLETED' ? t('waitingMd') : t('confirmHint')}</p>
          {i.opening && <p className="text-sm">{t('opening.figures', {
            oldRef: i.paymentRef, start: i.claimedDate, paid: i.openingPaidUpTo ? t('opening.paidUpToValue', { date: i.openingPaidUpTo }) : t('opening.paidValue', { amount: formatINR(i.openingPaidPaise ?? 0n) }),
            fyInterest: formatINR(i.openingFyInterestPaise ?? 0n), fyTds: formatINR(i.openingFyTdsPaise ?? 0n) })}{' '}
            {i.openingFileKey && <a className={link} href={`/funding/files?investor=${i.investorId}&kind=opening&investment=${i.id}`}>{t('opening.fileLink')}</a>}</p>}
          {can(user.actor, 'investments.confirm') && i.recordedBy !== user.actor.staffId && (i.opening ? <ConfirmOpeningInvestmentForm investmentId={i.id} /> : <ConfirmInvestmentForm investmentId={i.id} />)}
          {(can(user.actor, 'investments.confirm') || i.recordedBy === user.actor.staffId) && <CancelInvestmentForm investmentId={i.id} />}
        </section>
      )}

      {(i.status === 'CONFIRMED' || i.status === 'MATURED') && (
        <section className={card}>
          <h2 className="text-base font-semibold">{t('maturity.title', { date: i.maturityDate ?? '' })}</h2>
          <p className="text-sm">{i.maturityInstruction
            ? t('maturity.current', { instruction: t(`maturity.i_${i.maturityInstruction}`), note: i.maturityInstructionNote ?? '' })
            : t('maturity.none')}</p>
          {can(user.actor, 'investments.record', { branchId: i.branchId }) && <MaturityInstructionForm investmentId={i.id} current={i.maturityInstruction} />}
        </section>
      )}

      {d.lines.length > 0 && (
        <section className={card}>
          <h2 className="text-base font-semibold">{t('scheduleTitle')}</h2>
          <p className="text-sm text-muted">{t('scheduleLine', { start: i.startDate ?? '', maturity: i.maturityDate ?? '', interest: formatINR(totalInterest) })}</p>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-left text-muted"><tr>{(['seq', 'period', 'pay', 'days', 'interest', 'principal', 'basis', 'status'] as const).map((k) => <th key={k} className="px-2 py-1 font-medium">{t(`scols.${k}`)}</th>)}</tr></thead>
              <tbody className="divide-y divide-line">
                {d.lines.map((l) => (
                  <tr key={l.id}>
                    <td className="px-2 py-1 tabular-nums">{l.seq}</td>
                    <td className="px-2 py-1 tabular-nums">{l.periodFrom} → {l.periodTo}</td>
                    <td className="px-2 py-1 tabular-nums">{l.payDate}{l.payDate !== l.dueDate && <span className="text-xs text-muted"> ({t('dueWas', { date: l.dueDate })})</span>}</td>
                    <td className="px-2 py-1 tabular-nums">{l.days}</td>
                    <td className="px-2 py-1 tabular-nums">{formatINR(l.interestPaise)}</td>
                    <td className="px-2 py-1 tabular-nums">{l.principalPaise > 0n ? formatINR(l.principalPaise) : '—'}</td>
                    <td className="px-2 py-1 text-xs text-muted">{l.basis}</td>
                    <td className="px-2 py-1">{t(`lineStatus_${l.status}`)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}
