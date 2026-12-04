// Stage 8 · F: /accounts/audit-pack — choose a period and download every register in one workbook.
import { getTranslations } from 'next-intl/server';
import { addDays, todayIST } from '@mmgc/domain';
import { PageHeader } from '@mmgc/ui';
import { requireUser } from '@/server/session';

export const dynamic = 'force-dynamic';

export default async function AuditPackPage() {
  await requireUser({ permission: 'auditPack.download' });
  const t = await getTranslations('compliance.auditPack');
  const today = todayIST();
  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <PageHeader title={t('title')} subtitle={t('subtitle')} />
      <form method="get" action="/accounts/audit-pack/export" className="flex flex-wrap items-end gap-3 rounded-xl border border-line bg-surface p-4">
        <label className="text-sm">{t('from')}<input className="mt-1 block min-h-11 rounded-md border border-line px-2" type="date" name="from" defaultValue={addDays(today, -30)} max={today} required /></label>
        <label className="text-sm">{t('to')}<input className="mt-1 block min-h-11 rounded-md border border-line px-2" type="date" name="to" defaultValue={today} max={today} required /></label>
        <button type="submit" className="min-h-11 rounded-md bg-navy px-4 text-sm font-semibold text-white">{t('download')}</button>
      </form>
      <p className="text-xs text-muted">{t('contents')}</p>
    </div>
  );
}
