// Owner: 3b track A. The Approvals panel's one-screen summary of PAYMENT_REVERSAL, PAYMENT_BACKDATE, CREDIT_ADJUSTMENT, CREDIT_REFUND, IMPORTED_SCHEME_ASSIGN, OPENING_CORRECTION (PDF §7.1). Contract slot:
// returns nothing until the track fills it; keep the export and props.
import Link from 'next/link';
import { getFormatter, getTranslations } from 'next-intl/server';
import {
  creditAdjustmentRequestDataSchema, creditRefundRequestDataSchema, importedSchemeAssignRequestDataSchema, openingCorrectionRequestDataSchema,
  paymentBackdateRequestDataSchema, paymentReversalRequestDataSchema,
} from '@mmgc/domain';
import { getPayment, schemeLabel } from '@mmgc/lending';
import type { Actor } from '@mmgc/platform';
import { Money } from '@mmgc/ui';
import { getDb } from '@/server/db';

const LINK = 'inline-flex min-h-11 items-center font-medium text-accent underline underline-offset-2';

export async function PaymentRequestSummary({ requestId: _requestId, type, data, actor }: { requestId: string; type: string; data: unknown; actor: Actor }) {
  const t = await getTranslations('payments.summary');
  const tp = await getTranslations('payments');
  const format = await getFormatter();
  const day = (iso: string) => format.dateTime(new Date(`${iso}T00:00:00+05:30`), { dateStyle: 'medium' });
  const row = (label: string, value: React.ReactNode) => (
    <div className="contents"><dt className="text-muted">{label}</dt><dd>{value}</dd></div>
  );
  const box = (rows: React.ReactNode, extra?: React.ReactNode) => (
    <section aria-label={t('title')} className="space-y-2 rounded-lg border border-line p-3 text-sm">
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">{rows}</dl>
      {extra}
    </section>
  );
  switch (type) {
    case 'PAYMENT_REVERSAL': {
      const d = paymentReversalRequestDataSchema.safeParse(data);
      if (!d.success) return null;
      const p = await getPayment(getDb(), actor, d.data.paymentId);
      return box(<>
        {p && row(t('receipt'), `${p.receiptNo} · ${day(p.businessDate)} · ${tp(`modes.${p.mode}`)}`)}
        {p && row(t('amount'), <Money paise={p.amountPaise} />)}
        {p && row(t('loan'), p.subHead)}
        {row(t('reason'), d.data.reason)}
      </>, <><p className="text-muted">{t('reversalEffect')}</p><Link href={`/payments/${d.data.paymentId}`} className={LINK}>{t('openReceipt')}</Link></>);
    }
    case 'PAYMENT_BACKDATE': {
      const d = paymentBackdateRequestDataSchema.safeParse(data);
      if (!d.success) return null;
      const q = d.data.quotedSplit;
      return box(<>
        {row(t('date'), day(d.data.businessDate))}
        {row(t('amount'), <Money paise={d.data.amountPaise} />)}
        {row(t('mode'), `${tp(`modes.${d.data.mode}`)}${d.data.reference ? ` · ${d.data.reference}` : ''}`)}
        {row(t('split'), <span>{tp('buckets.INTEREST')} <Money paise={q.interestPaise} /> · {tp('buckets.PENAL')} <Money paise={q.penalPaise} /> · {tp('buckets.PRINCIPAL')} <Money paise={q.principalPaise} />{BigInt(q.feesPaise) > 0n && <> · {tp('buckets.FEES')} <Money paise={q.feesPaise} /></>}</span>)}
        {/* Final review m-A2: the approver sees the extra money and what the customer chose for it. */}
        {BigInt(d.data.excessPaise) > 0n && row(tp('buckets.EXCESS'), <span data-testid="backdate-excess"><Money paise={d.data.excessPaise} />{d.data.excessChoice ? ` · ${tp(`form.excess.${d.data.excessChoice}`)}` : ''}</span>)}
        {row(t('reason'), d.data.reason)}
      </>);
    }
    case 'CREDIT_ADJUSTMENT': {
      const d = creditAdjustmentRequestDataSchema.safeParse(data);
      if (!d.success) return null;
      return box(<>{row(t('amount'), <Money paise={d.data.amountPaise} />)}{row(t('reason'), d.data.reason)}</>, <p className="text-muted">{t('adjustmentEffect')}</p>);
    }
    case 'CREDIT_REFUND': {
      const d = creditRefundRequestDataSchema.safeParse(data);
      if (!d.success) return null;
      return box(<>{row(t('amount'), <Money paise={d.data.amountPaise} />)}{row(t('mode'), tp(`modes.${d.data.mode}`))}{row(t('reason'), d.data.reason)}</>,
        <p className="text-muted">{t('refundEffect')}</p>);
    }
    case 'IMPORTED_SCHEME_ASSIGN': {
      const d = importedSchemeAssignRequestDataSchema.safeParse(data);
      if (!d.success) return null;
      const s = await schemeLabel(getDb(), d.data.schemeId);
      const scheme = s ? `${s.code} · ${s.name} · v${d.data.schemeVersion}` : `v${d.data.schemeVersion}`;
      return box(<>
        {row(t('scheme'), scheme)}
        {row(t('anchor'), t(`anchors.${d.data.openingAnchor}`))}
        {row(t('reason'), d.data.reason)}
      </>, <p className="text-muted">{t('assignEffect')}</p>);
    }
    case 'OPENING_CORRECTION': {
      const d = openingCorrectionRequestDataSchema.safeParse(data);
      if (!d.success) return null;
      return box(<>
        {row(t('direction'), t(`directions.${d.data.direction}`))}
        {row(t('principal'), <Money paise={d.data.principalPaise} />)}
        {row(t('interest'), <Money paise={d.data.interestPaise} />)}
        {row(t('correctionInterestLabel'), t(`correctionInterest.${d.data.correctionInterest}`))}
        {row(t('reason'), d.data.reason)}
      </>);
    }
    default:
      return null;
  }
}
