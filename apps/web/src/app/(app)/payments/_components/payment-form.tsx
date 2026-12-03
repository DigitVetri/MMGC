'use client';
// Owner: 3b track A. The counter's "Take a payment" form: amount → the split shown (the scheme's order, with the explain
// lines) → the customer's choice for any extra money (asked every time, never preselected — MMGC 1.2) → mode and
// reference → confirm. The confirmed split is posted back (expectedSplit) so a change in between is refused, not guessed.
import Link from 'next/link';
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Alert, Field, Input, Money, Select } from '@mmgc/ui';
import { SubmitButton } from '@/components/submit-button';
import { useFormAction } from '@/components/use-form-action';
import { IDLE, type ActionState } from '@/lib/action-state';
import { IDEMPOTENCY_FIELD, newIdempotencyKey } from '@/lib/idempotency';
import { quotePaymentAction, takePaymentAction, type QuoteWire } from '../actions';

export interface BankOption { id: string; label: string }
/** Stage 6 · F: an approved waiver the counter may use with this payment. */
export interface WaiverOption { requestId: string; label: string }

const BUCKET_KEYS = ['INTEREST', 'PENAL', 'FEES', 'PRINCIPAL'] as const;

export function PaymentForm({ loanId, banks, closeHref, waivers = [] }: { loanId: string; banks: BankOption[]; closeHref: string; waivers?: WaiverOption[] }) {
  const t = useTranslations('payments');
  const [choice, setChoice] = useState<'' | 'CUSTOMER_CREDIT' | 'REFUND'>('');
  const [mode, setMode] = useState<'CASH' | 'UPI' | 'BANK'>('CASH');
  const quote = useFormAction(quotePaymentAction, IDLE as ActionState<QuoteWire>);
  const take = useFormAction(takePaymentAction, IDLE as ActionState<{ paymentId: string; receiptNo: string }>);
  const q = quote.state.status === 'ok' ? quote.state.data ?? null : null;
  const fieldError = (s: ActionState<unknown>, k: string) => (s.status === 'error' ? s.fieldErrors?.[k] : undefined);

  if (take.state.status === 'ok' && take.state.data) {
    return (
      <div className="space-y-3">
        <Alert tone="ok">{take.state.message}</Alert>
        <Link href={`/payments/${take.state.data.paymentId}`} className="inline-flex min-h-11 items-center font-medium text-accent underline underline-offset-2">
          {t('form.openReceipt', { receipt: take.state.data.receiptNo })}
        </Link>
      </div>
    );
  }

  const cashBlocked = Boolean(q && mode === 'CASH' && BigInt(q.amountPaise) >= BigInt(q.cashBlockAtPaise));
  return (
    <div className="space-y-4">
      <form method="post" onSubmit={quote.onSubmit} className="flex flex-wrap items-end gap-3">
        <input type="hidden" name="loanId" value={loanId} />
        {choice && <input type="hidden" name="excessChoice" value={choice} />}
        <Field label={t('form.amount')} htmlFor="pay-amount" hint={t('form.amountHint')} error={fieldError(quote.state, 'amount') ?? fieldError(quote.state, 'amountPaise')}>
          <Input id="pay-amount" name="amount" inputMode="decimal" autoComplete="off" required className="w-48" />
        </Field>
        {waivers.length > 0 && (
          <Field label={t('form.waiver')} htmlFor="pay-waiver" hint={t('form.waiverHint')}>
            <Select id="pay-waiver" name="waiverRequestId" defaultValue="">
              <option value="">{t('form.noWaiver')}</option>
              {waivers.map((w) => <option key={w.requestId} value={w.requestId}>{w.label}</option>)}
            </Select>
          </Field>
        )}
        <SubmitButton pending={quote.pending} variant="secondary">{t('form.showSplit')}</SubmitButton>
      </form>
      {quote.state.status === 'error' && <Alert tone="danger">{quote.state.message}</Alert>}

      {q && (
        <section aria-label={t('form.splitTitle')} className="space-y-3 rounded-lg border border-line p-3">
          <h3 className="font-semibold">{t('form.splitTitle')}</h3>
          {q.waiverRequestId && <Alert tone="info">{t('form.waiverApplied')}</Alert>}
          {q.paysOff ? (
            <Alert tone="warn">
              {t('form.paysOff')}{' '}
              <Link href={closeHref} className="inline-flex min-h-11 items-center font-medium underline underline-offset-2">{t('form.closeLink')}</Link>
            </Alert>
          ) : (
            <>
              {q.lines.length > 0 && (
                <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-sm">
                  {BUCKET_KEYS.filter((b) => q.lines.some((l) => l.bucket === b && l.paise !== '0')).map((b) => (
                    <div key={b} className="contents">
                      <dt>{t(`buckets.${b}`)}</dt>
                      <dd className="text-right"><Money paise={q.lines.find((l) => l.bucket === b)!.paise} /></dd>
                    </div>
                  ))}
                  {q.excessPaise !== '0' && (
                    <div className="contents">
                      <dt>{t('buckets.EXCESS')}</dt>
                      <dd className="text-right"><Money paise={q.excessPaise} /></dd>
                    </div>
                  )}
                </dl>
              )}
              <details className="text-sm">
                <summary className="min-h-11 cursor-pointer py-2 font-medium text-accent">{t('form.explain')}</summary>
                <ul className="list-disc space-y-1 pl-5 text-muted">
                  {q.explain.map((e) => <li key={e}>{e}</li>)}
                </ul>
              </details>
              {q.excessPaise !== '0' && (
                <fieldset className="space-y-2">
                  <legend className="text-sm font-medium">{t('form.excessLegend')}</legend>
                  {(['CUSTOMER_CREDIT', 'REFUND'] as const).map((c) => (
                    <label key={c} className="flex min-h-11 items-center gap-2 text-sm">
                      <input type="radio" name="excess-choice-ui" value={c} checked={choice === c} onChange={() => setChoice(c)} />
                      {t(`form.excess.${c}`)}
                    </label>
                  ))}
                  {q.choiceNeeded && <p className="text-xs text-muted">{t('form.excessAgain')}</p>}
                </fieldset>
              )}
              {!q.choiceNeeded && (
                <form method="post" onSubmit={take.onSubmit} className="space-y-3">
                  <input type="hidden" name="loanId" value={loanId} />
                  <input type="hidden" name="amountPaise" value={q.amountPaise} />
                  <input type="hidden" name="expectedSplit" value={JSON.stringify(q.expectedSplit)} />
                  {q.waiverRequestId && <input type="hidden" name="waiverRequestId" value={q.waiverRequestId} />}
                  {q.excessPaise !== '0' && <input type="hidden" name="excessChoice" value={choice} />}
                  <fieldset className="space-y-2">
                    <legend className="text-sm font-medium">{t('form.mode')}</legend>
                    <div className="flex flex-wrap gap-4">
                      {(['CASH', 'UPI', 'BANK'] as const).map((m) => (
                        <label key={m} className="flex min-h-11 items-center gap-2 text-sm">
                          <input type="radio" name="mode" value={m} checked={mode === m} onChange={() => setMode(m)} />
                          {t(`modes.${m}`)}
                        </label>
                      ))}
                    </div>
                  </fieldset>
                  {cashBlocked && <Alert tone="warn">{t('form.cashBlocked')}</Alert>}
                  {mode !== 'CASH' && (
                    <>
                      <Field label={t('form.reference')} htmlFor="pay-reference" hint={t('form.referenceHint')} error={fieldError(take.state, 'reference')}>
                        <Input id="pay-reference" name="reference" autoComplete="off" required minLength={6} maxLength={40} />
                      </Field>
                      <ProofField loanId={loanId} />
                      {banks.length > 1 && (
                        <Field label={t('form.bankAccount')} htmlFor="pay-bank" error={fieldError(take.state, 'receivingAccountId')}>
                          <Select id="pay-bank" name="receivingAccountId" required defaultValue="">
                            <option value="" disabled>{t('form.chooseBank')}</option>
                            {banks.map((b) => <option key={b.id} value={b.id}>{b.label}</option>)}
                          </Select>
                        </Field>
                      )}
                    </>
                  )}
                  {take.state.status === 'error' && <Alert tone="danger">{take.state.message}</Alert>}
                  {/* Final review P-M7: no Confirm while cash at or above the limit is chosen (the service refuses it too). */}
                  {q.excessPaise !== '0' && !choice
                    ? <p className="text-sm text-muted">{t('form.excessAgain')}</p>
                    : !cashBlocked && <SubmitButton pending={take.pending}>{t('form.confirm')}</SubmitButton>}
                </form>
              )}
            </>
          )}
        </section>
      )}
    </div>
  );
}

/**
 * H (track A For H): the optional proof of a UPI / bank payment — uploaded when chosen (POST /payments/proof), its
 * document id posted with the payment (only its uploader may attach it; the service checks).
 */
export function ProofField({ loanId, inputId = 'pay-proof' }: { loanId: string; inputId?: string }) {
  const t = useTranslations('payments');
  const [state, setState] = useState<{ kind: 'idle' | 'uploading' } | { kind: 'saved'; documentId: string } | { kind: 'error'; message: string }>({ kind: 'idle' });
  const onChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setState({ kind: 'uploading' });
    const body = new FormData();
    body.set('file', file, file.name);
    body.set('loanId', loanId);
    body.set(IDEMPOTENCY_FIELD, newIdempotencyKey());
    try {
      const res = await fetch('/payments/proof', { method: 'POST', body, credentials: 'same-origin' });
      const j = (await res.json().catch(() => null)) as { ok?: boolean; documentId?: string; message?: string } | null;
      setState(res.ok && j?.ok && j.documentId ? { kind: 'saved', documentId: j.documentId } : { kind: 'error', message: j?.message ?? t('form.proofFailed') });
    } catch {
      setState({ kind: 'error', message: t('form.proofFailed') });
    }
  };
  return (
    <div className="space-y-1">
      {/* Final review P-M14: the hint and the error are described on the file input itself (Field's only child). */}
      <Field label={t('form.proof')} htmlFor={inputId} hint={t('form.proofHint')} error={state.kind === 'error' ? state.message : undefined}>
        <input id={inputId} type="file" accept="image/jpeg,image/png,image/webp,application/pdf" onChange={onChange} disabled={state.kind === 'uploading'}
          className="block min-h-11 text-sm" />
      </Field>
      {state.kind === 'uploading' && <p className="text-xs text-muted" role="status">{t('form.proofUploading')}</p>}
      {state.kind === 'saved' && (
        <>
          <input type="hidden" name="proofDocumentId" value={state.documentId} />
          <p className="text-xs text-ok" role="status">{t('form.proofSaved')}</p>
        </>
      )}
    </div>
  );
}
