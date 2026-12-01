// Stage 3b contracts: the placeholder every Stage 3b screen shows until its track replaces the page (keep the h1 and the
// requireUser({ permission }) gate — the a11y spec e2e/stage3b-contracts-a11y.spec.ts checks both).
import { getTranslations } from 'next-intl/server';
import { Card, CardBody, PageHeader } from '@mmgc/ui';

export async function Stage3bPlaceholder({ title, subtitle }: { title: string; subtitle?: string }) {
  const tc = await getTranslations('common');
  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <PageHeader title={title} subtitle={subtitle} />
      <Card>
        <CardBody>
          <p className="text-sm text-muted">{tc('stage3bPlaceholder')}</p>
        </CardBody>
      </Card>
    </div>
  );
}
