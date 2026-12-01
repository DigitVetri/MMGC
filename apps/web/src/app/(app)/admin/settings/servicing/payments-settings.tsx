// Owner: 3b track A. Settings slot (payments.overpayment, payments.backdate, payments.upiVpa, ledger.interestRecognition): the track's forms (money rules are required with no default —
// show "not set" and what waits for it). Contract placeholder: lists whether each setting is set.
import { getTranslations } from 'next-intl/server';
import { Badge } from '@mmgc/ui';
import type { SettingKey } from '@mmgc/platform';

const KEYS: SettingKey[] = ['payments.overpayment', 'payments.backdate', 'payments.upiVpa', 'ledger.interestRecognition'];

export async function PaymentsSettings({ isSet }: { isSet: (key: SettingKey) => boolean }) {
  const t = await getTranslations('payments.settings');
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
