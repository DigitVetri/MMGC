// Owner: 3b track B. Renew this loan: the schemes the renewal may use (servicing.renewal.scheme) with what each needs paid
// first (provisional rule 1.5) → send for approval; once approved, take the payment and renew at the counter.
// ?request=<id> resumes a returned LOAN_RENEWAL.
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { isUuid } from '@mmgc/domain';
import { quoteRenewal, renewalAtCounter, servicingRequestForEdit, type RenewalAtCounter, type RenewalQuote } from '@mmgc/lending';
import { customers, eq, loans } from '@mmgc/db';
import { DomainError, can } from '@mmgc/platform';
import { Alert, Money, PageHeader, buttonClass } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { receivingBanks } from '@/server/receiving-banks';
import { requireUser } from '@/server/session';
import { dayText } from '../../top-up/format';
import { WithdrawApprovalForm } from '../../../approvals/withdraw-approval-form';
import { RenewalCounterForm, RenewalRequestForm } from './renew-forms';

type Params = Promise<{ id: string }>;
type SP = Promise<{ request?: string }>;

export default async function Page({ params, searchParams }: { params: Params; searchParams: SP }) {
  const { id } = await params;
  const sp = await searchParams;
  const user = await requireUser({ permission: 'renewal.request' });
  const t = await getTranslations('renewal');
  const db = getDb();
  let counter: RenewalAtCounter | null = null;
  let quote: RenewalQuote | null = null;
  let problem: string | null = null;
  try {
    if (!isUuid(id)) throw new DomainError('NOT_FOUND', t('loanNotFound')); // P-M16: worded by i18n
    counter = await renewalAtCounter(db, user.actor, id);
    if (!counter) quote = await quoteRenewal(db, user.actor, { loanId: id });
  } catch (e) {
    if (!(e instanceof DomainError)) throw e;
    problem = e.message;
  }
  let returned: Awaited<ReturnType<typeof servicingRequestForEdit>> | null = null;
  if (sp.request && isUuid(sp.request)) {
    try { returned = await servicingRequestForEdit(db, user.actor, sp.request, 'LOAN_RENEWAL'); } catch (e) { if (!(e instanceof DomainError)) throw e; }
  }
  const resubmit = returned && returned.loanId === id && returned.status === 'RETURNED' && returned.mine ? { requestId: returned.id, version: returned.version } : null;
  // H (3b integration): the counter action refreshes this page; once the old loan is renewed the quote refuses, so the
  // confirmation and the link to the new loan are shown here instead (only for a loan the person may see).
  let renewedTo: { id: string; subHead: string } | null = null;
  if (problem && isUuid(id)) {
    const [n] = await db.select({ id: loans.id, subHead: loans.subHead, branchId: customers.branchId }).from(loans)
      .innerJoin(customers, eq(customers.id, loans.customerId)).where(eq(loans.renewedFromLoanId, id));
    if (n && can(user.actor, 'renewal.request', { branchId: n.branchId })) renewedTo = { id: n.id, subHead: n.subHead };
  }
  const back = <Link href={`/loans/${id}`} className={buttonClass('secondary')}>{t('backToLoan')}</Link>;
  const subHead = counter?.subHead ?? null;
  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <PageHeader title={subHead ? t('loanTitle', { subHead }) : t('title')} subtitle={t('subtitle')} actions={back} />
      {returned && returned.loanId === id && !counter && (
        <Alert tone="warn">
          {resubmit ? t('form.returned', { ref: returned.ref }) : returned.status !== 'RETURNED' ? t('form.notReturned', { ref: returned.ref }) : t('form.notYours', { ref: returned.ref })}
        </Alert>
      )}
      {renewedTo && (
        <div className="space-y-3" role="status">
          <Alert tone="ok">{t('counter.done', { subHead: renewedTo.subHead })}</Alert>
          <Link href={`/loans/${renewedTo.id}`} className={buttonClass()}>{t('counter.openNew')}</Link>
        </div>
      )}
      {problem && !renewedTo && <Alert tone="danger"><strong>{t('cannotQuote')}.</strong> {problem}</Alert>}
      {counter && <Counter counter={counter} banks={await receivingBanks(db, user.actor.branchId ?? '')} />}
      {quote && <Quote quote={quote} loanId={id} resubmit={resubmit} />}
    </div>
  );
}

async function Counter({ counter, banks }: { counter: RenewalAtCounter; banks: Awaited<ReturnType<typeof receivingBanks>> }) {
  const t = await getTranslations('renewal.counter');
  const rows: [string, React.ReactNode][] = [
    [t('scheme'), `${counter.schemeCode} · ${counter.schemeName} (v${counter.schemeVersion})`],
    [t('carried'), <Money key="c" paise={counter.carriedPrincipalPaise} display="always" />],
    [t('interest'), <Money key="i" paise={counter.interestToPayPaise} display="always" />],
    [t('penal'), <Money key="p" paise={counter.penalToPayPaise} display="always" />],
    [t('principal'), <Money key="r" paise={counter.principalReductionPaise} display="always" />],
    [t('payment'), <strong key="t"><Money paise={counter.requiredPaymentPaise} display="always" /></strong>],
  ];
  return (
    <section aria-labelledby="renewal-counter" className="space-y-3 rounded-xl border border-line bg-surface p-4" data-testid="renewal-counter">
      <h2 id="renewal-counter" className="font-semibold">{t('title', { ref: counter.ref })}</h2>
      <p className="text-sm text-muted">{t('text')}</p>
      {counter.problem ? <Alert tone="danger"><strong>{t('cannot')}.</strong> {counter.problem}</Alert> : (
        <>
          <dl className="grid gap-3 text-sm sm:grid-cols-2">
            {rows.map(([k, v]) => <div key={k}><dt className="text-muted">{k}</dt><dd className="tabular-nums">{v}</dd></div>)}
          </dl>
          {counter.requiredPaymentPaise === 0n && <p className="text-sm">{t('nothing')}</p>}
          <RenewalCounterForm requestId={counter.requestId} paymentPaise={counter.requiredPaymentPaise.toString()} banks={banks} />
        </>
      )}
      {/* Final review P-I3: an approval that can no longer be carried out is withdrawn here; the quote then returns. */}
      <WithdrawApprovalForm requestId={counter.requestId} refText={counter.ref} back={`/loans/${counter.loanId}/renew`} />
    </section>
  );
}

async function Quote({ quote, loanId, resubmit }: { quote: RenewalQuote; loanId: string; resubmit: { requestId: string; version: number } | null }) {
  const t = await getTranslations('renewal');
  const notSet = quote.notSet; // P-M17: a flag from the service, never matched on the words
  return (
    <section aria-labelledby="renewal-quote" className="space-y-4 rounded-xl border border-line bg-surface p-4" data-testid="renewal-quote">
      <h2 id="renewal-quote" className="font-semibold">{t('rateDate', { date: dayText(quote.rateDate) })}</h2>
      {notSet.length > 0 && <Alert tone="warn"><strong>{t('notSetTitle')}:</strong> {notSet.join(' ')}</Alert>}
      <details className="text-sm">
        <summary className="min-h-11 cursor-pointer py-2 font-medium sm:min-h-0">{t('explain')}</summary>
        <ul className="list-disc space-y-1 pl-5 text-muted">{quote.explain.filter((l) => !notSet.includes(l)).map((l) => <li key={l}>{l}</li>)}</ul>
      </details>
      <RenewalRequestForm
        loanId={loanId} resubmit={resubmit}
        options={quote.schemes.map((s) => ({
          key: `${s.schemeId}:${s.schemeVersion}`, code: s.code, name: s.name, schemeVersion: s.schemeVersion, ok: s.ok, reasons: s.reasons,
          eligiblePaise: s.eligiblePaise.toString(), interestToPayPaise: s.interestToPayPaise.toString(), penalToPayPaise: s.penalToPayPaise.toString(),
          principalReductionPaise: s.principalReductionPaise.toString(), requiredPaymentPaise: s.requiredPaymentPaise.toString(),
          carriedPrincipalPaise: s.carriedPrincipalPaise.toString(), ltvAfterBps: s.ltvAfterBps,
        }))}
      />
    </section>
  );
}
