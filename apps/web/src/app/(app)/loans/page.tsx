// Owner: 3a track F. Loans list (server-paged, search by POST, side panel F2). Only non-personal state is in the URL:
// page, sort, status filter and the open loan's id.
import { Suspense } from 'react';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { getLoanPage, type LoanPageData as LoanView } from '@mmgc/lending';
import { NotFoundError, can } from '@mmgc/platform';
import { Alert, PageHeader, buttonClass } from '@mmgc/ui';
import { loanHref, newLoanHref } from '@/lib/loan-links';
import { parseSort } from '@/lib/sort';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { LoanSummary } from './loan-sections';
import { LoansBrowser } from './loans-browser';
import { isLoanStatusFilter, loadLoanPage, parseLoanSort } from './list-rows';

type SP = Promise<{ page?: string; sort?: string; open?: string; status?: string }>;

export default async function LoansPage({ searchParams }: { searchParams: SP }) {
  const user = await requireUser({ permission: 'loans.view' });
  const sp = await searchParams;
  const t = await getTranslations('goldLoan');
  const db = getDb();
  const s = parseSort(sp.sort)[0];
  const page = /^\d{1,6}$/.test(sp.page ?? '') ? Math.max(1, Number(sp.page)) : 1;
  const status = isLoanStatusFilter(sp.status) ? sp.status : null;
  const initial = await loadLoanPage(db, user.actor, { page, sort: s ? parseLoanSort(s.id, s.desc) : undefined, status: status ?? undefined });

  let selected: LoanView | null = null;
  let missing = false;
  if (sp.open) {
    try {
      selected = await getLoanPage(db, user.actor, sp.open);
    } catch (e) {
      if (!(e instanceof NotFoundError)) throw e;
      missing = true;
    }
  }

  return (
    <div className="space-y-4">
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        actions={can(user.actor, 'requests.raise') ? <Link href={newLoanHref()} className={buttonClass()}>{t('list.newLoan')}</Link> : undefined}
      />
      <Suspense>
        <LoansBrowser
          initial={initial}
          status={status}
          panelTitle={selected?.loan.subHead ?? (missing ? t('loan.notFoundTitle') : '')}
          panelSubtitle={selected ? `${selected.loan.customerName} · ${selected.loan.customerCid}` : undefined}
        >
          {selected ? (
            <div key={selected.loan.id} className="space-y-4">
              <LoanSummary page={selected} />
              <Link href={loanHref(selected.loan.id)} className={buttonClass()}>{t('list.openLoan')}</Link>
            </div>
          ) : missing ? (
            <Alert tone="danger">{t('loan.notFound')}</Alert>
          ) : null}
        </LoansBrowser>
      </Suspense>
    </div>
  );
}
