// Owner: 3a track F. The booked loan's page: summary, amount due with its explanation, an imported loan's sheet values,
// scheme rules, gold lot with jewels and photos, events and documents (PDFs from track E). A missing loan shows an
// in-page message.
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { getLoanPage, type LoanPageData } from '@mmgc/lending';
import { NotFoundError, can } from '@mmgc/platform';
import { Alert, PageHeader, buttonClass } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { CustodySection } from './custody-section';
import { RecoverySection } from './recovery-section';
import { RiskSection } from './risk-section';
import { EmiScheduleSection } from './emi-schedule';
import { PaymentPanel } from './payment-panel';
import { WaiverSection } from './waiver-section';
import { ReleaseCloseActions } from './release-close-actions';
import { TopUpRenewActions } from './topup-renew-actions';
import { VehicleSection } from './vehicle-section';
import { requireUser } from '@/server/session';
import { AmountDue, GoldLot, ImportedSheetSection, LoanDocuments, LoanEvents, LoanSummary, SchemeRules } from '../loan-sections';

export default async function LoanPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser({ permission: 'loans.view' });
  const { id } = await params;
  const t = await getTranslations('goldLoan');
  let page: LoanPageData | null = null;
  try {
    page = await getLoanPage(getDb(), user.actor, id);
  } catch (e) {
    if (!(e instanceof NotFoundError)) throw e;
  }
  if (!page) {
    return (
      <div className="mx-auto max-w-5xl space-y-4">
        <PageHeader title={t('detailTitle')} />
        <Alert tone="danger">{t('loan.notFound')}</Alert>
        <Link href="/loans" className={buttonClass('secondary')}>{t('loan.backToList')}</Link>
      </div>
    );
  }
  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <PageHeader
        title={t('loan.heading', { subHead: page.loan.subHead })}
        subtitle={`${page.loan.customerName} · ${page.loan.customerCid}`}
        actions={<Link href="/loans" className={buttonClass('secondary')}>{t('loan.backToList')}</Link>}
      />
      <div className="grid gap-4 lg:grid-cols-2">
        <section aria-label={t('loan.summaryTitle')} className="rounded-xl border border-line bg-surface p-4">
          <LoanSummary page={page} />
        </section>
        <AmountDue page={page} />
      </div>
      {/* Stage 3b slots: payment panel (A), servicing actions (B + C), EMI schedule + vehicle (E). */}
      <PaymentPanel actor={user.actor} page={page} />
      <WaiverSection actor={user.actor} page={page} />
      <TopUpRenewActions actor={user.actor} page={page} />
      <ReleaseCloseActions actor={user.actor} page={page} />
      <EmiScheduleSection actor={user.actor} page={page} />
      <VehicleSection actor={user.actor} page={page} />
      {/* Stage 6 slot (track A): live gold value. */}
      <RiskSection actor={user.actor} loanId={page.loan.id} />
      <RecoverySection actor={user.actor} page={page} />
      <ImportedSheetSection page={page} />
      <GoldLot page={page} />
      {/* Stage 4 slot (track A). */}
      <CustodySection actor={user.actor} lot={page.loan.goldLot} />
      <div className="grid gap-4 lg:grid-cols-2">
        <SchemeRules page={page} />
        <div className="space-y-4">
          <LoanDocuments page={page} staffId={user.actor.staffId} canGenerate={can(user.actor, 'loans.book', { branchId: page.loan.branchId })} />
          <LoanEvents page={page} />
        </div>
      </div>
    </div>
  );
}
