// Stage 7 · G: the funding panel on an approval in the funding check's scope (takeovers always; others per
// funding.checkScope) — what is available today for it before deciding (PDF §11.2).
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { formatINR } from '@mmgc/domain';
import { fundingCheckCovers, moneyAvailable } from '@mmgc/workflow';
import { getDb } from '@/server/db';

export async function FundingPanel({ r: req }: { r: { id: string; type: string; branchId: string; amountPaise: string | bigint | null; status: string } }) {
  if (req.status !== 'PENDING' || req.amountPaise === null) return null;
  const r = { ...req, amountPaise: BigInt(req.amountPaise) };
  const db = getDb();
  if (!(await fundingCheckCovers(db, r.type, r.amountPaise))) return null;
  const t = await getTranslations('funding.panel');
  const a = await moneyAvailable(db, r.branchId, r.id);
  const short = a ? r.amountPaise - (a.availablePaise < 0n ? 0n : a.availablePaise) : 0n;
  return (
    <section className={`space-y-1 rounded-lg border p-3 text-sm ${a && short > 0n ? 'border-danger' : 'border-line'}`} aria-label={t('title')}>
      <h3 className="font-semibold">{t('title')}</h3>
      {!a ? <p className="text-muted">{t('off')}</p> : (
        <>
          <p>{t('line', { amount: formatINR(r.amountPaise), available: formatINR(a.availablePaise < 0n ? 0n : a.availablePaise) })}</p>
          <p className={short > 0n ? 'font-semibold text-danger' : 'text-muted'}>{short > 0n ? t('short', { short: formatINR(short) }) : t('ok')}</p>
        </>
      )}
      <Link className="underline" href="/funding/treasury">{t('treasury')}</Link>
    </section>
  );
}
