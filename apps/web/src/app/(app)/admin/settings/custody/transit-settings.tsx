// Owner: Stage 4 track C. Settings slot: custody.transitAlert (when gold on the road is escalated), custody.runnerLocation
// (a runner's phone without a location, Q10) and custody.syncConflict (whether an offline conflict freezes the lot).
// Each is required with no default and nothing preselected: until an MD saves it, what depends on it waits (transit:
// board only; runner legs: wait; sync conflict: the lot is frozen — fail closed) and the MDs get a "set it" item.
import { getTranslations } from 'next-intl/server';
import { listSettings, type SettingKey } from '@mmgc/platform';
import { getDb } from '@/server/db';
import { RunnerLocationForm, SyncConflictForm, TransitAlertForm, type SettingMeta } from './transit-settings-form';

type Key = Extract<SettingKey, 'custody.transitAlert' | 'custody.runnerLocation' | 'custody.syncConflict'>;

export async function CustodyTransitSettings({ isSet }: { isSet: (key: SettingKey) => boolean }) {
  const t = await getTranslations('transit.settings');
  const all = await listSettings(getDb());
  const row = (k: Key) => all.find((r) => r.key === k)!;
  const meta = (k: Key): SettingMeta => {
    const r = row(k);
    return { version: r.version, updatedBy: r.updatedBy, updatedAt: r.updatedAt?.toISOString() ?? null, isSet: isSet(k) };
  };
  return (
    <section aria-label={t('title')} className="space-y-4">
      <h3 className="font-semibold">{t('title')}</h3>
      <p className="text-sm text-muted">{t('desc')}</p>
      <TransitAlertForm value={row('custody.transitAlert').value as { ohAfterMinutes: number; mdAfterMinutes: number } | null} meta={meta('custody.transitAlert')} />
      <RunnerLocationForm value={row('custody.runnerLocation').value as { whenUnavailable: 'REFUSE' | 'ALLOW_WITH_REASON_AND_ALERT' } | null} meta={meta('custody.runnerLocation')} />
      <SyncConflictForm value={row('custody.syncConflict').value as { freezeLot: boolean } | null} meta={meta('custody.syncConflict')} />
    </section>
  );
}
