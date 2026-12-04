// Stage 10 · F: /ask/history — my questions (MDs: everyone's).
import { getTranslations } from 'next-intl/server';
import { askHistory } from '@mmgc/collection';
import { PageHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';

export const dynamic = 'force-dynamic';

export default async function AskHistoryPage() {
  const user = await requireUser({ permission: 'ask.use' });
  const t = await getTranslations('ai.ask');
  const list = await askHistory(getDb(), user.actor);
  return (
    <div className="mx-auto max-w-4xl space-y-4">
      <PageHeader title={t('history')} />
      {list.length === 0 ? <p className="text-sm text-muted">{t('noHistory')}</p> : (
        <table className="w-full text-sm">
          <thead><tr className="text-left text-xs text-muted"><th>{t('when')}</th><th>{t('question')}</th><th>{t('answer')}</th></tr></thead>
          <tbody>{list.map((q) => <tr key={q.id} className="border-b border-line"><td className="py-1 tabular-nums">{q.createdAt.toISOString().slice(0, 16).replace('T', ' ')}</td><td>{q.question}</td><td>{q.refused ?? `${q.tool} · ${q.rowCount ?? 0}`}</td></tr>)}</tbody>
        </table>
      )}
    </div>
  );
}
