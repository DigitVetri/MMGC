'use client';
// Stage 6 · E2: open a recovery case; record a step; record a valuation.
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Alert, Button, Field, Input, Select, Textarea } from '@mmgc/ui';
import { useFormAction } from '@/components/use-form-action';
import { IDLE, type ActionState } from '@/lib/action-state';
import { approveRecoverySaleAction, handOverToBuyerAction, openRecoveryCaseAction, recordRecoverySaleAction, recordRecoveryStepAction, recordRecoveryValuationAction } from './actions';

function useForm(action: typeof openRecoveryCaseAction) {
  const f = useFormAction(action, IDLE as ActionState);
  const err = (k: string) => (f.state.status === 'error' ? f.state.fieldErrors?.[k] : undefined);
  const banner = (f.clientError || f.state.status === 'error') && <Alert tone="danger">{f.clientError ?? (f.state.status === 'error' ? f.state.message : '')}</Alert>;
  return { ...f, err, banner };
}

export function OpenRecoveryForm({ loanId, marginCallId }: { loanId: string; marginCallId?: string }) {
  const t = useTranslations('recovery.open');
  const f = useForm(openRecoveryCaseAction);
  if (f.state.status === 'ok') return <Alert tone="ok">{f.state.message}</Alert>;
  return (
    <form method="post" onSubmit={f.onSubmit} className="space-y-3">
      <input type="hidden" name="loanId" value={loanId} />
      {marginCallId && <input type="hidden" name="marginCallId" value={marginCallId} />}
      <Field label={t('reason')} htmlFor={`rc-reason-${loanId}`} error={f.err('reason')}>
        <Textarea id={`rc-reason-${loanId}`} name="reason" rows={2} minLength={5} maxLength={1000} required />
      </Field>
      {f.banner}
      <Button type="submit" variant="danger" disabled={f.pending}>{t('submit')}</Button>
    </form>
  );
}

export function RecoveryStepForm({ caseId, kind, notice, deliveries, min, max }: {
  caseId: string; kind: string; notice: boolean; deliveries: string[]; min: string | null; max: string;
}) {
  const t = useTranslations('recovery');
  const f = useForm(recordRecoveryStepAction);
  if (f.state.status === 'ok') return <Alert tone="ok">{f.state.message}</Alert>;
  return (
    <form method="post" onSubmit={f.onSubmit} className="space-y-3">
      <input type="hidden" name="caseId" value={caseId} />
      <input type="hidden" name="kind" value={kind} />
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t('detail.doneOn')} htmlFor="rs-date" error={f.err('doneOn')}>
          <Input id="rs-date" name="doneOn" type="date" min={min ?? undefined} max={max} defaultValue={max} required />
        </Field>
        {notice && (
          <Field label={t('detail.deliveryLabel')} htmlFor="rs-delivery" error={f.err('delivery')}>
            <Select id="rs-delivery" name="delivery" required defaultValue="">
              <option value="" disabled>{t('settings.choose')}</option>
              {deliveries.map((d) => <option key={d} value={d}>{t(`delivery.${d}`)}</option>)}
            </Select>
          </Field>
        )}
      </div>
      <Field label={t('detail.reference')} htmlFor="rs-ref" error={f.err('reference')}><Input id="rs-ref" name="reference" maxLength={120} /></Field>
      <Field label={t('detail.note')} htmlFor="rs-note" error={f.err('note')}><Textarea id="rs-note" name="note" rows={2} maxLength={1000} /></Field>
      {f.banner}
      <Button type="submit" disabled={f.pending}>{t('detail.submit')}</Button>
    </form>
  );
}

export function RecoveryValuationForm({ caseId, kinds, appraisers, max }: { caseId: string; kinds: string[]; appraisers: { id: string; name: string }[]; max: string }) {
  const t = useTranslations('recovery');
  const f = useForm(recordRecoveryValuationAction);
  if (f.state.status === 'ok') return <Alert tone="ok">{f.state.message}</Alert>;
  return (
    <form method="post" onSubmit={f.onSubmit} className="space-y-3">
      <input type="hidden" name="caseId" value={caseId} />
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t('detail.valuerKind')} htmlFor="rv-kind" error={f.err('valuerKind')}>
          <Select id="rv-kind" name="valuerKind" required defaultValue={kinds.length === 1 ? kinds[0] : ''}>
            <option value="" disabled>{t('settings.choose')}</option>
            {kinds.map((k) => <option key={k} value={k}>{t(`valuer.${k}`)}</option>)}
          </Select>
        </Field>
        {kinds.includes('APPRAISER') && (
          <Field label={t('detail.appraiser')} htmlFor="rv-appraiser" error={f.err('valuerStaffId')}>
            <Select id="rv-appraiser" name="valuerStaffId" defaultValue="">
              <option value="">{t('settings.choose')}</option>
              {appraisers.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </Select>
          </Field>
        )}
        {kinds.includes('INDEPENDENT') && (
          <Field label={t('detail.valuerName')} htmlFor="rv-name" error={f.err('valuerName')}><Input id="rv-name" name="valuerName" maxLength={120} /></Field>
        )}
        <Field label={t('detail.value')} htmlFor="rv-value" error={f.err('value')}><Input id="rv-value" name="value" inputMode="decimal" required /></Field>
        <Field label={t('detail.valuedOn')} htmlFor="rv-date" error={f.err('valuedOn')}><Input id="rv-date" name="valuedOn" type="date" max={max} defaultValue={max} required /></Field>
      </div>
      <Field label={t('detail.note')} htmlFor="rv-note"><Textarea id="rv-note" name="note" rows={2} maxLength={1000} /></Field>
      {f.banner}
      <Button type="submit" variant="secondary" disabled={f.pending}>{t('detail.valueSubmit')}</Button>
    </form>
  );
}

export function ApproveSaleForm({ caseId }: { caseId: string }) {
  const t = useTranslations('recovery.detail');
  const f = useForm(approveRecoverySaleAction);
  if (f.state.status === 'ok') return <Alert tone="ok">{f.state.message}</Alert>;
  return (
    <form method="post" onSubmit={f.onSubmit} className="space-y-3">
      <input type="hidden" name="caseId" value={caseId} />
      <Field label={t('note')} htmlFor="ra-note"><Textarea id="ra-note" name="note" rows={2} maxLength={1000} /></Field>
      {f.banner}
      <Button type="submit" variant="danger" disabled={f.pending}>{t('approveSale')}</Button>
    </form>
  );
}

export function RecoverySaleForm({ caseId, methods, minBidders, connectedAllowed, accounts }: {
  caseId: string; methods: string[]; minBidders: number; connectedAllowed: boolean; accounts: { id: string; name: string }[];
}) {
  const t = useTranslations('recovery.sale');
  const f = useForm(recordRecoverySaleAction);
  const [method, setMethod] = useState(methods.length === 1 ? methods[0]! : '');
  if (f.state.status === 'ok') return <Alert tone="ok">{f.state.message}</Alert>;
  const outside = method !== '' && method !== 'OWN_STOCK';
  return (
    <form method="post" onSubmit={f.onSubmit} className="space-y-3">
      <input type="hidden" name="caseId" value={caseId} />
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t('method')} htmlFor="sl-method" error={f.err('method')}>
          <Select id="sl-method" name="method" required value={method} onChange={(e) => setMethod(e.target.value)}>
            <option value="" disabled>{t('choose')}</option>
            {methods.map((m) => <option key={m} value={m}>{t(`methods.${m}`)}</option>)}
          </Select>
        </Field>
        <Field label={t('price')} htmlFor="sl-price" error={f.err('price')}><Input id="sl-price" name="price" inputMode="decimal" required /></Field>
        {outside && (
          <>
            <Field label={t('buyerName')} htmlFor="sl-buyer" error={f.err('buyerName')}><Input id="sl-buyer" name="buyerName" required minLength={3} maxLength={120} /></Field>
            <Field label={t('buyerIdRef')} htmlFor="sl-buyer-id"><Input id="sl-buyer-id" name="buyerIdRef" maxLength={60} /></Field>
            <Field label={t('buyerPhone')} htmlFor="sl-buyer-phone"><Input id="sl-buyer-phone" name="buyerPhone" inputMode="tel" maxLength={20} /></Field>
            <Field label={t('bidders', { min: minBidders })} htmlFor="sl-bidders" error={f.err('bidders')}><Input id="sl-bidders" name="bidders" type="number" min={minBidders} max={500} required /></Field>
            <Field label={t('account')} htmlFor="sl-account" error={f.err('proceedsAccountId')}>
              <Select id="sl-account" name="proceedsAccountId" required defaultValue="">
                <option value="" disabled>{t('choose')}</option>
                {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
              </Select>
            </Field>
            <Field label={t('reference')} htmlFor="sl-ref"><Input id="sl-ref" name="reference" maxLength={120} /></Field>
          </>
        )}
      </div>
      {outside && (
        <label className="flex min-h-11 items-center gap-2 text-sm">
          <input type="checkbox" name="connectedBuyer" /> {connectedAllowed ? t('connected') : t('connectedNever')}
        </label>
      )}
      <Field label={t('note')} htmlFor="sl-note"><Textarea id="sl-note" name="note" rows={2} maxLength={1000} /></Field>
      <p className="text-xs text-muted">{t('warning')}</p>
      {f.banner}
      <Button type="submit" variant="danger" disabled={f.pending}>{t('submit')}</Button>
    </form>
  );
}

/** DV 4.158: the holder starts the gold's hand-over to the buyer; the chosen person records the buyer's receipt on their phone. */
export function HandOverToBuyerForm({ caseId, saleId, receivers }: { caseId: string; saleId: string; receivers: { id: string; name: string }[] }) {
  const t = useTranslations('recovery.sale.delivery');
  const f = useForm(handOverToBuyerAction);
  if (f.state.status === 'ok') return <Alert tone="ok">{f.state.message}</Alert>;
  return (
    <form method="post" onSubmit={f.onSubmit} className="space-y-3">
      <input type="hidden" name="caseId" value={caseId} />
      <input type="hidden" name="saleId" value={saleId} />
      <Field label={t('receiver')} htmlFor="rd-rcv" hint={t('receiverHint')} error={f.err('receiverStaffId')}>
        <Select id="rd-rcv" name="receiverStaffId" required defaultValue="">
          <option value="" disabled>{t('choose')}</option>
          {receivers.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
        </Select>
      </Field>
      {f.banner}
      <Button type="submit" disabled={f.pending}>{t('start')}</Button>
    </form>
  );
}
