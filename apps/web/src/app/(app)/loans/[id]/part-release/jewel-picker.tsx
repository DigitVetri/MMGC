'use client';
// Owner: 3b track C. Phone-first jewel picker: tick the jewels to release; the payment needed is worked out on the
// server as they are ticked (PDF §7.4); then "Ask for approval" raises (or resends) LOAN_PART_RELEASE.
import { useEffect, useRef, useState, useTransition } from 'react';
import { useTranslations } from 'next-intl';
import { formatGrams, formatINR } from '@mmgc/domain';
import { Alert } from '@mmgc/ui';
import { ConfirmButton } from '@/components/confirm-button';
import { useFormAction } from '@/components/use-form-action';
import { IDLE, type ActionState } from '@/lib/action-state';
import { quotePartReleaseAction, requestPartReleaseAction } from './actions';
import { dayText } from './day-text';
import { QuoteView } from './quote-view';
import type { QuoteWire } from './quote-wire';

export interface PickerJewel { id: string; lineNo: number; description: string; category: string; grossMg: number; netMg: number; purityPpt: number }

export function JewelPicker({ loanId, jewels, initial, resubmit }: {
  loanId: string; jewels: PickerJewel[]; initial: string[]; resubmit: { requestId: string; version: number; ref: string } | null;
}) {
  const t = useTranslations('partRelease');
  const [picked, setPicked] = useState<string[]>(initial);
  const [quote, setQuote] = useState<QuoteWire | null>(null);
  const [quoteError, setQuoteError] = useState<string | null>(null);
  const [quoting, startQuote] = useTransition();
  const seq = useRef(0);
  useEffect(() => {
    if (picked.length === 0) { setQuote(null); setQuoteError(null); return; }
    const mine = ++seq.current;
    const fd = new FormData();
    fd.set('loanId', loanId);
    for (const id of picked) fd.append('jewelIds', id);
    startQuote(async () => {
      const s = await quotePartReleaseAction(IDLE as ActionState<QuoteWire>, fd);
      if (mine !== seq.current) return;
      if (s.status === 'ok' && s.data) { setQuote(s.data); setQuoteError(null); } else if (s.status === 'error') { setQuote(null); setQuoteError(s.message); }
    });
  }, [picked, loanId]);
  const { state, pending, onSubmit } = useFormAction(requestPartReleaseAction, IDLE as ActionState);
  const toggle = (id: string) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));
  if (jewels.length === 0) return <p className="text-sm text-muted">{t('pick.none')}</p>;
  if (state.status === 'ok') return <Alert tone="ok">{state.message}</Alert>;
  const ready = !!quote && quote.ok && !quoting;
  return (
    <form method="post" onSubmit={onSubmit} className="space-y-4" aria-label={t('pick.heading')}>
      <input type="hidden" name="loanId" value={loanId} />
      {resubmit && <><input type="hidden" name="requestId" value={resubmit.requestId} /><input type="hidden" name="expectedVersion" value={resubmit.version} /></>}
      {picked.map((id) => <input key={id} type="hidden" name="jewelIds" value={id} />)}
      {quote && <input type="hidden" name="expectedRequiredPaise" value={quote.requiredPaymentPaise} />}
      <fieldset className="space-y-2">
        <legend className="mb-1 text-sm font-semibold">{t('pick.heading')}</legend>
        <p className="text-xs text-muted">{t('pick.hint')}</p>
        <ul className="grid gap-2 sm:grid-cols-2">
          {jewels.map((j) => {
            const id = `pick-${j.id}`;
            const on = picked.includes(j.id);
            return (
              <li key={j.id}>
                <label htmlFor={id} className={`flex min-h-14 cursor-pointer items-start gap-3 rounded-lg border p-3 ${on ? 'border-navy bg-navy-soft' : 'border-line bg-surface'}`}>
                  <input id={id} type="checkbox" className="mt-1 size-5" checked={on} onChange={() => toggle(j.id)} />
                  <span>
                    <span className="block font-medium">{t('pick.jewel', { lineNo: j.lineNo, description: j.description })}</span>
                    <span className="block text-xs text-muted tabular-nums">{t('pick.weights', { net: formatGrams(j.netMg), gross: formatGrams(j.grossMg), purity: j.purityPpt })}</span>
                  </span>
                </label>
              </li>
            );
          })}
        </ul>
      </fieldset>
      <section aria-labelledby="pr-quote-h" className="space-y-2 rounded-lg border border-line p-3">
        <h2 id="pr-quote-h" className="text-sm font-semibold">{t('quote.heading')}</h2>
        {quoting && <p className="text-xs text-muted" role="status">{t('pick.updating')}</p>}
        {quoteError && <Alert tone="warn">{quoteError}</Alert>}
        {quote && <QuoteView quote={quote} rateDateText={dayText(quote.rateDate)} />}
      </section>
      {state.status === 'error' && <Alert tone="danger">{state.message}</Alert>}
      {ready && (
        <ConfirmButton
          variant="primary" pending={pending}
          label={resubmit ? t('request.resubmit') : t('request.submit')}
          confirmLabel={`${resubmit ? t('request.resubmit') : t('request.submit')} — ${formatINR(BigInt(quote.requiredPaymentPaise), { paise: 'always' })}`}
          cancelLabel={t('complete.cancel')}
        />
      )}
    </form>
  );
}
