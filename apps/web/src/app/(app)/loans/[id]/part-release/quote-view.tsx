'use client';
// Owner: 3b track C. The part-release quote: payment needed (split), the jewels kept, what the scheme allows on them,
// principal and LTV after, and the plain-English lines (explain every number).
import { useTranslations } from 'next-intl';
import { formatBps, formatGrams, formatINR } from '@mmgc/domain';
import { Alert, Money } from '@mmgc/ui';
import type { QuoteWire } from './quote-wire';

export function QuoteView({ quote, rateDateText }: { quote: QuoteWire; rateDateText: string }) {
  const t = useTranslations('partRelease.quote');
  const r = (p: string) => formatINR(BigInt(p), { paise: 'always' });
  if (!quote.ok) {
    return (
      <div className="space-y-2" data-testid="part-release-quote">
        <Alert tone="warn"><span className="font-medium">{t('refused')}.</span> {quote.explain.at(-1)}</Alert>
      </div>
    );
  }
  return (
    <div className="space-y-3" data-testid="part-release-quote" aria-live="polite">
      <div>
        <p className="text-sm text-muted">{t('required')}</p>
        <p className="text-2xl font-semibold tabular-nums"><Money paise={quote.requiredPaymentPaise} display="always" /></p>
        <p className="text-xs text-muted">{t('split', { interest: r(quote.split.interestPaise), penal: r(quote.split.penalPaise), principal: r(quote.split.principalPaise) })}</p>
      </div>
      <dl className="grid gap-2 text-sm sm:grid-cols-2">
        <div><dt className="text-muted">{t('kept')}</dt><dd className="tabular-nums">{t('keptValue', { net: formatGrams(quote.remainingNetMg), value: r(quote.remainingValuePaise) })}</dd></div>
        <div><dt className="text-muted">{t('allowed')}</dt><dd className="tabular-nums"><Money paise={quote.keptEligiblePaise} display="always" /></dd></div>
        <div><dt className="text-muted">{t('principalAfter')}</dt><dd className="tabular-nums"><Money paise={quote.principalAfterPaise} display="always" /></dd></div>
        <div><dt className="text-muted">{t('ltvAfter')}</dt><dd className="tabular-nums">{quote.ltvAfterBps === null ? '—' : formatBps(quote.ltvAfterBps)}</dd></div>
      </dl>
      <p className="text-xs text-muted">{t('rateDate', { date: rateDateText })}</p>
      <details className="text-sm">
        <summary className="min-h-11 cursor-pointer py-2 font-medium">{t('explain')}</summary>
        <ul className="list-disc space-y-1 pl-5 text-muted">{quote.explain.map((l) => <li key={l}>{l}</li>)}</ul>
      </details>
    </div>
  );
}
