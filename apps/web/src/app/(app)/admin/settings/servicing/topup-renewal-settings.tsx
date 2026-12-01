// Owner: 3b track B. Settings slot (servicing.interestClearing.topUp, servicing.topUp, servicing.renewal.unpaidInterest, servicing.renewal.numbering, servicing.renewal.scheme, servicing.renewalOfferDaysBeforeMaturity, servicing.topUpListMinPaise): the track's forms (money rules are required with no default —
// show "not set" and what waits for it). Contract placeholder: lists whether each setting is set.
import { getTranslations } from 'next-intl/server';
import { Badge } from '@mmgc/ui';
import type { SettingKey } from '@mmgc/platform';

const KEYS: SettingKey[] = ['servicing.interestClearing.topUp', 'servicing.topUp', 'servicing.renewal.unpaidInterest', 'servicing.renewal.numbering', 'servicing.renewal.scheme', 'servicing.renewalOfferDaysBeforeMaturity', 'servicing.topUpListMinPaise'];

export async function TopUpRenewalSettings({ isSet }: { isSet: (key: SettingKey) => boolean }) {
  const t = await getTranslations('topUp.settings');
  const ts = await getTranslations('settings');
  return (
    <section aria-label={t('title')} className="space-y-2">
      <h3 className="font-semibold">{t('title')}</h3>
      <p className="text-sm text-muted">{t('desc')}</p>
      <ul className="space-y-1 text-sm">
        {KEYS.map((k) => (
          <li key={k} className="flex flex-wrap items-center gap-2">
            <code className="text-xs">{k}</code>
            {isSet(k) ? <Badge tone="ok">{ts('custody.set')}</Badge> : <Badge tone="warn">{ts('custody.notSet')}</Badge>}
          </li>
        ))}
      </ul>
    </section>
  );
}
