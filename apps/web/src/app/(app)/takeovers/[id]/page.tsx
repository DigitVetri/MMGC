// Owner: Stage 5 track A (host page; contract-owned slot list). /takeovers/[id] — the case's header, then each track's
// section (plan §3.9): lender loans, receipts, estimate and submit (A); payouts (B); collection and conversion (C);
// funding (D).
import { getTranslations } from 'next-intl/server';
import { NotFoundError } from '@mmgc/platform';
import { getTakeover } from '@mmgc/takeovers';
import Link from 'next/link';
import { Alert, Badge, PageHeader, buttonClass } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { statusTone } from '../_a/status';
import { CollectionConversion } from './collection-conversion';
import { FundingSection } from './funding-section';
import { LenderLines } from './lender-lines';
import { PayoutsSection } from './payouts-section';

export const dynamic = 'force-dynamic';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser({ permission: 'takeover.view' });
  const { id } = await params;
  const t = await getTranslations('takeovers');
  // An id that does not exist (or is not the user's to see) shows an in-page message, not the 404 page.
  const tk = UUID.test(id) ? await getTakeover(getDb(), user.actor, id).catch((e: unknown) => { if (e instanceof NotFoundError) return null; throw e; }) : null;
  if (!tk) {
    return (
      <div className="mx-auto max-w-5xl space-y-4">
        <PageHeader title={t('detailTitle')} />
        <Alert tone="danger">{t('notFound')}</Alert>
        <Link href="/takeovers" className={buttonClass('secondary')}>{t('backToList')}</Link>
      </div>
    );
  }
  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <PageHeader title={`${t('detailTitle')} ${tk.ref}`} subtitle={`${tk.customerName} · ${t(`outcomes.${tk.expectedOutcome}`)}`}
        actions={<Badge tone={statusTone(tk.status)}>{t(`status.${tk.status}`)}</Badge>} />
      <LenderLines actor={user.actor} takeoverId={id} />
      <PayoutsSection actor={user.actor} takeoverId={id} />
      <CollectionConversion actor={user.actor} takeoverId={id} />
      <FundingSection actor={user.actor} takeoverId={id} />
    </div>
  );
}
