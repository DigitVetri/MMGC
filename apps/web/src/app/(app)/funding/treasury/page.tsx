// Stage 7 · E: /funding/treasury — where the money is (every bank, cash and IPM account, from the ledger), what each
// source costs, money out in open takeovers, and what is available today after reserves, payouts waiting and earmarks.
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { formatINR } from '@mmgc/domain';
import { treasuryView } from '@mmgc/funding';
import { Alert, Badge, PageHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';

export const dynamic = 'force-dynamic';
const card = 'space-y-3 rounded-xl border border-line bg-surface p-4';

export default async function TreasuryPage() {
  const user = await requireUser({ permission: 'funding.treasury.view' });
  const t = await getTranslations('funding.treasury');
  const v = await treasuryView(getDb(), user.actor);
  const a = v.available;
  const row = (label: string, value: bigint, sign = '') => <div className="contents"><dt className="text-muted">{label}</dt><dd className="text-right tabular-nums">{sign}{formatINR(value)}</dd></div>;
  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <PageHeader title={t('title')} subtitle={t('subtitle')} />
      {!v.reservesSet && <Alert tone="warn">{t('reservesNotSet')} <Link className="underline" href="/admin/settings">{t('settings')}</Link></Alert>}
      <section className={card}>
        <h2 className="text-base font-semibold">{t('availableTitle')}</h2>
        {a ? (
          <dl className="grid max-w-md grid-cols-[1fr_auto] gap-x-6 gap-y-1 text-sm">
            {row(t('bank'), a.bankPaise)}{row(t('ipm'), a.ipmPaise)}{row(t('reserves'), a.reservesPaise, '− ')}{row(t('prepared'), a.preparedPayoutsPaise, '− ')}{row(t('earmarked'), a.earmarkedPaise, '− ')}
            <div className="contents font-semibold"><dt>{t('available')}</dt><dd className="text-right tabular-nums">{formatINR(a.availablePaise)}</dd></div>
          </dl>
        ) : <p className="text-sm text-muted">{t('reservesNotSet')}</p>}
        <p className="text-xs text-muted">{t('availableHint')}</p>
      </section>
      <section className={card}>
        <h2 className="text-base font-semibold">{t('sourcesTitle')}</h2>
        <ul className="space-y-1 text-sm">
          {v.sources.map((s) => <li key={s.key}>{t(`source_${s.key}`)}: {formatINR(s.amountPaise)} · {s.rateBpsPerYear === null ? t('costNotSet') : t('cost', { pct: (s.rateBpsPerYear / 100).toFixed(2) })}{s.key !== 'OWN_CAPITAL' && <> · {t('count', { n: s.count })}</>}</li>)}
          <li>{t('moneyAtRisk')}: {formatINR(v.moneyAtRiskPaise)}</li>
        </ul>
      </section>
      <section className={card}>
        <h2 className="text-base font-semibold">{t('accountsTitle')}</h2>
        <p className="text-sm">{t('totals', { bank: formatINR(v.totals.bankPaise), cash: formatINR(v.totals.cashPaise), ipm: formatINR(v.totals.ipmPaise) })}</p>
        <table className="w-full text-sm">
          <tbody className="divide-y divide-line">
            {v.accounts.map((x) => (
              <tr key={x.id}><td className="py-1">{x.name}</td><td className="py-1">{t(`kind_${x.kind}`)}{x.unavailable && <> <Badge tone="warn">{t('unavailable')}</Badge></>}</td><td className="py-1 text-right tabular-nums">{formatINR(x.balancePaise)}</td></tr>
            ))}
          </tbody>
        </table>
      </section>
    </div>
  );
}
