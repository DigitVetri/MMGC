// Owner: 3b track E. How EMIs are paid (product owner, 3 Dec 2026): at the counter by cash, UPI or bank transfer, or by
// automatic bank debit — optional, shown prominently so staff offer it to the customer; it is set up with the bank later
// (Stage 11). No cheques. Shown on the booking form and with the schedule on the loan page.
import { useId } from 'react';
import { useTranslations } from 'next-intl';

export function EmiRepaymentNote() {
  const t = useTranslations('emi.repayment');
  const id = useId();
  return (
    <section aria-labelledby={id} className="space-y-2 rounded-lg border-2 border-accent bg-accent/5 p-3 text-sm" data-testid="emi-repayment-note">
      <h3 id={id} className="font-semibold">{t('title')}</h3>
      <p>{t('counter')}</p>
      <p><strong>{t('autoDebitLabel')}</strong> {t('autoDebit')}</p>
      <p className="font-medium">{t('noCheques')}</p>
    </section>
  );
}
