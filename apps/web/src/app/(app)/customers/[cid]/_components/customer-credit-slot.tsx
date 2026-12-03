// Owner: 3b track A. Customer 360 "Money" tab: the customer's credit per concern (held from overpayments; used by an
// approved adjustment or refunded by payout). Contract slot: replace the body, keep the export and props.
import { getFormatter, getTranslations } from 'next-intl/server';
import { creditPanel } from '@mmgc/lending';
import { can, type Actor } from '@mmgc/platform';
import { Badge, Card, CardBody, Field, Input, Money, Select, Textarea } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { ActionForm } from '../../../payments/_components/action-form';
import { WithdrawApprovalForm } from '../../../approvals/withdraw-approval-form';
import { applyAdjustmentAction, requestAdjustmentAction, requestRefundAction } from '../../../payments/actions';

export async function CustomerCreditSlot({ customerId, actor }: { customerId: string; actor: Actor }) {
  const t = await getTranslations('payments.credit');
  const tp = await getTranslations('payments');
  const format = await getFormatter();
  const data = await creditPanel(getDb(), actor, customerId);
  const cid = data.customer.cid;
  const branch = { branchId: data.customer.branchId };
  const withCredit = data.balances.filter((b) => b.balancePaise > 0n);
  const mayAdjust = can(actor, 'adjustment.request', branch);
  const mayRefund = can(actor, 'credit.refund.request', branch);
  return (
    <Card>
      <CardBody className="space-y-4">
        <h3 className="font-semibold">{t('title')}</h3>
        {withCredit.length === 0 ? (
          <p className="text-sm text-muted">{t('none')}</p>
        ) : (
          <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-sm">
            {withCredit.map((b) => (
              <div key={b.concernId} className="contents"><dt>{t('inConcern', { concern: b.concernCode })}</dt><dd className="text-right font-semibold"><Money paise={b.balancePaise} /></dd></div>
            ))}
          </dl>
        )}
        <p className="text-xs text-muted">{t('rule')}</p>

        {data.requests.length > 0 && (
          <ul className="space-y-2">
            {data.requests.map((r) => (
              <li key={r.id} className="space-y-2 rounded-lg border border-line p-3 text-sm">
                <p className="flex flex-wrap items-center gap-2">
                  <Badge tone={r.status === 'COMPLETED' ? 'ok' : 'warn'}>{t(`status.${r.status}`)}</Badge>
                  {r.type === 'CREDIT_ADJUSTMENT' ? t('adjustmentLine', { ref: r.ref, loan: r.loan ?? '—' }) : t('refundLine', { ref: r.ref })}
                  <Money paise={r.amountPaise} />
                </p>
                {r.type === 'CREDIT_ADJUSTMENT' && r.status === 'COMPLETED' && (
                  <>
                    <ActionForm action={applyAdjustmentAction} submitLabel={t('apply')} confirm={{ confirmLabel: t('applyConfirm') }} hidden={{ requestId: r.id, cid }} resetKey={r.id} />
                    {/* Final review P-I3: an approved adjustment that can no longer be applied is withdrawn here. */}
                    <WithdrawApprovalForm requestId={r.id} refText={r.ref} back={`/customers/${cid}`} />
                  </>
                )}
              </li>
            ))}
          </ul>
        )}

        {withCredit.length > 0 && mayAdjust && data.openLoans.length > 0 && (
          <details className="rounded-lg border border-line p-3">
            <summary className="min-h-11 cursor-pointer py-2 font-medium">{t('adjustTitle')}</summary>
            <ActionForm action={requestAdjustmentAction} submitLabel={t('adjustSubmit')} variant="secondary" hidden={{ cid }}>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label={t('toLoan')} htmlFor="adj-loan">
                  <Select id="adj-loan" name="toLoanId" required defaultValue="">
                    <option value="" disabled>{t('chooseLoan')}</option>
                    {data.openLoans.filter((l) => withCredit.some((b) => b.concernId === l.concernId)).map((l) => <option key={l.id} value={l.id}>{l.subHead}</option>)}
                  </Select>
                </Field>
                <Field label={tp('form.amount')} htmlFor="adj-amount" hint={tp('form.amountHint')}><Input id="adj-amount" name="amount" inputMode="decimal" required /></Field>
              </div>
              <Field label={t('reason')} htmlFor="adj-reason"><Textarea id="adj-reason" name="reason" required /></Field>
            </ActionForm>
          </details>
        )}

        {withCredit.length > 0 && mayRefund && (
          <details className="rounded-lg border border-line p-3">
            <summary className="min-h-11 cursor-pointer py-2 font-medium">{t('refundTitle')}</summary>
            <ActionForm action={requestRefundAction} submitLabel={t('refundSubmit')} variant="secondary" hidden={{ cid, customerId }}>
              <div className="grid gap-3 sm:grid-cols-3">
                <Field label={t('concern')} htmlFor="ref-concern">
                  <Select id="ref-concern" name="concernId" required defaultValue={withCredit.length === 1 ? withCredit[0]!.concernId : ''}>
                    {withCredit.length > 1 && <option value="" disabled>{t('chooseConcern')}</option>}
                    {withCredit.map((b) => <option key={b.concernId} value={b.concernId}>{b.concernCode}</option>)}
                  </Select>
                </Field>
                <Field label={tp('form.amount')} htmlFor="ref-amount" hint={tp('form.amountHint')}><Input id="ref-amount" name="amount" inputMode="decimal" required /></Field>
                <Field label={t('refundMode')} htmlFor="ref-mode">
                  <Select id="ref-mode" name="mode" required defaultValue="">
                    <option value="" disabled>{tp('form.chooseMode')}</option>
                    {(['CASH', 'UPI', 'BANK'] as const).map((m) => <option key={m} value={m}>{tp(`modes.${m}`)}</option>)}
                  </Select>
                </Field>
              </div>
              <Field label={t('reason')} htmlFor="ref-reason"><Textarea id="ref-reason" name="reason" required /></Field>
            </ActionForm>
          </details>
        )}

        {data.history.length > 0 && (
          <details>
            <summary className="min-h-11 cursor-pointer py-2 text-sm font-medium">{t('history')}</summary>
            <ul className="divide-y divide-line text-sm">
              {data.history.map((h) => (
                <li key={h.id} className="flex flex-wrap justify-between gap-2 py-2">
                  <span>{t(`source.${h.source}`)} · {h.concernCode} · {format.dateTime(h.createdAt, { dateStyle: 'medium' })}</span>
                  <Money paise={h.deltaPaise} />
                </li>
              ))}
            </ul>
          </details>
        )}
      </CardBody>
    </Card>
  );
}
