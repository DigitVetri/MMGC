// Owner: 3b track B. Top up this loan: what the gold allows today (the engine's topUpEligibility at the latest approved
// rate, under the loan's pinned scheme), the amount → the figures → send for approval. ?request=<id> resumes a returned one.
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { isUuid, type TopUpRules } from '@mmgc/domain';
import { quoteTopUp, servicingRequestForEdit, type TopUpQuote } from '@mmgc/lending';
import { DomainError } from '@mmgc/platform';
import { Alert, Money, PageHeader, buttonClass } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { dayText } from '../../top-up/format';
import { TopUpForm } from './top-up-form';

type Params = Promise<{ id: string }>;
type SP = Promise<{ request?: string }>;

export default async function Page({ params, searchParams }: { params: Params; searchParams: SP }) {
  const { id } = await params;
  const sp = await searchParams;
  const user = await requireUser({ permission: 'topup.request' });
  const t = await getTranslations('topUp');
  const db = getDb();
  let quote: TopUpQuote | null = null;
  let problem: string | null = null;
  try {
    if (!isUuid(id)) throw new DomainError('NOT_FOUND', t('loanNotFound')); // P-M16: worded by i18n
    quote = await quoteTopUp(db, user.actor, { loanId: id });
  } catch (e) {
    if (!(e instanceof DomainError)) throw e;
    problem = e.message;
  }
  let returned: Awaited<ReturnType<typeof servicingRequestForEdit>> | null = null;
  if (sp.request && isUuid(sp.request)) {
    try { returned = await servicingRequestForEdit(db, user.actor, sp.request, 'LOAN_TOPUP'); } catch (e) { if (!(e instanceof DomainError)) throw e; }
  }
  const resubmit = returned && returned.loanId === id && returned.status === 'RETURNED' && returned.mine ? { requestId: returned.id, version: returned.version } : null;
  const back = <Link href={`/loans/${id}`} className={buttonClass('secondary')}>{t('backToLoan')}</Link>;
  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <PageHeader title={quote ? t('loanTitle', { subHead: quote.subHead }) : t('title')} subtitle={t('subtitle')} actions={back} />
      {returned && returned.loanId === id && (
        <Alert tone="warn">
          {resubmit ? t('form.returned', { ref: returned.ref }) : returned.status !== 'RETURNED' ? t('form.notReturned', { ref: returned.ref }) : t('form.notYours', { ref: returned.ref })}
        </Alert>
      )}
      {problem && <Alert tone="danger"><strong>{t('cannotQuote')}.</strong> {problem}</Alert>}
      {quote && <Figures quote={quote} />}
      {quote && quote.maxTopUpPaise > 0n && quote.rules && (
        <TopUpForm loanId={id} maxPaise={quote.maxTopUpPaise.toString()} resubmit={resubmit}
          initialAmountPaise={resubmit && returned?.amountPaise ? returned.amountPaise.toString() : null} />
      )}
    </div>
  );
}

async function Figures({ quote }: { quote: TopUpQuote }) {
  const t = await getTranslations('topUp.figures');
  const tr = await getTranslations('topUp.reasons');
  const principal = quote.newPrincipalPaise - quote.topUpPaise;
  const rows: [string, React.ReactNode][] = [
    [t('rateDate'), dayText(quote.rateDate)],
    [t('eligible'), <Money key="e" paise={quote.eligibleTotalPaise} display="always" />],
    [t('principal'), <Money key="p" paise={principal} display="always" />],
    [t('max'), <Money key="m" paise={quote.maxTopUpPaise} display="always" />],
    [t('interestDue'), <Money key="i" paise={quote.settleInterestPaise} display="always" />],
    [t('penalDue'), <Money key="n" paise={quote.settlePenalPaise} display="always" />],
  ];
  const rules = quote.rules as TopUpRules | null;
  return (
    <section aria-labelledby="topup-figures" className="space-y-3 rounded-xl border border-line bg-surface p-4" data-testid="topup-figures">
      <h2 id="topup-figures" className="font-semibold">{t('title')}</h2>
      <dl className="grid gap-3 text-sm sm:grid-cols-2">
        {rows.map(([k, v]) => <div key={k}><dt className="text-muted">{k}</dt><dd className="tabular-nums">{v}</dd></div>)}
      </dl>
      {quote.maxTopUpPaise === 0n && quote.reasons.length > 0 && (
        <Alert tone="warn">{quote.reasons.filter((r) => r !== 'DUES_NOT_COVERED').map((r) => tr.has(r) ? tr(r as 'NO_HEADROOM') : r).join(' ')}</Alert>
      )}
      <div className="text-sm">
        <p className="font-medium">{t('rules')}</p>
        {rules ? <p className="text-muted">{t(`tenure.${rules.tenure}`)} {t(`minimumDays.${rules.minimumDaysOnTopUp}`)}</p> : <Alert tone="warn">{t('rulesNotSet')}</Alert>}
      </div>
      <details className="text-sm">
        <summary className="min-h-11 cursor-pointer py-2 font-medium sm:min-h-0">{t('explain')}</summary>
        <ul className="list-disc space-y-1 pl-5 text-muted">{quote.explain.map((l) => <li key={l}>{l}</li>)}</ul>
      </details>
    </section>
  );
}
