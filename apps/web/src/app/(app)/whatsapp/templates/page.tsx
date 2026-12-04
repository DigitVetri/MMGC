// Stage 11 · C: /whatsapp/templates — for each MD-approved reminder template, the Meta template that carries it (IT names
// it after Meta approves the same text with {{1}}, {{2}}, … in the order of the fields) and Meta's status.
import { getTranslations } from 'next-intl/server';
import { listMetaTemplates } from '@mmgc/collection';
import { can } from '@mmgc/platform';
import { PageHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { MetaTemplateForm } from '../forms';

export const dynamic = 'force-dynamic';

export default async function MetaTemplatesPage() {
  const user = await requireUser({ permission: 'whatsapp.view' });
  const t = await getTranslations('whatsapp');
  const rows = await listMetaTemplates(getDb(), user.actor);
  const canEdit = can(user.actor, 'whatsapp.templates');
  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <PageHeader title={t('templatesTitle')} subtitle={t('templatesSubtitle')} />
      <ul className="space-y-2">
        {rows.map((r) => (
          <li key={`${r.kind}-${r.language}`} className="space-y-1 rounded-xl border border-line bg-surface p-3 text-sm">
            <div className="flex flex-wrap justify-between gap-2">
              <span className="font-semibold">{r.kind} · {r.language}</span>
              <span className="text-xs">{r.meta ? `${r.meta.metaName} · ${r.meta.metaStatus}` : t('noMeta')}</span>
            </div>
            {r.approved ? <p className="whitespace-pre-line text-muted">{r.approved.body}</p> : <p className="text-xs text-muted">{t('noApproved')}</p>}
            {canEdit && r.approved && <MetaTemplateForm kind={r.kind} language={r.language} current={r.meta?.metaName ?? null} />}
          </li>
        ))}
      </ul>
    </div>
  );
}
