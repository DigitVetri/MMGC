// Owner: Stage 5 track C (Settings → Takeovers slot). Lists its keys (set / not set) until the track builds the forms.
import { getTranslations } from 'next-intl/server';

export async function TakeoverCollectionConversionSettings({ isSet }: { isSet: (key: string) => boolean }) {
  const t = await getTranslations('takeoverConversion.settings');
  const ts = await getTranslations('settings.takeovers');
  void isSet;
  return (
    <div>
      <h3 className="font-medium text-ink">{t('title')}</h3>
      <p className="text-sm text-muted">{t('desc')}</p>
      <p className="text-sm text-muted">{ts('comingSoon')}</p>
    </div>
  );
}
