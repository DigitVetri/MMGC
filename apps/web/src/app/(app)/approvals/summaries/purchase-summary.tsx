// Owner: 3b track D. The Approvals panel's one-screen summary of GOLD_PURCHASE (PDF §7.1): the seller, the jewels and
// weights, the rate, each deduction, the loan netted and the net to pay; who photographed and who confirmed the consent.
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { formatGrams, goldPurchaseRequestDataSchema } from '@mmgc/domain';
import { getPurchaseDetail } from '@mmgc/lending';
import type { Actor } from '@mmgc/platform';
import { getDb } from '@/server/db';
import { QuoteFigures } from '../../purchases/quote-card';

export async function PurchaseSummary({ requestId: _requestId, type: _type, data, actor }: { requestId: string; type: string; data: unknown; actor: Actor }) {
  const t = await getTranslations('purchase');
  const d = goldPurchaseRequestDataSchema.safeParse(data);
  const p = d.success ? await getPurchaseDetail(getDb(), actor, d.data.purchaseId).catch(() => null) : null;
  if (!p) return <p className="text-sm text-muted">{t('summary.notFound')}</p>;
  return (
    <section aria-label={t('summary.title', { ref: p.ref })} className="space-y-3">
      <h3 className="font-semibold text-ink">{t('summary.title', { ref: p.ref })}</h3>
      <p className="text-sm">
        {t('summary.seller')}: <span className="text-ink">{p.customer.name}</span> <span className="tabular-nums text-muted">{p.customer.cid}</span>
        {' · '}{t(`source.${p.source}`)}{p.loan ? ` · ${t('detail.loan', { subHead: p.loan.subHead })}` : ''}
      </p>
      <ul className="space-y-1 text-sm">
        {p.jewels.map((j) => (
          <li key={j.lineNo} className="tabular-nums">{j.lineNo}. {j.description} — {formatGrams(j.netMg)} net, {j.purityPpt}</li>
        ))}
      </ul>
      <QuoteFigures quote={p.quote} />
      <p className="text-sm text-muted">{t('summary.consentBy', { uploader: p.consentUploadedByName ?? '—', confirmer: p.consentConfirmedByName ?? '—' })}</p>
      <Link href={`/purchases/${p.id}`} className="inline-flex min-h-11 items-center text-sm text-accent underline sm:min-h-0">{t('detail.open')}</Link>
    </section>
  );
}
