import { getTranslations } from 'next-intl/server';
import { Card, EmptyState, PageHeader } from '@mmgc/ui';

/** Placeholder for a Stage 2 screen a track is building. */
export async function ComingThisStage({ title, subtitle }: { title: string; subtitle?: string }) {
  const t = await getTranslations('common');
  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <PageHeader title={title} subtitle={subtitle} />
      <Card>
        <EmptyState title={t('comingThisStage')} body={t('comingThisStageBody')} />
      </Card>
    </div>
  );
}
