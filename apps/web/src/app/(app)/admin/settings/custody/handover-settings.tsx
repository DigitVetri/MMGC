// Owner: Stage 4 track A. Settings slot: custody.weightToleranceMg, custody.handoverAlert, custody.counterToLocker,
// custody.unfreeze — required with no default. While unset: the tolerance counts as 0 mg (decision 28 Nov — any
// difference freezes), hand-overs are not escalated, nobody is told about gold left at the counter, and no lot can be
// unfrozen; each form says so and nothing is preselected.
import { getTranslations } from 'next-intl/server';
import type { CounterToLockerSetting, HandoverAlertSetting, UnfreezeSetting } from '@mmgc/domain';
import { listSettings, type SettingKey } from '@mmgc/platform';
import { Badge } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { CounterToLockerForm, HandoverAlertForm, ToleranceForm, UnfreezeForm, type SlotMeta } from './handover-settings-forms';

export async function CustodyHandoverSettings({ isSet }: { isSet: (key: SettingKey) => boolean }) {
  const t = await getTranslations('custody.settings');
  const ts = await getTranslations('settings');
  const list = await listSettings(getDb());
  const row = (key: SettingKey) => list.find((x) => x.key === key)!;
  const meta = (key: SettingKey): SlotMeta => {
    const r = row(key);
    return { version: r.version, updatedBy: r.updatedBy, updatedAt: r.updatedAt?.toISOString() ?? null };
  };
  const state = (k: SettingKey) => (isSet(k) ? <Badge tone="ok">{ts('custody.set')}</Badge> : <Badge tone="warn">{ts('custody.notSet')}</Badge>);
  const part = (key: SettingKey, name: 'tolerance' | 'alert' | 'counter' | 'unfreeze', form: React.ReactNode) => (
    <section aria-label={t(`${name}.title`)} className="space-y-3">
      <h4 className="flex flex-wrap items-center gap-2 font-medium">{t(`${name}.title`)} {state(key)}</h4>
      <p className="text-sm text-muted">{t(`${name}.desc`)}</p>
      {form}
    </section>
  );
  return (
    <section aria-label={t('title')} className="space-y-6">
      <h3 className="font-semibold">{t('title')}</h3>
      <p className="text-sm text-muted">{t('desc')}</p>
      {part('custody.weightToleranceMg', 'tolerance',
        <ToleranceForm value={(row('custody.weightToleranceMg').value as number | null) ?? null} meta={meta('custody.weightToleranceMg')} />)}
      {part('custody.handoverAlert', 'alert',
        <HandoverAlertForm value={(row('custody.handoverAlert').value as HandoverAlertSetting | null) ?? null} meta={meta('custody.handoverAlert')} />)}
      {part('custody.counterToLocker', 'counter',
        <CounterToLockerForm value={(row('custody.counterToLocker').value as CounterToLockerSetting | null) ?? null} meta={meta('custody.counterToLocker')} />)}
      {part('custody.unfreeze', 'unfreeze',
        <UnfreezeForm value={(row('custody.unfreeze').value as UnfreezeSetting | null) ?? null} meta={meta('custody.unfreeze')} />)}
    </section>
  );
}
