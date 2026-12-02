// Owner: 3b track B. Settings slot (servicing.topUp, servicing.renewal.scheme, servicing.renewal.oldLoanClosingRules,
// servicing.renewal.renewalDayInterest, servicing.renewalOfferDaysBeforeMaturity, servicing.topUpListMinPaise; 1.3, 1.5, 1.6
// are provisional built-in rules): the money rules are required with no default — each form shows "not set" and nothing
// is preselected; the two operational numbers are placeholders until MMGC confirms them.
import { getTranslations } from 'next-intl/server';
import { listSettings, type SettingKey } from '@mmgc/platform';
import { Badge } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { ChoiceSettingForm, NumberSettingForm, TopUpRulesForm, type SettingMeta } from './topup-renewal-forms';

export async function TopUpRenewalSettings({ isSet }: { isSet: (key: SettingKey) => boolean }) {
  const t = await getTranslations('topUp.settings');
  const ts = await getTranslations('settings');
  const list = await listSettings(getDb());
  const get = (key: SettingKey) => {
    const row = list.find((r) => r.key === key);
    const meta: SettingMeta = { version: row?.version ?? 0, updatedBy: row?.updatedBy ?? null, updatedAt: row?.updatedAt?.toISOString() ?? null };
    return { value: row?.value ?? null, meta };
  };
  const badge = (k: SettingKey) => (isSet(k) ? <Badge tone="ok">{ts('custody.set')}</Badge> : <Badge tone="warn">{ts('custody.notSet')}</Badge>);
  const topUp = get('servicing.topUp');
  const scheme = get('servicing.renewal.scheme');
  const closing = get('servicing.renewal.oldLoanClosingRules');
  const day = get('servicing.renewal.renewalDayInterest');
  const offer = get('servicing.renewalOfferDaysBeforeMaturity');
  const min = get('servicing.topUpListMinPaise');
  return (
    <section aria-label={t('title')} className="space-y-4" data-testid="topup-renewal-settings">
      <h3 className="font-semibold">{t('title')}</h3>
      <p className="text-sm text-muted">{t('desc')}</p>
      <div className="space-y-2">
        <p className="flex flex-wrap items-center gap-2 text-sm font-medium"><code className="text-xs">servicing.topUp</code>{badge('servicing.topUp')}</p>
        <TopUpRulesForm value={topUp.value as { tenure: string; minimumDaysOnTopUp: string } | null} meta={topUp.meta} />
      </div>
      <div className="space-y-2">
        <p className="flex flex-wrap items-center gap-2 text-sm font-medium"><code className="text-xs">servicing.renewal.scheme</code>{badge('servicing.renewal.scheme')}</p>
        <ChoiceSettingForm settingKey="servicing.renewal.scheme" legend={t('renewalScheme')} value={scheme.value as string | null} meta={scheme.meta}
          options={['ANY_ACTIVE', 'SAME_SCHEME_LATEST_VERSION']} />
      </div>
      <div className="space-y-2">
        <p className="flex flex-wrap items-center gap-2 text-sm font-medium"><code className="text-xs">servicing.renewal.oldLoanClosingRules</code>{badge('servicing.renewal.oldLoanClosingRules')}</p>
        <ChoiceSettingForm settingKey="servicing.renewal.oldLoanClosingRules" legend={t('renewalClosing')} value={closing.value as string | null} meta={closing.meta}
          options={['APPLY', 'NOT_APPLY']} />
      </div>
      <div className="space-y-2">
        <p className="flex flex-wrap items-center gap-2 text-sm font-medium"><code className="text-xs">servicing.renewal.renewalDayInterest</code>{badge('servicing.renewal.renewalDayInterest')}</p>
        <ChoiceSettingForm settingKey="servicing.renewal.renewalDayInterest" legend={t('renewalDay')} value={day.value as string | null} meta={day.meta}
          options={['OLD_LOAN_ONLY', 'BOTH_LOANS']} />
      </div>
      <div className="space-y-2">
        <p className="flex flex-wrap items-center gap-2 text-sm font-medium"><code className="text-xs">servicing.renewalOfferDaysBeforeMaturity</code></p>
        <NumberSettingForm settingKey="servicing.renewalOfferDaysBeforeMaturity" label={t('offerDays')} hint={t('offerDaysHint')} kind="days"
          value={String(offer.value ?? '')} meta={offer.meta} />
      </div>
      <div className="space-y-2">
        <p className="flex flex-wrap items-center gap-2 text-sm font-medium"><code className="text-xs">servicing.topUpListMinPaise</code></p>
        <NumberSettingForm settingKey="servicing.topUpListMinPaise" label={t('listMin')} hint={t('listMinHint')} kind="rupees"
          value={String(min.value ?? '')} meta={min.meta} />
      </div>
    </section>
  );
}
