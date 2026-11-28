// Owner: T4 (Customer 360 full page; T2 owns the side panel shell over the list). Placeholder from T0.
import { getTranslations } from 'next-intl/server';
import { ComingThisStage } from '@/components/coming-this-stage';
import { requireUser } from '@/server/session';

export default async function CustomerPage({ params }: { params: Promise<{ cid: string }> }) {
  await requireUser({ permission: 'customers.view' });
  await params;
  const t = await getTranslations('customers');
  return <ComingThisStage title={t('detailTitle')} />;
}
