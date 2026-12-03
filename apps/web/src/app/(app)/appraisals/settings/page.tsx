// Owner: 3a track B. MD settings for the appraisal rules MMGC must choose (no default is preselected).
// T-integration: link here from /admin/settings ("Appraisal settings" → /appraisals/settings).
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { formatBps } from '@mmgc/domain';
import { listSettings, type SettingKey, type SettingValue } from '@mmgc/platform';
import { Card, CardBody, CardHeader, PageHeader, buttonClass } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { BestFitRuleForm, MaxRateAgeForm } from './settings-forms';

export default async function AppraisalSettingsPage() {
  await requireUser({ permission: 'settings.manage' });
  const t = await getTranslations('appraisal.settings');
  const list = await listSettings(getDb());
  const get = <K extends SettingKey>(key: K) => {
    const row = list.find((r) => r.key === key)!;
    return {
      value: row.value as SettingValue<K>,
      meta: { version: row.version, updatedBy: row.updatedBy, updatedAt: row.updatedAt?.toISOString() ?? null },
    };
  };
  // Stage 6: the safe band's upper limit is ltv.bands' first limit (required; unset → said in words).
  const bands = get('ltv.bands').value as { limitsBps: number[] } | null;
  const safe = bands?.limitsBps[0] !== undefined ? formatBps(bands.limitsBps[0]) : t('bandsNotSet');
  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <PageHeader title={t('title')} subtitle={t('subtitle')} actions={<Link href="/admin/settings" className={buttonClass('secondary')}>{t('back')}</Link>} />
      <Card>
        <CardHeader title={t('bestFitTitle')} />
        <CardBody className="space-y-4">
          <p className="text-sm text-muted">{t('bestFitDesc')}</p>
          <BestFitRuleForm {...get('appraisal.bestFitRule')} safe={safe} />
        </CardBody>
      </Card>
      <Card>
        <CardHeader title={t('maxAgeTitle')} />
        <CardBody className="space-y-4">
          <p className="text-sm text-muted">{t('maxAgeDesc')}</p>
          <MaxRateAgeForm {...get('appraisal.maxRateAgeDays')} />
        </CardBody>
      </Card>
    </div>
  );
}
