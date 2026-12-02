// Owner: 3b track A. Settings slot (payments.backdate, payments.upiVpa, ledger.interestRecognition, servicing.openingCorrection; overpayment is MMGC 1.2 — the customer chooses each time, not a setting): the track's forms (money rules are required with no default —
// show "not set" and what waits for it). Contract placeholder: lists whether each setting is set.
import { getTranslations } from 'next-intl/server';
import { INTEREST_RECOGNITION_RULES, OPENING_CORRECTION_INTEREST_RULES } from '@mmgc/domain';
import { listSettings, type SettingKey } from '@mmgc/platform';
import { getDb } from '@/server/db';
import { PaymentSettingForm } from '../../../payments/_components/payments-settings-forms';

export async function PaymentsSettings({ isSet: _isSet }: { isSet: (key: SettingKey) => boolean }) {
  const t = await getTranslations('payments.settings');
  const list = await listSettings(getDb());
  const row = (k: SettingKey) => list.find((r) => r.key === k)!;
  const form = (k: SettingKey, input: Parameters<typeof PaymentSettingForm>[0]['input']) => (
    <div className="space-y-1">
      <PaymentSettingForm settingKey={k} label={t(`labels.${k.replace(/\./g, '_')}`)} version={row(k).version} value={row(k).value} input={input} />
      <p className="text-xs text-muted">{t(`waits.${k.replace(/\./g, '_')}`)}</p>
    </div>
  );
  return (
    <section aria-label={t('title')} className="space-y-3">
      <h3 className="font-semibold">{t('title')}</h3>
      <p className="text-sm text-muted">{t('desc')}</p>
      {form('payments.backdate', { kind: 'int', min: 1, max: 90 })}
      {form('payments.upiVpa', { kind: 'text' })}
      {form('ledger.interestRecognition', { kind: 'choice', options: INTEREST_RECOGNITION_RULES })}
      {form('servicing.openingCorrection', { kind: 'choice', options: OPENING_CORRECTION_INTEREST_RULES })}
    </section>
  );
}
