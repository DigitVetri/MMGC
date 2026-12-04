// Stage 10 · F: /ask — Ask MMGC-360.
import { getTranslations } from 'next-intl/server';
import { PageHeader } from '@mmgc/ui';
import { requireUser } from '@/server/session';
import { AskBox } from './ask-box';

export const dynamic = 'force-dynamic';

export default async function AskPage() {
  await requireUser({ permission: 'ask.use' });
  const t = await getTranslations('ai.ask');
  return (
    <div className="mx-auto max-w-4xl space-y-4">
      <PageHeader title={t('title')} subtitle={t('subtitle')} actions={<a className="text-sm underline" href="/ask/history">{t('history')}</a>} />
      <AskBox />
    </div>
  );
}
