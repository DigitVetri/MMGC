// Owner: Stage 4 track A. Find a lot (POST search: lot no., loan sub-head, CID, customer name — never in the URL).
import { getTranslations } from 'next-intl/server';
import { Card, CardBody, PageHeader } from '@mmgc/ui';
import { requireUser } from '@/server/session';
import { LotSearch } from '../_components/lot-search';

export default async function Page() {
  await requireUser({ permission: 'custody.view' });
  const t = await getTranslations('custody');
  return (
    <div className="space-y-6">
      <PageHeader title={t('lotsTitle')} subtitle={t('lotsSubtitle')} />
      <Card><CardBody><LotSearch linkTo="lot" /></CardBody></Card>
    </div>
  );
}
