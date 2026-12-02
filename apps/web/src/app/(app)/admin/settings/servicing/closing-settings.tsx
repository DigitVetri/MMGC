// H (3b integration): closing.roundingTolerancePaise — C decided a ₹1 rounding limit overnight; it is a money rule not in
// the PDF, so it is a required MD setting with no default (the closing is refused with its message until it is saved).
import { getTranslations } from 'next-intl/server';
import { listSettings, type SettingKey } from '@mmgc/platform';
import { Badge } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { NumberSettingForm, type SettingMeta } from './topup-renewal-forms';

export async function ClosingSettings({ isSet }: { isSet: (key: SettingKey) => boolean }) {
  const t = await getTranslations('closing.settings');
  const ts = await getTranslations('settings');
  const row = (await listSettings(getDb())).find((r) => r.key === 'closing.roundingTolerancePaise');
  const meta: SettingMeta = { version: row?.version ?? 0, updatedBy: row?.updatedBy ?? null, updatedAt: row?.updatedAt?.toISOString() ?? null };
  const key = 'closing.roundingTolerancePaise';
  return (
    <section aria-label={t('title')} className="space-y-4" data-testid="closing-settings">
      <h3 className="font-semibold">{t('title')}</h3>
      <p className="text-sm text-muted">{t('desc')}</p>
      <div className="space-y-2">
        <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
          <code className="text-xs">{key}</code>
          {isSet(key) ? <Badge tone="ok">{ts('custody.set')}</Badge> : <Badge tone="warn">{ts('custody.notSet')}</Badge>}
        </p>
        <NumberSettingForm settingKey={key} label={t('rounding')} hint={t('roundingHint')} kind="rupees" value={String(row?.value ?? '')} meta={meta} />
      </div>
    </section>
  );
}
