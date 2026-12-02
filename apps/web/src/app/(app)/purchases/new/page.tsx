// Owner: 3b track D. Buy gold — phone first: the customer (CID by POST) → which gold (a completed appraisal, or the
// gold of an open loan) → today's figures → start. Only opaque ids go in this page's URL.
import Link from 'next/link';
import { getFormatter, getTranslations } from 'next-intl/server';
import { formatGrams, isUuid } from '@mmgc/domain';
import { findPurchaseCustomer, purchaseSources, quotePurchase } from '@mmgc/lending';
import { DomainError, NotFoundError } from '@mmgc/platform';
import { Alert, Card, CardBody, CardHeader, PageHeader, buttonClass } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser, type CurrentUser } from '@/server/session';
import { PurchaseCustomerForm, StartPurchaseForm } from '../forms';
import { QuoteFigures } from '../quote-card';

type SP = Promise<{ customer?: string; appraisal?: string; loan?: string }>;

export default async function Page({ searchParams }: { searchParams: SP }) {
  const user = await requireUser({ permission: 'purchase.request' });
  const t = await getTranslations('purchase');
  const sp = await searchParams;
  const customerId = sp.customer && isUuid(sp.customer) ? sp.customer : null;
  return (
    <div className="mx-auto max-w-3xl space-y-5">
      <PageHeader title={t('newTitle')} subtitle={t('newSubtitle')} />
      {customerId ? <CustomerStep user={user} customerId={customerId} appraisalId={idOf(sp.appraisal)} loanId={idOf(sp.loan)} /> : (
        <Card>
          <CardHeader title={t('new.customerTitle')} />
          <CardBody><PurchaseCustomerForm /></CardBody>
        </Card>
      )}
    </div>
  );
}

const idOf = (v: string | undefined) => (v && isUuid(v) ? v : null);

async function CustomerStep({ user, customerId, appraisalId, loanId }: { user: CurrentUser; customerId: string; appraisalId: string | null; loanId: string | null }) {
  const t = await getTranslations('purchase');
  const format = await getFormatter();
  const db = getDb();
  let customer;
  try {
    customer = await findPurchaseCustomer(db, user.actor, customerId);
  } catch (e) {
    if (e instanceof NotFoundError) return <Alert tone="danger">{e.message}</Alert>;
    throw e;
  }
  const base = `/purchases/new?customer=${encodeURIComponent(customer.id)}`;
  const header = (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-surface px-4 py-3">
      <div>
        <p className="font-medium text-ink">{customer.fullName}</p>
        <p className="text-sm tabular-nums text-muted">{customer.cid} · {customer.branchName}</p>
      </div>
      <Link href="/purchases/new" className={buttonClass('ghost', 'sm')}>{t('new.change')}</Link>
    </div>
  );
  if (appraisalId || loanId) {
    const source = loanId ? 'LOAN_LOT' as const : 'FRESH_APPRAISAL' as const;
    const input = loanId ? { source, customerId: customer.id, loanId } : { source, customerId: customer.id, appraisalId: appraisalId! };
    let body: React.ReactNode;
    try {
      const quote = await quotePurchase(db, user.actor, input);
      body = (
        <>
          <QuoteFigures quote={quote} />
          {quote.netPayablePaise > 0n
            ? <StartPurchaseForm customerId={customer.id} source={source} sourceId={(loanId ?? appraisalId)!} />
            : <Alert tone="warn">{t('new.nothingToPay')}</Alert>}
        </>
      );
    } catch (e) {
      if (!(e instanceof DomainError)) throw e;
      body = <Alert tone="danger">{e.message}</Alert>;
    }
    return (
      <div className="space-y-4">
        {header}
        <Card>
          <CardHeader title={t('new.quoteTitle')} />
          <CardBody className="space-y-4">
            {body}
            <Link href={base} className={buttonClass('ghost', 'sm')}>{t('new.back')}</Link>
          </CardBody>
        </Card>
      </div>
    );
  }
  const src = await purchaseSources(db, user.actor, customer.id);
  return (
    <div className="space-y-4">
      {header}
      <Card>
        <CardHeader title={t('new.sourceTitle')} />
        <CardBody className="space-y-5">
          <section aria-labelledby="purchase-appraisals" className="space-y-2">
            <h2 id="purchase-appraisals" className="font-semibold text-ink">{t('new.appraisals')}</h2>
            {src.appraisals.length === 0 ? (
              <div className="space-y-2">
                <p className="text-sm text-muted">{t('new.noAppraisals')}</p>
                <Link href={`/loans/new?customer=${encodeURIComponent(customer.id)}`} className={buttonClass('secondary')}>{t('new.getAppraised')}</Link>
              </div>
            ) : (
              <ul className="space-y-2">
                {src.appraisals.map((a) => (
                  <li key={a.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line p-3">
                    <span className="text-sm text-ink">
                      {t('new.appraisalLine', {
                        when: a.completedAt ? format.dateTime(a.completedAt, { day: 'numeric', month: 'short', year: 'numeric' }) : '—',
                        count: a.jewels, weight: formatGrams(a.totalNetMg ?? 0),
                      })}
                    </span>
                    <Link href={`${base}&appraisal=${encodeURIComponent(a.id)}`} className={buttonClass()}>{t('new.check')}</Link>
                  </li>
                ))}
              </ul>
            )}
          </section>
          <section aria-labelledby="purchase-loans" className="space-y-2">
            <h2 id="purchase-loans" className="font-semibold text-ink">{t('new.loans')}</h2>
            {src.loans.length === 0 ? <p className="text-sm text-muted">{t('new.noLoans')}</p> : (
              <ul className="space-y-2">
                {src.loans.map((l) => (
                  <li key={l.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line p-3">
                    <span className="text-sm text-ink tabular-nums">{t('new.loanLine', { subHead: l.subHead, lot: l.lotNo ?? '—' })}</span>
                    {l.frozen ? <span className="text-sm text-danger">{t('new.frozen')}</span>
                      : l.lotStatus === 'PLEDGED_OUT' ? <span className="text-sm text-muted">{t('new.pledged')}</span>
                        : <Link href={`${base}&loan=${encodeURIComponent(l.id)}`} className={buttonClass()}>{t('new.check')}</Link>}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </CardBody>
      </Card>
    </div>
  );
}
