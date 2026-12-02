// Owner: 3b track F. Settings slot (policies.dailyReportTime): the time the daily auto-approval report is sent (IST). An
// operational placeholder (08:00) until MMGC answers F-4 — not a money rule. The policies themselves are on
// /admin/policies (every number there is typed by an MD; MMGC starts with none).
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { listSettings, type SettingKey } from '@mmgc/platform';
import { buttonClass } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { ReportTimeForm } from '../../policies/report-time-form';

export async function PoliciesSettings({ isSet: _isSet }: { isSet: (key: SettingKey) => boolean }) {
  const t = await getTranslations('policies.settings');
  const row = (await listSettings(getDb())).find((r) => r.key === 'policies.dailyReportTime');
  return (
    <section aria-label={t('title')} className="space-y-3">
      <h3 className="font-semibold">{t('title')}</h3>
      <p className="text-sm text-muted">{t('desc')}</p>
      <ReportTimeForm value={String(row?.value ?? '')} version={row?.version ?? 0} isPlaceholder={(row?.version ?? 0) === 0} />
      <Link href="/admin/policies" className={buttonClass('secondary')}>{t('link')}</Link>
    </section>
  );
}
