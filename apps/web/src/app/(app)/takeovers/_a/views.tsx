'use client';
// Owner: Stage 5 track A. Client forms of the takeover screens: start (customer by CID), add a lender loan, confirm a
// receipt's figures (AI suggestions shown with low-confidence fields marked), submit / resubmit / reopen / cancel, and an
// enquiry that did not go ahead. Phone-first: one column under 640 px, controls ≥ 44 px.
import { useTranslations } from 'next-intl';
import { Badge, Field, Input, Select, Textarea } from '@mmgc/ui';
import { ActionForm, ConfirmForm } from '@/components/takeover-forms';
import {
  addLenderLoanAction, cancelTakeoverAction, confirmReceiptAction, recordEnquiryAction, removeLenderLoanAction, reopenTakeoverAction,
  startTakeoverAction, submitTakeoverAction,
} from './actions';

export interface Option { value: string; label: string }

export function StartTakeoverForm({ concerns, outcomes, reasons }: { concerns: Option[]; outcomes: Option[]; reasons: { code: string; label: string }[] }) {
  const t = useTranslations('takeovers.new');
  return (
    <ActionForm action={startTakeoverAction} submitLabel={t('start')} className="grid gap-4 sm:grid-cols-2">
      {(fe) => (
        <>
          <Field label={t('cid')} htmlFor="to-cid" hint={t('cidHint')} error={fe.cid}>
            <Input id="to-cid" name="cid" required autoCapitalize="characters" autoComplete="off" />
          </Field>
          <Field label={t('concern')} htmlFor="to-concern" error={fe.concernId}>
            <Select id="to-concern" name="concernId" required defaultValue={concerns.length === 1 ? concerns[0]!.value : ''}>
              <option value="" disabled>{t('choose')}</option>
              {concerns.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
            </Select>
          </Field>
          <Field label={t('outcome')} htmlFor="to-outcome" hint={t('outcomeHint')} error={fe.expectedOutcome}>
            <Select id="to-outcome" name="expectedOutcome" required defaultValue="">
              <option value="" disabled>{t('choose')}</option>
              {outcomes.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </Select>
          </Field>
          <Field label={t('switchReason')} htmlFor="to-reason" error={fe.switchReasonCode}>
            <Select id="to-reason" name="switchReasonCode" defaultValue="">
              <option value="">{t('noReason')}</option>
              {reasons.map((r) => <option key={r.code} value={r.code}>{r.label}</option>)}
            </Select>
          </Field>
          <div className="sm:col-span-2">
            <Field label={t('switchNote')} htmlFor="to-note" error={fe.switchReasonNote}>
              <Textarea id="to-note" name="switchReasonNote" rows={2} maxLength={500} />
            </Field>
          </div>
        </>
      )}
    </ActionForm>
  );
}

/** The figures of a lender loan (also used to confirm a receipt). */
function Figures({ fe, prefix, d }: { fe: Record<string, string>; prefix: string; d?: Partial<Record<string, string>> }) {
  const t = useTranslations('takeovers.line');
  const f = (name: string, label: string, opts: { hint?: string; type?: string; required?: boolean; mode?: 'decimal' | 'numeric' } = {}) => (
    <Field label={label} htmlFor={`${prefix}-${name}`} hint={opts.hint} error={fe[name]}>
      <Input id={`${prefix}-${name}`} name={name} type={opts.type ?? 'text'} inputMode={opts.mode} required={opts.required} defaultValue={d?.[name] ?? ''}
        aria-invalid={!!fe[name]} className="tabular-nums" />
    </Field>
  );
  return (
    <>
      {f('lenderLoanNo', t('loanNo'), { required: true })}
      {f('loanDate', t('loanDate'), { type: 'date', required: true })}
      {f('grossGrams', t('gross'), { hint: t('gramsHint'), mode: 'decimal', required: true })}
      {f('netGrams', t('net'), { hint: t('optional'), mode: 'decimal' })}
      {f('itemCount', t('items'), { mode: 'numeric', required: true })}
      {f('closingRupees', t('closing'), { hint: t('rupeesHint'), mode: 'decimal', required: true })}
      {f('ratePercent', t('rate'), { hint: t('rateHint'), mode: 'decimal' })}
    </>
  );
}

export function AddLineForm({ takeoverId, lenders }: { takeoverId: string; lenders: (Option & { warning: string | null; unchecked: boolean })[] }) {
  const t = useTranslations('takeovers.line');
  return (
    <ActionForm action={addLenderLoanAction} hidden={{ takeoverId }} submitLabel={t('add')} className="grid gap-3 sm:grid-cols-2" ariaLabel={t('addTitle')}>
      {(fe) => (
        <>
          <div className="sm:col-span-2">
            <Field label={t('lender')} htmlFor="ln-lender" hint={t('lenderHint')} error={fe.lenderId}>
              <Select id="ln-lender" name="lenderId" required defaultValue="">
                <option value="" disabled>{t('chooseLender')}</option>
                {lenders.map((l) => (
                  <option key={l.value} value={l.value}>{l.label}{l.unchecked ? ` — ${t('unchecked')}` : ''}{l.warning ? ` — ⚠ ${t('warning')}` : ''}</option>
                ))}
              </Select>
            </Field>
          </div>
          <Figures fe={fe} prefix="ln" />
          <Field label={t('charges')} htmlFor="ln-charges" hint={t('chargesHint')} error={fe.chargesRupees}>
            <Input id="ln-charges" name="chargesRupees" inputMode="decimal" className="tabular-nums" />
          </Field>
        </>
      )}
    </ActionForm>
  );
}

export function RemoveLineForm({ takeoverId, lenderLoanId, lineNo }: { takeoverId: string; lenderLoanId: string; lineNo: number }) {
  const t = useTranslations('takeovers.line');
  return <ConfirmForm action={removeLenderLoanAction} hidden={{ takeoverId, lenderLoanId }} label={t('remove', { n: lineNo })} confirmLabel={t('removeConfirm')} resetKey={lenderLoanId} />;
}

export interface SuggestionView { fields: Record<string, string>; low: string[] }

export function ConfirmReceiptForm({ takeoverId, receiptId, suggestion }: { takeoverId: string; receiptId: string; suggestion: SuggestionView | null }) {
  const t = useTranslations('takeovers.receipts');
  return (
    <div className="space-y-2">
      {suggestion && (
        <p className="text-sm">
          {t('aiRead')}{' '}
          {suggestion.low.length > 0 && <Badge tone="warn">{t('checkFields', { fields: suggestion.low.join(', ') })}</Badge>}
        </p>
      )}
      <ActionForm action={confirmReceiptAction} hidden={{ takeoverId, receiptId }} submitLabel={t('confirm')} className="grid gap-3 sm:grid-cols-2" ariaLabel={t('confirmTitle')}>
        {(fe) => <Figures fe={fe} prefix={`rc-${receiptId.slice(0, 8)}`} d={suggestion?.fields} />}
      </ActionForm>
    </div>
  );
}

export function SubmitPanel({ takeoverId, version, status, returned, canCancel }: {
  takeoverId: string; version: number; status: string; returned: boolean; canCancel: boolean;
}) {
  const t = useTranslations('takeovers.submit');
  return (
    <div className="space-y-4">
      {status === 'DRAFT' && (
        <ConfirmForm action={submitTakeoverAction} hidden={{ takeoverId, version, again: String(returned) }} variant="primary"
          label={returned ? t('resubmit') : t('submit')} confirmLabel={returned ? t('resubmitConfirm') : t('submitConfirm')} resetKey={version} />
      )}
      {status === 'SUBMITTED' && returned && (
        <ConfirmForm action={reopenTakeoverAction} hidden={{ takeoverId, version }} variant="primary" label={t('reopen')} confirmLabel={t('reopenConfirm')} resetKey={version} />
      )}
      {canCancel && ['DRAFT', 'SUBMITTED', 'APPROVED'].includes(status) && (
        <ConfirmForm action={cancelTakeoverAction} hidden={{ takeoverId, version }} label={t('cancel')} confirmLabel={t('cancelConfirm')} resetKey={version}>
          <Field label={t('cancelReason')} htmlFor="tk-cancel-reason">
            <Input id="tk-cancel-reason" name="reason" minLength={3} maxLength={500} required />
          </Field>
        </ConfirmForm>
      )}
    </div>
  );
}

export function EnquiryForm({ lenders, reasons }: { lenders: Option[]; reasons: { code: string; label: string }[] }) {
  const t = useTranslations('takeovers.enquiry');
  return (
    <ActionForm action={recordEnquiryAction} submitLabel={t('record')} variant="secondary" className="grid gap-3 sm:grid-cols-2">
      {(fe) => (
        <>
          <Field label={t('lender')} htmlFor="eq-lender" error={fe.lenderId}>
            <Select id="eq-lender" name="lenderId" defaultValue="">
              <option value="">{t('notInList')}</option>
              {lenders.map((l) => <option key={l.value} value={l.value}>{l.label}</option>)}
            </Select>
          </Field>
          <Field label={t('lenderName')} htmlFor="eq-name" hint={t('lenderNameHint')} error={fe.lenderName}>
            <Input id="eq-name" name="lenderName" maxLength={120} />
          </Field>
          <Field label={t('amount')} htmlFor="eq-amount" hint={t('optional')} error={fe.amountRupees}>
            <Input id="eq-amount" name="amountRupees" inputMode="decimal" className="tabular-nums" />
          </Field>
          <Field label={t('reason')} htmlFor="eq-reason" error={fe.dropReasonCode}>
            <Select id="eq-reason" name="dropReasonCode" required defaultValue="">
              <option value="" disabled>{t('choose')}</option>
              {reasons.map((r) => <option key={r.code} value={r.code}>{r.label}</option>)}
            </Select>
          </Field>
          <div className="sm:col-span-2">
            <Field label={t('note')} htmlFor="eq-note" error={fe.note}><Textarea id="eq-note" name="note" rows={2} maxLength={500} /></Field>
          </div>
        </>
      )}
    </ActionForm>
  );
}
