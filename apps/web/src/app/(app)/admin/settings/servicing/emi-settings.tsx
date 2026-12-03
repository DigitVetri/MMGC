// Owner: 3b track E. EMI settings: vehicles.insuranceReminderDays — how many days before a vehicle's insurance expires
// its reminder is raised (an operational placeholder, 30 days, until MMGC confirms). Final review P-I9: one MD changes it
// alone (PO 3 Dec), here.
import { getTranslations } from 'next-intl/server';
import { listSettings, type SettingKey } from '@mmgc/platform';
import { Badge } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { NumberSettingForm, type SettingMeta } from './topup-renewal-forms';

const KEY = 'vehicles.insuranceReminderDays' satisfies SettingKey;

export async function EmiSettings({ isSet }: { isSet: (key: SettingKey) => boolean }) {
  const t = await getTranslations('emi.settings');
  const ts = await getTranslations('settings');
  const row = (await listSettings(getDb())).find((r) => r.key === KEY);
  const meta: SettingMeta = { version: row?.version ?? 0, updatedBy: row?.updatedBy ?? null, updatedAt: row?.updatedAt?.toISOString() ?? null };
  return (
    <section aria-label={t('title')} className="space-y-4" data-testid="emi-settings">
      <h3 className="font-semibold">{t('title')}</h3>
      <p className="text-sm text-muted">{t('desc')}</p>
      <div className="space-y-2">
        <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
          {t('reminderDays')}
          {isSet(KEY) ? <Badge tone="ok">{ts('custody.set')}</Badge> : <Badge tone="warn">{ts('custody.notSet')}</Badge>}
        </p>
        <NumberSettingForm settingKey={KEY} label={t('reminderDays')} hint={t('reminderDaysHint')} kind="days" value={String(row?.value ?? 30)} meta={meta} />
      </div>
    </section>
  );
}
