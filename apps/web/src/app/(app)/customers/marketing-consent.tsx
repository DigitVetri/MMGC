'use client';
import { useTranslations } from 'next-intl';
import { Alert } from '@mmgc/ui';
import { SubmitButton } from '@/components/submit-button';
import { useFormAction } from '@/components/use-form-action';
import { IDLE, type ActionState } from '@/lib/action-state';
import { setMarketingConsentAction } from './actions';

/** The customer's answer to "May MMGC send offers on WhatsApp?" with a one-tap change (recorded with source STAFF). */
export function MarketingConsent({ customerId, optIn, since, canEdit, headingLevel = 3 }: { customerId: string; optIn: boolean; since: string | null; canEdit: boolean; headingLevel?: 3 | 4 }) {
  const H = headingLevel === 3 ? 'h3' : 'h4';
  const t = useTranslations('customers');
  const { state, pending, onSubmit } = useFormAction(setMarketingConsentAction, IDLE as ActionState);
  return (
    <section className="space-y-2">
      <H className="font-serif text-lg">{t('marketing.title')}</H>
      <p className="text-sm">
        {optIn ? t('marketing.yes') : t('marketing.no')}
        {since && <span className="text-muted"> · {t('marketing.since', { date: since })}</span>}
      </p>
      {canEdit && (
        <form method="post" onSubmit={onSubmit} className="space-y-2">
          <input type="hidden" name="customerId" value={customerId} />
          <input type="hidden" name="optIn" value={optIn ? 'false' : 'true'} />
          <SubmitButton variant="secondary" pending={pending}>{optIn ? t('marketing.withdraw') : t('marketing.agree')}</SubmitButton>
          {state.status === 'error' && <Alert tone="danger">{state.message}</Alert>}
          {state.status === 'ok' && state.message && <Alert tone="ok">{state.message}</Alert>}
        </form>
      )}
    </section>
  );
}
