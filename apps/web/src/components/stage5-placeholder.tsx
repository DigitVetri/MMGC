// Stage 5 contracts: the placeholder every Stage 5 screen shows until its track replaces the page (keep the h1 and the
// requireUser({ permission }) gate — the a11y spec e2e/stage5-contracts-a11y.spec.ts checks both).
import { getTranslations } from 'next-intl/server';
import { Card, CardBody, PageHeader } from '@mmgc/ui';

export async function Stage5Placeholder({ title, subtitle, children }: { title: string; subtitle?: string; children?: React.ReactNode }) {
  const tc = await getTranslations('common');
  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <PageHeader title={title} subtitle={subtitle} />
      <Card>
        <CardBody>
          <p className="text-sm text-muted">{tc('stage5Placeholder')}</p>
        </CardBody>
      </Card>
      {children}
    </div>
  );
}
