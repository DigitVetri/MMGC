// Owner: 3b track C. The amount to close today with its explanation (settlementQuote — minimum days, scheme rounding;
// credit shown, never netted); pay exactly that and close (counter action, no chain — open question C-1).
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { formatINR } from '@mmgc/domain';
import { closingView, dayLabel, type ClosingView } from '@mmgc/lending';
import { eq, loans } from '@mmgc/db';
import { ConflictError, DomainError, can } from '@mmgc/platform';
import { Alert, Money, PageHeader, buttonClass } from '@mmgc/ui';
import { toAccrualWire } from '@/lib/accrual-wire';
import { getDb } from '@/server/db';
import { receivingBanks } from '@/server/receiving-banks';
import { requireUser } from '@/server/session';
import { ExplainDrawer } from '../explain-drawer';
import { CloseForm } from './close-form';

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const user = await requireUser({ permission: 'closing.request' });
  const t = await getTranslations('closing');
  let view: ClosingView | null = null;
  let problem: string | null = null;
  let closedSubHead: string | null = null;
  try {
    view = await closingView(getDb(), user.actor, { loanId: id });
  } catch (e) {
    if (!(e instanceof DomainError)) throw e;
    problem = e.message;
    // The closing view refuses a closed loan only after its branch scope passed. H (3b integration): the close action
    // refreshes this page, so a loan just closed here shows the confirmation and the hand-back link, not a refusal.
    if (e instanceof ConflictError) {
      const [l] = await getDb().select({ subHead: loans.subHead, status: loans.status }).from(loans).where(eq(loans.id, id));
      if (l?.status === 'CLOSED') closedSubHead = l.subHead;
    }
  }
  if (!view && closedSubHead) {
    return (
      <div className="mx-auto max-w-3xl space-y-6">
        <PageHeader title={t('title')} />
        <Alert tone="ok">{t('done.closed', { subHead: closedSubHead })}</Alert>
        <div className="flex flex-wrap gap-2">
          {can(user.roles, 'custody.handover.give') && (
            <Link href={`/loans/${id}/hand-back`} className={buttonClass('primary')}>{t('done.handBack')}</Link>
          )}
          <Link href={`/loans/${id}`} className={buttonClass('secondary')}>{t('done.backToLoan')}</Link>
        </div>
      </div>
    );
  }
  if (!view) {
    return (
      <div className="mx-auto max-w-3xl space-y-6">
        <PageHeader title={t('title')} subtitle={t('quote.notAvailable')} />
        <Alert tone="warn">{problem}</Alert>
        <Link href="/loans/close" className="inline-flex min-h-11 items-center text-sm font-medium underline">{t('find.intro')}</Link>
      </div>
    );
  }
  const q = view.quote;
  const row = (label: string, value: React.ReactNode, strong = false) => (
    <div className={`flex items-baseline justify-between gap-3 py-2 ${strong ? 'border-t border-line font-semibold' : ''}`}>
      <dt className={strong ? '' : 'text-muted'}>{label}</dt><dd className="tabular-nums"><Money paise={value as bigint} display="always" /></dd>
    </div>
  );
  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <PageHeader title={t('title')} subtitle={t('quote.loanLine', { subHead: view.loan.subHead, customer: view.loan.customerName, cid: view.loan.customerCid })} />
      <section aria-labelledby="close-quote-h" className="space-y-3 rounded-xl border border-line bg-surface p-4" data-testid="closing-quote">
        <h2 id="close-quote-h" className="font-semibold">{t('quote.heading')}</h2>
        <p className="text-sm text-muted">{t('quote.validToday', { date: dayLabel(q.asOf) })}</p>
        <dl className="text-sm">
          {row(t('quote.principal'), q.principalPaise)}
          {row(t('quote.interest'), q.interestPaise)}
          {q.minimumDaysPaise > 0n && row(t('quote.minimumDays'), q.minimumDaysPaise)}
          {row(t('quote.penal'), q.penalPaise)}
          {row(t('quote.total'), q.totalPaise, true)}
        </dl>
        {q.creditPaise > 0n && (
          <Alert tone="info">
            <span className="font-medium">{t('quote.credit')}: <Money paise={q.creditPaise} display="always" /></span> — {t('quote.creditNote')}
          </Alert>
        )}
        {view.lot?.frozen && <Alert tone="warn">{t('actions.lotFrozen', { lotNo: view.lot.lotNo })}</Alert>}
        {q.lotPledged && <Alert tone="warn">{t('actions.lotPledged')}</Alert>}
        <details className="text-sm">
          <summary className="min-h-11 cursor-pointer py-2 font-medium">{t('quote.explainHeading')}</summary>
          <ul className="list-disc space-y-1 pl-5 text-muted">{q.explain.map((l) => <li key={l}>{l}</li>)}</ul>
        </details>
        <ExplainDrawer accrual={toAccrualWire(view.accrual)} />
      </section>
      <section aria-labelledby="close-form-h" className="space-y-3 rounded-xl border border-line bg-surface p-4">
        <h2 id="close-form-h" className="font-semibold">{t('form.heading')}</h2>
        <CloseForm
          loanId={view.loan.id} subHead={view.loan.subHead} totalPaise={q.totalPaise.toString()} totalText={formatINR(q.totalPaise, { paise: 'always' })}
          canHandBack={can(user.roles, 'custody.handover.give')} banks={await receivingBanks(getDb(), user.actor.branchId ?? '')}
        />
      </section>
    </div>
  );
}
