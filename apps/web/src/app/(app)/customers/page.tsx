// Owner: T2 (customers list + side panel shell). The panel body slot is filled by T4 (Customer 360).
import { Suspense } from 'react';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { getCustomer, type CustomerDetail } from '@mmgc/customers';
import { NotFoundError, can } from '@mmgc/platform';
import { Alert, PageHeader, buttonClass } from '@mmgc/ui';
import { parseSort } from '@/lib/sort';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { CustomerPanelSummary } from './customer-panel';
import { CustomersBrowser } from './customers-browser';
import { loadCustomerPage, parseCustomerSort } from './list-rows';

/** Only non-personal state lives in the URL: page, sort and the open CID. Search text goes by POST. */
type SP = Promise<{ page?: string; sort?: string; open?: string }>;

export default async function CustomersPage({ searchParams }: { searchParams: SP }) {
  const user = await requireUser({ permission: 'customers.view' });
  const sp = await searchParams;
  const t = await getTranslations('customers');
  const db = getDb();
  const s = parseSort(sp.sort)[0];
  const page = /^\d{1,6}$/.test(sp.page ?? '') ? Number(sp.page) : 1;
  const initial = await loadCustomerPage(db, user.actor, { page, sort: s ? parseCustomerSort(s.id, s.desc) : undefined });

  let selected: CustomerDetail | null = null;
  let missing = false;
  if (sp.open) {
    try {
      selected = await getCustomer(db, user.actor, sp.open);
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
        actions={can(user.actor, 'customers.create') ? <Link href="/customers/new" className={buttonClass()}>{t('register')}</Link> : undefined}
      />
      <Suspense>
        <CustomersBrowser
          staffId={user.actor.staffId}
          initial={initial}
          panelTitle={selected?.fullName ?? (missing ? t('notFoundTitle') : '')}
          panelSubtitle={selected ? `${selected.cid} · ${selected.branchName}` : undefined}
        >
          {selected ? (
            <CustomerPanelSummary key={selected.id} customer={selected} canReveal={can(user.actor, 'kyc.reveal')} canEdit={can(user.actor, 'customers.edit', { branchId: selected.branchId })} />
          ) : missing ? (
            <Alert tone="danger">{t('notFound')}</Alert>
          ) : null}
        </CustomersBrowser>
      </Suspense>
    </div>
  );
}
