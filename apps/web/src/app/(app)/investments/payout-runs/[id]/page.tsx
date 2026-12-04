// Stage 7 · D2: /investments/payout-runs/[id] — one run: the MD's approval when needed, each payout with its TDS and why,
// held ones with the reason, and the two-person pay → confirm. A paid payout gets a WhatsApp payout advice (with consent).
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { formatINR } from '@mmgc/domain';
import { getPayoutRun, payoutFromAccounts } from '@mmgc/funding';
import { NotFoundError, can } from '@mmgc/platform';
import { Badge, PageHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { CancelInvestorPayoutForm, CancelPayoutRunForm, ConfirmInvestorPaymentForm, RecordInvestorPaymentForm } from '../../../investors/forms';

export const dynamic = 'force-dynamic';
const link = 'text-accent underline-offset-2 hover:underline';
const tone = (s: string) => (s === 'PAID' || s === 'COMPLETED' || s === 'APPROVED' ? 'ok' : s === 'CANCELLED' ? 'neutral' : 'warn') as 'ok' | 'neutral' | 'warn';

export default async function PayoutRunPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser({ permission: 'investors.view' });
  const t = await getTranslations('investors.payoutRuns');
  const { id } = await params;
  const db = getDb();
  const d = await getPayoutRun(db, user.actor, id).catch((e) => { if (e instanceof NotFoundError) notFound(); throw e; });
  const r = d.run;
  const canPay = can(user.actor, 'investments.payout.pay', { branchId: r.branchId });
  const accounts = canPay ? await payoutFromAccounts(db, user.actor) : [];
  const open = d.effectiveStatus === 'AWAITING_APPROVAL' || d.effectiveStatus === 'APPROVED';
  const advice = (p: (typeof d.payouts)[number]) => {
    const text = t('adviceText', {
      name: p.investorName, inv: p.investmentRef, interest: formatINR(p.interestPaise), principal: formatINR(p.principalPaise), tds: formatINR(p.tdsPaise),
      net: formatINR(p.netPaise), date: p.paidOn ?? '', utr: p.paymentRef ?? '',
    });
    return `https://wa.me/91${p.investorPhone}?text=${encodeURIComponent(text)}`;
  };
  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <PageHeader title={`${r.ref} · ${formatINR(r.netPaise)}`} subtitle={t('runSubtitle', { upTo: r.upTo, by: d.preparedByName })} />
      <p className="flex flex-wrap items-center gap-2 text-sm">
        <Badge tone={tone(d.effectiveStatus)}>{t(`status_${d.effectiveStatus}`)}</Badge>
        <Link className={link} href="/investments/payout-runs">{t('allRuns')}</Link>
        {d.request && <Link className={link} href={`/approvals?open=${d.request.id}`}>{t('mdRequest', { ref: d.request.ref, status: d.request.status })}</Link>}
      </p>
      {d.request && (d.request.status === 'REJECTED' || d.request.status === 'CANCELLED') && open && <p className="text-sm text-danger">{t('mdRejected')}</p>}
      <dl className="grid gap-2 rounded-xl border border-line bg-surface p-4 text-sm sm:grid-cols-5">
        <div><dt className="text-muted">{t('interest')}</dt><dd className="tabular-nums">{formatINR(r.interestPaise)}</dd></div>
        <div><dt className="text-muted">{t('principal')}</dt><dd className="tabular-nums">{formatINR(r.principalPaise)}</dd></div>
        <div><dt className="text-muted">{t('tds')}</dt><dd className="tabular-nums">{formatINR(r.tdsPaise)}</dd></div>
        <div><dt className="text-muted">{t('net')}</dt><dd className="tabular-nums font-semibold">{formatINR(r.netPaise)}</dd></div>
        <div><dt className="text-muted">{t('cols.payouts')}</dt><dd>{t('countsShort', { toPay: r.toPay, held: r.held })}</dd></div>
      </dl>
      <div className="overflow-x-auto rounded-xl border border-line bg-surface">
        <table className="w-full text-sm">
          <thead className="text-left text-muted"><tr>{(['investor', 'payDate', 'interest', 'tds', 'net', 'account', 'status', 'action'] as const).map((k) => <th key={k} className="px-3 py-2 font-medium">{t(`lcols.${k}`)}</th>)}</tr></thead>
          <tbody className="divide-y divide-line align-top">
            {d.payouts.map((p) => (
              <tr key={p.id}>
                <td className="px-3 py-2"><Link className={link} href={`/investors/${p.investorId}`}>{p.investorName}</Link> · {p.investorRef}<br />
                  <Link className={link} href={`/investments/${p.investmentId}`}>{p.investmentRef}</Link>{p.principalPaise > 0n && <> · {t('withPrincipal', { amount: formatINR(p.principalPaise) })}</>}</td>
                <td className="px-3 py-2 tabular-nums">{p.payDate}</td>
                <td className="px-3 py-2 tabular-nums">{formatINR(p.interestPaise)}</td>
                <td className="px-3 py-2"><span className="tabular-nums">{formatINR(p.tdsPaise)}</span>{p.tdsSection && <> · {p.tdsSection}</>}<br /><span className="text-xs text-muted">{p.tdsWhy}</span></td>
                <td className="px-3 py-2 tabular-nums font-medium">{formatINR(p.netPaise)}</td>
                <td className="px-3 py-2">{p.accountLast4 ? `${p.accountBank} ····${p.accountLast4}` : '—'}</td>
                <td className="px-3 py-2"><Badge tone={tone(p.status)}>{t(`pstatus_${p.status}`)}</Badge>
                  {p.holdCode && <p className="mt-1 text-xs text-muted">{t(`hold_${p.holdCode}`)}: {p.holdNote}</p>}
                  {p.paidOn && <p className="mt-1 text-xs text-muted">{t('paidLine', { date: p.paidOn, utr: p.paymentRef ?? '', by: p.paidByName ?? '', from: p.fromAccountName ?? '' })}
                    {' '}<a className={link} href={`/funding/files?investor=${p.investorId}&kind=payout&payout=${p.id}`}>{t('slip')}</a></p>}
                  {p.checkedByName && <p className="text-xs text-muted">{t('checkedBy', { by: p.checkedByName })}</p>}</td>
                <td className="px-3 py-2">
                  {canPay && p.status === 'TO_PAY' && d.effectiveStatus === 'APPROVED' && <RecordInvestorPaymentForm runId={r.id} payoutId={p.id} investorId={p.investorId} accounts={accounts} />}
                  {canPay && p.status === 'TO_PAY' && open && <CancelInvestorPayoutForm runId={r.id} payoutId={p.id} />}
                  {canPay && p.status === 'PAYMENT_RECORDED' && (p.paidBy === user.actor.staffId ? <span className="text-xs text-muted">{t('otherConfirms')}</span> : <ConfirmInvestorPaymentForm runId={r.id} payoutId={p.id} />)}
                  {p.status === 'PAID' && (p.whatsappConsent ? <a className={link} href={advice(p)} target="_blank" rel="noopener noreferrer">{t('sendAdvice')}</a> : <span className="text-xs text-muted">{t('noConsent')}</span>)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {open && can(user.actor, 'investments.payout.prepare', { branchId: r.branchId }) && <CancelPayoutRunForm runId={r.id} />}
    </div>
  );
}
