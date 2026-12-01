// Owner: Stage 4 track B. Settings slot: custody.audit (surprise audits) and custody.openingLots (imported gold) —
// both required with no default: until an MD saves them nothing is preselected, no audit is created and opening
// registration is refused (the forms say so).
import { getTranslations } from 'next-intl/server';
import { listSettings, type SettingKey } from '@mmgc/platform';
import { Badge } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { AuditSettingForm, OpeningLotsSettingForm, type SlotMeta } from './audit-settings-forms';

export async function CustodyAuditSettings({ isSet }: { isSet: (key: SettingKey) => boolean }) {
  const t = await getTranslations('audits.settings');
  const tl = await getTranslations('lockers.settings');
  const ts = await getTranslations('settings');
  const list = await listSettings(getDb());
  const meta = (key: SettingKey): SlotMeta => {
    const r = list.find((x) => x.key === key)!;
    return { version: r.version, updatedBy: r.updatedBy, updatedAt: r.updatedAt?.toISOString() ?? null };
  };
  const audit = list.find((x) => x.key === 'custody.audit')!.value as Parameters<typeof AuditSettingForm>[0]['value'];
  const opening = list.find((x) => x.key === 'custody.openingLots')!.value as Parameters<typeof OpeningLotsSettingForm>[0]['value'];
  const state = (k: SettingKey) => (isSet(k) ? <Badge tone="ok">{ts('custody.set')}</Badge> : <Badge tone="warn">{ts('custody.notSet')}</Badge>);
  return (
    <div className="space-y-8">
      <section aria-label={t('title')} className="space-y-3">
        <h3 className="flex flex-wrap items-center gap-2 font-semibold">{t('title')} {state('custody.audit')}</h3>
        <p className="text-sm text-muted">{t('desc')}</p>
        <AuditSettingForm value={audit} meta={meta('custody.audit')} />
      </section>
      <section aria-label={tl('title')} className="space-y-3">
        <h3 className="flex flex-wrap items-center gap-2 font-semibold">{tl('title')} {state('custody.openingLots')}</h3>
        <p className="text-sm text-muted">{tl('desc')}</p>
        <OpeningLotsSettingForm value={opening} meta={meta('custody.openingLots')} />
      </section>
    </div>
  );
}
