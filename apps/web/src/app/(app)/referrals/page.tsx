// Owner: T4. Referral partners register (spec §2.5); commissions are paid from Stage 8.
import { Suspense } from 'react';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { listReferralPartners } from '@mmgc/customers';
import { Alert, PageHeader, buttonClass } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { CreatePartnerForm, EditPartnerForm } from './referral-forms';
import { ReferralList } from './referral-list';

type SP = Promise<{ open?: string; inactive?: string; sort?: string }>;

export default async function ReferralsPage({ searchParams }: { searchParams: SP }) {
  const user = await requireUser({ permission: 'referrals.manage' });
  const sp = await searchParams;
  const t = await getTranslations('relationships');
  const all = await listReferralPartners(getDb(), user.actor, { includeInactive: true });
  const rows = sp.inactive === '1' ? all : all.filter((p) => p.active || p.id === sp.open);
  const selected = sp.open && sp.open !== 'new' ? all.find((p) => p.id === sp.open) ?? null : null;
  const missing = !!sp.open && sp.open !== 'new' && !selected;
  const newHref = `/referrals?${new URLSearchParams({ ...(sp.inactive === '1' ? { inactive: '1' } : {}), ...(sp.sort ? { sort: sp.sort } : {}), open: 'new' })}`;

  return (
    <div className="space-y-4">
      <PageHeader
        title={t('referralsTitle')}
        subtitle={t('referrals.count', { count: rows.length })}
        actions={<Link href={newHref} scroll={false} className={buttonClass()}>{t('referrals.add')}</Link>}
      />
      <form className="flex flex-wrap items-center gap-3">
        <label className="flex min-h-11 items-center gap-2 text-sm">
          <input type="checkbox" name="inactive" value="1" defaultChecked={sp.inactive === '1'} className="size-4" />
          {t('referrals.showInactive')}
        </label>
        <button type="submit" className={buttonClass('secondary', 'sm')}>{t('referrals.filter')}</button>
      </form>
      <Suspense>
        <ReferralList
          rows={rows}
          panelTitle={sp.open === 'new' ? t('referrals.add') : selected?.name ?? (missing ? t('referrals.notFoundTitle') : '')}
        >
          {sp.open === 'new' ? <CreatePartnerForm /> : selected ? <EditPartnerForm key={selected.id} partner={selected} /> : missing ? (
            <Alert tone="danger">{t('referrals.notFound')}</Alert>
          ) : null}
        </ReferralList>
      </Suspense>
    </div>
  );
}
