// Owner: 3b track D. Settings slot (purchase.deductions, purchase.shortfall, purchase.deductionAccounting, purchase.rateBasis):
// every one is a money rule MMGC has not given (answer 1.7 amounts TBC; D-4, D-5, D-6 open), so each is required with no
// default — a purchase is refused with a plain message until an MD sets it. MD only (the page is settings.manage); each
// save is versioned and audited with its reason.
import { getTranslations } from 'next-intl/server';
import { PURCHASE_DEDUCTION_ACCOUNTING, PURCHASE_RATE_BASES, PURCHASE_SHORTFALL_RULES, type PurchaseDeductionsSetting } from '@mmgc/domain';
import { listSettings, type SettingKey } from '@mmgc/platform';
import { Badge } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { PurchaseChoiceForm, PurchaseDeductionsForm, type PurchaseSettingMeta } from './purchase-settings-forms';

export async function PurchaseSettings({ isSet }: { isSet: (key: SettingKey) => boolean }) {
  const t = await getTranslations('purchase.settings');
  const ts = await getTranslations('settings');
  const list = await listSettings(getDb());
  const get = (key: SettingKey) => {
    const row = list.find((r) => r.key === key);
    const meta: PurchaseSettingMeta = { version: row?.version ?? 0, updatedBy: row?.updatedBy ?? null, updatedAt: row?.updatedAt?.toISOString() ?? null };
    return { value: row?.value ?? null, meta };
  };
  // Final review P-M19: each setting is named in words (its internal key is never shown to the MD).
  const LABEL: Partial<Record<SettingKey, string>> = {
    'purchase.rateBasis': t('rateBasis'), 'purchase.deductions': t('deductions'), 'purchase.shortfall': t('shortfall'), 'purchase.deductionAccounting': t('accounting'),
  };
  const head = (k: SettingKey) => (
    <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
      {LABEL[k]}
      {isSet(k) ? <Badge tone="ok">{ts('custody.set')}</Badge> : <Badge tone="warn">{ts('custody.notSet')}</Badge>}
    </p>
  );
  const rate = get('purchase.rateBasis');
  const deductions = get('purchase.deductions');
  const shortfall = get('purchase.shortfall');
  const accounting = get('purchase.deductionAccounting');
  return (
    <section aria-label={t('title')} className="space-y-4" data-testid="purchase-settings">
      <h3 className="font-semibold">{t('title')}</h3>
      <p className="text-sm text-muted">{t('desc')}</p>
      <div className="space-y-2">
        {head('purchase.rateBasis')}
        <PurchaseChoiceForm settingKey="purchase.rateBasis" legend={t('rateBasis')} hint={t('rateBasisHint')} value={rate.value as string | null} meta={rate.meta}
          options={PURCHASE_RATE_BASES.map((v) => ({ value: v, label: t(`rateBasisOptions.${v}`) }))} />
      </div>
      <div className="space-y-2">
        {head('purchase.deductions')}
        <PurchaseDeductionsForm value={deductions.value as PurchaseDeductionsSetting | null} meta={deductions.meta} />
      </div>
      <div className="space-y-2">
        {head('purchase.shortfall')}
        <PurchaseChoiceForm settingKey="purchase.shortfall" legend={t('shortfall')} hint={t('shortfallHint')} value={shortfall.value as string | null} meta={shortfall.meta}
          options={PURCHASE_SHORTFALL_RULES.map((v) => ({ value: v, label: t(`shortfallOptions.${v}`) }))} />
      </div>
      <div className="space-y-2">
        {head('purchase.deductionAccounting')}
        <PurchaseChoiceForm settingKey="purchase.deductionAccounting" legend={t('accounting')} hint={t('accountingHint')} value={accounting.value as string | null} meta={accounting.meta}
          options={PURCHASE_DEDUCTION_ACCOUNTING.map((v) => ({ value: v, label: t(`accountingOptions.${v}`) }))} />
      </div>
    </section>
  );
}
