// Owner: T3. Settings editor for document checklist templates ('documents.checklists'); MD only (settings.manage).
// Not in the nav yet: T7 links it from /admin/settings.
import { getTranslations } from 'next-intl/server';
import { listSettings } from '@mmgc/platform';
import { PageHeader } from '@mmgc/ui';
import { ChecklistSettingsForm, type ChecklistTemplate } from '@/components/documents/checklist-settings-form';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';

export default async function DocumentChecklistsPage() {
  await requireUser({ permission: 'settings.manage' });
  const t = await getTranslations('documents.checklistSettings');
  const row = (await listSettings(getDb())).find((r) => r.key === 'documents.checklists')!;
  const meta = { version: row.version, updatedBy: row.updatedBy, updatedAt: row.updatedAt?.toISOString() ?? null };
  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <PageHeader title={t('title')} subtitle={t('subtitle')} />
      <ChecklistSettingsForm value={row.value as ChecklistTemplate[]} meta={meta} />
    </div>
  );
}
