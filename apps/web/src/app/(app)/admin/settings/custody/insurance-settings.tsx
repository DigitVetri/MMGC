// Owner: Stage 4 track D. Settings slot (insurance.check): how the daily insurance check values the gold held, when it
// warns of a policy ending, and an optional early warning. Required with no default and no preselection (Q13): until an
// MD chooses, the check records "setting not set" and the MDs get an item.
import { getTranslations } from 'next-intl/server';
import { listSettings, type SettingKey } from '@mmgc/platform';
import { Badge } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { InsuranceCheckSettingForm, type InsuranceCheckValue } from './insurance-settings-form';

export async function InsuranceSettings({ isSet }: { isSet: (key: SettingKey) => boolean }) {
  const t = await getTranslations('insurance.settings');
  const ts = await getTranslations('settings');
  const row = (await listSettings(getDb())).find((r) => r.key === 'insurance.check')!;
  return (
    <section aria-label={t('title')} className="space-y-3">
      <h3 className="flex flex-wrap items-center gap-2 font-semibold">
        {t('title')}
        {isSet('insurance.check') ? <Badge tone="ok">{ts('custody.set')}</Badge> : <Badge tone="warn">{ts('custody.notSet')}</Badge>}
      </h3>
      <p className="text-sm text-muted">{t('desc')}</p>
      <InsuranceCheckSettingForm
        value={row.value as InsuranceCheckValue | null}
        meta={{ version: row.version, updatedBy: row.updatedBy, updatedAt: row.updatedAt?.toISOString() ?? null }}
      />
    </section>
  );
}
