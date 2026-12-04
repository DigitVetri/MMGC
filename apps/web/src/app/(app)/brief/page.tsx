// Stage 10 · F: /brief — today's morning brief. Every number in it comes from the data (the verifier drops any other).
import { getTranslations } from 'next-intl/server';
import { latestBrief } from '@mmgc/collection';
import { can } from '@mmgc/platform';
import { Alert, PageHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { BuildBriefForm } from './forms';

export const dynamic = 'force-dynamic';

export default async function BriefPage() {
  const user = await requireUser({ permission: 'brief.view' });
  const t = await getTranslations('ai.brief');
  const { brief, recipientsSet, allowed } = await latestBrief(getDb(), user.actor);
  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <PageHeader title={brief ? t('titleFor', { date: brief.businessDate }) : t('title')} subtitle={t('subtitle')} actions={can(user.actor, 'brief.build') ? <BuildBriefForm /> : undefined} />
      {!recipientsSet && <Alert tone="warn">{t('recipientsUnset')}</Alert>}
      {!allowed ? <p className="text-sm text-muted">{t('notRecipient')}</p> : !brief ? <p className="text-sm text-muted">{t('none')}</p> : (
        <section className="space-y-3 rounded-xl border border-line bg-surface p-4">
          <ul className="list-disc space-y-1 pl-5 text-sm">{brief.lines.map((l, i) => <li key={i}>{l}</li>)}</ul>
          <p className="text-xs text-muted">{t(brief.source === 'AI' ? 'sourceAi' : 'sourcePlain', { dropped: brief.dropped })}</p>
          <details className="text-sm"><summary className="cursor-pointer">{t('figures')}</summary>
            <dl className="mt-2 divide-y divide-line">{brief.figures.map((f) => <div key={f.key} className="flex justify-between gap-3 py-1"><dt className="text-muted">{f.label}</dt><dd className="tabular-nums">{f.value}</dd></div>)}</dl>
          </details>
        </section>
      )}
    </div>
  );
}
