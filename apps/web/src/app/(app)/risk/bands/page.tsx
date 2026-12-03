// Stage 6 · A. /risk/bands — every live gold loan by risk band from its latest revaluation (PDF §9.1): counts per band,
// one band, the loans whose gold value is unknown, or those whose band changed in the last day (DV 6.022).
import Link from 'next/link';
import { getFormatter, getTranslations } from 'next-intl/server';
import { formatBps, formatINR } from '@mmgc/domain';
import { listBandLoans } from '@mmgc/collection';
import { Alert, Card, CardBody, CardHeader, PageHeader } from '@mmgc/ui';
import { BandBadge } from '@/components/risk/band-badge';
import { RevalueButton } from './revalue-button';
import { can } from '@mmgc/platform';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';

export const dynamic = 'force-dynamic';

const chip = 'inline-flex min-h-11 items-center rounded-lg border border-line px-3 text-sm';

export default async function Page({ searchParams }: { searchParams: Promise<{ band?: string; unknown?: string; changed?: string }> }) {
  const user = await requireUser({ permission: 'risk.view' });
  const t = await getTranslations('risk');
  const format = await getFormatter();
  const sp = await searchParams;
  const band = sp.band !== undefined && /^[0-4]$/.test(sp.band) ? Number(sp.band) : null;
  const valueUnknown = sp.unknown === '1';
  const changed = sp.changed === '1';
  const data = await listBandLoans(getDb(), user.actor, { band, valueUnknown, changed });
  const all = band === null && !valueUnknown && !changed;
  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <PageHeader title={t('bands.title')} subtitle={t('bands.subtitle')} actions={can(user.actor, 'risk.revalue') ? <RevalueButton /> : undefined} />
      {data.settingsMissing.length > 0 && (
        <Alert tone="warn">
          {t('bands.settingsMissing', { names: data.settingsMissing.map((k) => t(`settingNames.${k.replace('.', '_')}`)).join(', ') })}{' '}
          {user.actor.roles.includes('MD') && <Link href="/admin/settings#risk" className="underline">{t('bands.openSettings')}</Link>}
        </Alert>
      )}
      <nav className="flex flex-wrap gap-2" aria-label={t('bands.filters')}>
        <Link href="/risk/bands" className={chip} aria-current={all ? 'page' : undefined}>{t('bands.all')}</Link>
        {data.bands?.labels.map((label, i) => (
          <Link key={i} href={`/risk/bands?band=${i}`} className={chip} aria-current={band === i ? 'page' : undefined}>
            {label}: {data.counts[i] ?? 0}
          </Link>
        ))}
        <Link href="/risk/bands?changed=1" className={chip} aria-current={changed ? 'page' : undefined}>{t('bands.changed')}</Link>
        <Link href="/risk/bands?unknown=1" className={chip} aria-current={valueUnknown ? 'page' : undefined}>{t('bands.valueUnknown', { count: data.valueUnknown })}</Link>
      </nav>
      <Card>
        <CardHeader title={t('bands.listTitle', { count: data.rows.length })} />
        <CardBody>
          {data.rows.length === 0 ? <p className="text-sm text-muted">{t('bands.empty')}</p> : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-line text-left text-muted">
                    <th scope="col" className="py-2 pr-3 font-medium">{t('cols.loan')}</th>
                    <th scope="col" className="py-2 pr-3 font-medium">{t('cols.customer')}</th>
                    <th scope="col" className="py-2 pr-3 text-right font-medium">{t('cols.value')}</th>
                    <th scope="col" className="py-2 pr-3 text-right font-medium">{t('cols.owed')}</th>
                    <th scope="col" className="py-2 pr-3 text-right font-medium">{t('cols.ltv')}</th>
                    <th scope="col" className="py-2 pr-3 font-medium">{t('cols.band')}</th>
                    <th scope="col" className="py-2 font-medium">{t('cols.revalued')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {data.rows.map((r) => (
                    <tr key={r.loanId}>
                      <td className="py-2 pr-3"><Link href={`/loans/${r.loanId}`} className="font-mono underline-offset-2 hover:underline">{r.loanNo}</Link></td>
                      <td className="py-2 pr-3"><Link href={`/customers/${r.customerId}`} className="hover:underline">{r.customerName}</Link></td>
                      <td className="py-2 pr-3 text-right tabular-nums">{r.valuePaise === null ? t('unknown') : formatINR(r.valuePaise)}</td>
                      <td className="py-2 pr-3 text-right tabular-nums">{formatINR(r.owedPaise)}</td>
                      <td className="py-2 pr-3 text-right tabular-nums">{r.ltvBps === null ? '—' : formatBps(r.ltvBps)}</td>
                      <td className="py-2 pr-3"><BandBadge band={r.band} labels={data.bands?.labels ?? null} /></td>
                      <td className="py-2 text-muted">{format.relativeTime(r.revaluedAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardBody>
      </Card>
    </div>
  );
}
