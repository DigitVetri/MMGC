// Stage 6 · E2: one recovery case — the process (as copied when it opened) with each step done, the valuations and the
// reserve price, and the form for the next step. The sale steps come with E2b.
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getFormatter, getTranslations } from 'next-intl/server';
import { recoveryCaseDetail } from '@mmgc/collection';
import { RECOVERY_NOTICE_KINDS, addDays, formatBps, formatINR, todayIST } from '@mmgc/domain';
import { can } from '@mmgc/platform';
import { Alert, Badge, PageHeader, buttonClass } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { ApproveSaleForm, HandOverToBuyerForm, RecoverySaleForm, RecoveryStepForm, RecoveryValuationForm } from '../forms';

export const dynamic = 'force-dynamic';

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser({ permission: 'recovery.view' });
  const { id } = await params;
  const d = await recoveryCaseDetail(getDb(), user.actor, id);
  if (!d) notFound();
  const t = await getTranslations('recovery');
  const format = await getFormatter();
  const when = (x: Date) => format.dateTime(x, { dateStyle: 'medium', timeStyle: 'short' });
  const manage = d.status === 'OPEN' && can(user.actor, 'recovery.manage', { branchId: d.branchId });
  const stepName = (kind: string, name: string | null) => (kind === 'OTHER' && name ? name : t(`step.${kind}`));
  const today = todayIST();
  const valuationsLeft = d.valuersNeeded.filter((k) => !d.valuations.some((v) => v.valuerKind === k));
  return (
    <div className="mx-auto max-w-4xl space-y-4">
      <PageHeader title={`${d.ref} · ${d.loanNo}`} subtitle={`${d.customerName} · ${t('detail.opened', { when: when(d.openedAt), by: d.openedByName })}`}
        actions={<Link href={`/loans/${d.loanId}`} className={buttonClass('secondary')}>{t('detail.openLoan')}</Link>} />
      <section className="space-y-2 rounded-xl border border-line bg-surface p-4 text-sm">
        <div className="flex flex-wrap gap-2">
          <Badge tone={d.status === 'OPEN' || d.status === 'PAUSED' ? 'warn' : 'ok'}>{t(`status.${d.status}`)}</Badge>
          <Badge tone="neutral">{t(`source.${d.source}`)}</Badge>
          {d.marginCallId && <Link href={`/collection/margin-calls/${d.marginCallId}`} className="text-accent underline underline-offset-2">{t('detail.marginCall')}</Link>}
        </div>
        <p><span className="text-muted">{t('detail.reason')}:</span> {d.reason}</p>
        {d.closedAt && <p className="text-muted">{t('detail.closed', { when: when(d.closedAt) })}{d.closeNote ? ` — ${d.closeNote}` : ''}</p>}
      </section>

      <section className="space-y-2 rounded-xl border border-line bg-surface p-4">
        <h2 className="font-semibold">{t('detail.process')}</h2>
        <ol className="space-y-2 text-sm">
          {d.process.steps.map((s, i) => {
            const done = d.steps[i];
            const isNext = d.next?.index === i;
            return (
              <li key={i} className={`rounded-lg border p-2 ${isNext ? 'border-accent' : 'border-line'}`}>
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <span className="font-medium">{i + 1}. {stepName(s.kind, s.name)}</span>
                  {i > 0 && s.minDaysAfterPrevious > 0 && <span className="text-xs text-muted">{t('detail.after', { days: s.minDaysAfterPrevious })}</span>}
                </div>
                {done && (
                  <p className="text-muted">
                    {t('detail.done', { date: done.doneOn, by: done.byName })}
                    {done.delivery ? ` · ${t(`delivery.${done.delivery}`)}` : ''}
                    {done.reference ? ` · ${t('detail.ref', { ref: done.reference })}` : ''}
                    {done.note ? ` · ${done.note}` : ''}
                  </p>
                )}
              </li>
            );
          })}
        </ol>
      </section>

      {(d.valuations.length > 0 || d.next?.kind === 'VALUATION') && (
        <section className="space-y-2 rounded-xl border border-line bg-surface p-4">
          <h2 className="font-semibold">{t('detail.valuations')}</h2>
          <ul className="list-disc space-y-1 pl-5 text-sm">
            {d.valuations.map((v) => <li key={v.id}>{t('detail.valuationLine', { valuer: t(`valuer.${v.valuerKind}`), name: v.valuerName, value: formatINR(v.valuePaise), date: v.valuedOn })}</li>)}
          </ul>
          {d.reservePaise !== null && <p className="text-sm font-medium">{t('detail.reserve', { pct: formatBps(d.valuationRule.reservePriceBps), amount: formatINR(d.reservePaise) })}</p>}
          {manage && d.next?.kind === 'VALUATION' && valuationsLeft.length > 0 && (
            <RecoveryValuationForm caseId={d.id} kinds={valuationsLeft} appraisers={d.appraisers} max={today} />
          )}
        </section>
      )}

      {d.status === 'OPEN' && d.next?.kind === 'MD_APPROVAL' && (
        <section className="space-y-2 rounded-xl border border-line bg-surface p-4">
          <h2 className="font-semibold">{t('detail.next', { step: t('step.MD_APPROVAL') })}</h2>
          {d.saleApprovalsNeeded === null ? <Alert tone="warn">{t('detail.saleRuleMissing')}</Alert> : (
            <p className="text-sm text-muted">{t('detail.saleApprovals', { done: d.saleApprovals.length, needed: d.saleApprovalsNeeded })}</p>
          )}
          {d.saleApprovals.length > 0 && (
            <ul className="list-disc pl-5 text-sm">{d.saleApprovals.map((a) => <li key={a.mdStaffId}>{t('detail.approvedBy', { name: a.name, when: when(a.approvedAt) })}{a.note ? ` — ${a.note}` : ''}</li>)}</ul>
          )}
          {d.reservePaise !== null && <p className="text-sm font-medium">{t('detail.reserve', { pct: formatBps(d.valuationRule.reservePriceBps), amount: formatINR(d.reservePaise) })}</p>}
          {d.next.earliest && d.next.earliest > today ? <p className="text-sm text-muted">{t('detail.earliest', { date: d.next.earliest })}</p>
            : d.saleApprovalsNeeded !== null && can(user.actor, 'recovery.approveSale', { branchId: d.branchId }) && !d.saleApprovals.some((a) => a.mdStaffId === user.actor.staffId) && <ApproveSaleForm caseId={d.id} />}
        </section>
      )}

      {d.status === 'OPEN' && d.next?.kind === 'SALE' && (
        <section className="space-y-2 rounded-xl border border-line bg-surface p-4">
          <h2 className="font-semibold">{t('sale.title')}</h2>
          {d.reservePaise !== null && <p className="text-sm font-medium">{t('detail.reserve', { pct: formatBps(d.valuationRule.reservePriceBps), amount: formatINR(d.reservePaise) })}</p>}
          {d.next.earliest && d.next.earliest > today ? <p className="text-sm text-muted">{t('detail.earliest', { date: d.next.earliest })}</p>
            : !d.saleRules ? <Alert tone="warn">{t('sale.rulesMissing')}</Alert>
            : can(user.actor, 'recovery.sell', { branchId: d.branchId }) && (
              <RecoverySaleForm caseId={d.id} methods={d.saleRules.methods} minBidders={d.saleRules.minBidders}
                connectedAllowed={d.saleRules.connectedBuyers === 'BOTH_MDS'} accounts={d.proceedsAccounts} />
            )}
        </section>
      )}

      {d.sale && (
        <section className="space-y-2 rounded-xl border border-line bg-surface p-4 text-sm">
          <h2 className="font-semibold">{t('sale.done')}</h2>
          <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1">
            <dt className="text-muted">{t('sale.method')}</dt><dd>{t(`sale.methods.${d.sale.method}`)} · {d.sale.buyerName}{d.sale.connectedBuyer ? ` · ${t('sale.connectedShort')}` : ''}</dd>
            <dt className="text-muted">{t('sale.soldOn')}</dt><dd className="tabular-nums">{d.sale.soldOn}</dd>
            <dt className="text-muted">{t('sale.price')}</dt><dd className="tabular-nums">{formatINR(d.sale.pricePaise)} ({t('sale.reserveWas', { amount: formatINR(d.sale.reservePaise) })})</dd>
            <dt className="text-muted">{t('sale.applied')}</dt><dd className="tabular-nums">{t('sale.split', { principal: formatINR(d.sale.principalPaise), interest: formatINR(d.sale.interestPaise), penal: formatINR(d.sale.penalPaise) })}</dd>
            {d.sale.surplusPaise > 0n && <><dt className="text-muted">{t('sale.surplus')}</dt><dd className="tabular-nums">{formatINR(d.sale.surplusPaise)}{d.afterSale ? ` — ${t('sale.refundBy', { date: addDays(d.sale.soldOn, d.afterSale.surplusRefundDays) })}` : ''}</dd></>}
            {d.sale.shortfallPaise > 0n && <><dt className="text-muted">{t('sale.shortfall')}</dt><dd className="tabular-nums">{formatINR(d.sale.shortfallPaise)}{d.afterSale ? ` — ${t(`sale.next.${d.afterSale.shortfall}`)}` : ''}</dd></>}
            <dt className="text-muted">{t('sale.gold')}</dt><dd>{t(`sale.status.${d.sale.status}`)}</dd>
          </dl>
          {d.buyerHandover?.status === 'PENDING_RECEIPT' && (
            <p className="text-sm">{t('sale.delivery.pending')} <Link className="underline" href={`/custody/handovers/${d.buyerHandover.id}`}>{d.buyerHandover.ref}</Link></p>
          )}
          {d.buyerHandover?.status === 'RECEIVED_FROZEN' && <Alert tone="warn">{t('sale.delivery.frozen', { ref: d.buyerHandover.ref })}</Alert>}
          {d.canHandOver && <HandOverToBuyerForm caseId={d.id} saleId={d.sale.id} receivers={d.deliveryReceivers} />}
        </section>
      )}

      {manage && d.next && d.next.kind !== 'MD_APPROVAL' && d.next.kind !== 'SALE' && (
        <section className="space-y-2 rounded-xl border border-line bg-surface p-4">
          <h2 className="font-semibold">{t('detail.next', { step: stepName(d.next.kind, d.next.name) })}</h2>
          {d.laterStep ? <Alert tone="info">{t('detail.laterStep')}</Alert>
            : d.next.kind === 'VALUATION' && valuationsLeft.length > 0 ? <Alert tone="warn">{t('detail.valuationNeeded', { kinds: valuationsLeft.map((k) => t(`valuer.${k}`)).join(', ') })}</Alert>
            : (
              <>
                {d.next.earliest && <p className="text-sm text-muted">{t('detail.earliest', { date: d.next.earliest })}</p>}
                {d.next.earliest && d.next.earliest > today ? null : (
                  <RecoveryStepForm caseId={d.id} kind={d.next.kind} notice={(RECOVERY_NOTICE_KINDS as readonly string[]).includes(d.next.kind)}
                    deliveries={d.delivery} min={d.next.earliest} max={today} />
                )}
              </>
            )}
        </section>
      )}
    </div>
  );
}
