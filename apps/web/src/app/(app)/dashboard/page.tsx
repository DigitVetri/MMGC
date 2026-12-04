// Stage 6 · A. /dashboard (MD, OH) — the loan book from the ledger, loans by risk band, money at risk (Stage 5), approvals
// past their deadline, today's gold rates, and the gold-fall test (PDF §9.1; any %, DV 6.025). Every figure links to its list.
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { formatBps, formatINR, parsePercentToBps, todayIST } from '@mmgc/domain';
import { listBandLoans, loanBook, runStressTest, stuckCases } from '@mmgc/collection';
import { currentGoldRates } from '@mmgc/lending';
import { can, getSetting } from '@mmgc/platform';
import { moneyAtRiskTile } from '@mmgc/takeovers';
import { loanProfits, pledgesDueTile, treasuryView } from '@mmgc/funding';
import { Button, Card, CardBody, CardHeader, Field, Input, PageHeader } from '@mmgc/ui';
import { BandBadge } from '@/components/risk/band-badge';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';

export const dynamic = 'force-dynamic';

/** The fall entered as a percent (0.01–90 %); anything else = no test run. */
function fallOf(raw: string | undefined): number | null {
  if (!raw) return null;
  try {
    const bps = parsePercentToBps(raw);
    return bps > 0 && bps <= 9000 ? bps : null;
  } catch {
    return null;
  }
}

export default async function Page({ searchParams }: { searchParams: Promise<{ fall?: string }> }) {
  const user = await requireUser({ permission: 'dashboard.view' });
  const t = await getTranslations('dashboard');
  const tw = await getTranslations('workflow.requestTypes');
  const db = getDb();
  const { fall: fallRaw } = await searchParams;
  const fallBps = fallOf(fallRaw);
  const canStress = can(user.actor, 'risk.stressTest');
  const [book, bands, stuck, rates, purities, mar, stress, pdue, treasury, profit] = await Promise.all([
    loanBook(db, user.actor),
    can(user.actor, 'risk.view') ? listBandLoans(db, user.actor) : null,
    stuckCases(db, user.actor),
    currentGoldRates(db, todayIST()),
    getSetting(db, 'gold.purities'),
    can(user.actor, 'moneyAtRisk.view') ? moneyAtRiskTile(db, user.actor) : null,
    canStress && fallBps !== null ? runStressTest(db, user.actor, { fallBps }) : null,
    can(user.actor, 'pledges.view') ? pledgesDueTile(db, user.actor) : null,
    can(user.actor, 'funding.treasury.view') ? treasuryView(db, user.actor) : null,
    can(user.actor, 'profit.view') ? loanProfits(db, user.actor) : null,
  ]);
  const totalBook = book.reduce((a, r) => a + r.principalPaise, 0n);
  const labelFor = (ppt: number) => purities.find((p) => p.ppt === ppt)?.label ?? String(ppt);
  const stale = rates.filter((r) => r.rateDate !== todayIST());
  const labels = bands?.bands?.labels ?? null;

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <PageHeader title={t('title')} subtitle={t('subtitle')} />

      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        <Card>
          <CardHeader title={t('book.title')} />
          <CardBody className="space-y-2">
            <p className="text-2xl font-semibold tabular-nums">{formatINR(totalBook)}</p>
            <ul className="space-y-1 text-sm">
              {book.map((r) => (
                <li key={`${r.concern}-${r.loanType}`} className="flex justify-between gap-2">
                  <span>{t('book.row', { concern: r.concern, type: r.loanType, count: r.loans })}</span>
                  <span className="tabular-nums">{formatINR(r.principalPaise)}</span>
                </li>
              ))}
            </ul>
            {book.length === 0 && <p className="text-sm text-muted">{t('book.empty')}</p>}
          </CardBody>
        </Card>

        {bands && (
          <Card>
            <CardHeader title={t('bands.title')} />
            <CardBody className="space-y-2">
              {labels ? (
                <ul className="space-y-1 text-sm">
                  {labels.map((label, i) => (
                    <li key={i}>
                      <Link href={`/risk/bands?band=${i}`} className="flex min-h-9 items-center justify-between gap-2 hover:underline">
                        <BandBadge band={i} labels={labels} /><span className="tabular-nums">{bands.counts[i] ?? 0}</span>
                      </Link>
                    </li>
                  ))}
                </ul>
              ) : <p className="text-sm text-muted">{t('bands.notSet')}</p>}
              {bands.valueUnknown > 0 && <Link href="/risk/bands?unknown=1" className="text-sm text-warn-ink underline">{t('bands.valueUnknown', { count: bands.valueUnknown })}</Link>}
            </CardBody>
          </Card>
        )}

        {mar && (
          <Card>
            <CardHeader title={t('moneyAtRisk.title')} />
            <CardBody className="space-y-1">
              <Link href="/takeovers/money-at-risk" className="text-2xl font-semibold tabular-nums hover:underline">{formatINR(mar.totalPaise)}</Link>
              <p className="text-sm text-muted">{t('moneyAtRisk.count', { count: mar.count })}</p>
            </CardBody>
          </Card>
        )}

        {treasury && (
          <Card>
            <CardHeader title={t('treasury.title')} />
            <CardBody className="space-y-1 text-sm">
              {treasury.available ? (
                <>
                  <Link href="/funding/treasury" className="text-2xl font-semibold tabular-nums hover:underline">{formatINR(treasury.available.availablePaise)}</Link>
                  <p className="text-muted">{t('treasury.line', { bank: formatINR(treasury.totals.bankPaise), cash: formatINR(treasury.totals.cashPaise), set: formatINR(treasury.available.earmarkedPaise) })}</p>
                </>
              ) : <p className="text-muted">{t('treasury.off')} <Link className="underline" href="/funding/treasury">{t('treasury.open')}</Link></p>}
            </CardBody>
          </Card>
        )}
        {profit && profit.rows.length > 0 && (
          <Card>
            <CardHeader title={t('profit.title')} />
            <CardBody className="space-y-1 text-sm">
              <Link href="/profit" className="text-2xl font-semibold tabular-nums hover:underline">{formatINR(profit.rows.reduce((a, r) => a + r.knownPaise, 0n))}</Link>
              <p className="text-muted">{t('profit.line', { count: profit.rows.length, negative: profit.rows.filter((r) => r.knownPaise < 0n).length })}</p>
              {profit.rows.some((r) => r.contributionPaise === null) && <p className="text-warn-ink">{t('profit.incomplete', { count: profit.rows.filter((r) => r.contributionPaise === null).length })}</p>}
            </CardBody>
          </Card>
        )}
        {pdue && pdue.count > 0 && (
          <Card>
            <CardHeader title={t('pledgesDue.title')} />
            <CardBody className="space-y-1 text-sm">
              <Link href="/funding/pledges" className="text-2xl font-semibold tabular-nums hover:underline">{formatINR(pdue.borrowedPaise)}</Link>
              <p className="text-muted">{t('pledgesDue.line', { count: pdue.count, interest: formatINR(pdue.interestOwedPaise) })}</p>
              {pdue.overdue.count > 0 && <p className="text-danger">{t('pledgesDue.overdue', { count: pdue.overdue.count, amount: formatINR(pdue.overdue.paise) })}</p>}
              <p>{t('pledgesDue.within7', { count: pdue.within7.count, amount: formatINR(pdue.within7.paise) })}</p>
              <p>{t('pledgesDue.within30', { count: pdue.within30.count, amount: formatINR(pdue.within30.paise) })}</p>
              {pdue.next.length > 0 && (
                <ul className="space-y-0.5 pt-1">
                  {pdue.next.map((n) => <li key={n.id} className="flex justify-between gap-2"><Link className="hover:underline" href={`/funding/pledges/${n.id}`}>{n.ref}</Link><span className="tabular-nums text-muted">{n.dueDate} · {formatINR(n.principalPaise)}</span></li>)}
                </ul>
              )}
            </CardBody>
          </Card>
        )}

        <Card>
          <CardHeader title={t('rates.title')} />
          <CardBody className="space-y-1 text-sm">
            {rates.length === 0 ? <p className="text-muted">{t('rates.none')}</p> : rates.map((r) => (
              <p key={r.id} className="flex justify-between gap-2"><span>{labelFor(r.purity)}</span><span className="tabular-nums">{formatINR(r.ratePaisePerGram)}</span></p>
            ))}
            {stale.length > 0 && <p className="text-warn-ink">{t('rates.stale', { date: stale[0]!.rateDate })}</p>}
          </CardBody>
        </Card>

        <Card>
          <CardHeader title={t('stuck.title')} />
          <CardBody className="space-y-1 text-sm">
            {stuck.length === 0 ? <p className="text-muted">{t('stuck.none')}</p> : stuck.map((s) => (
              <Link key={s.type} href="/approvals" className="flex justify-between gap-2 hover:underline">
                <span>{tw.has(s.type) ? tw(s.type) : s.type}</span><span className="tabular-nums">{s.count}</span>
              </Link>
            ))}
          </CardBody>
        </Card>
      </div>

      {canStress && (
        <Card>
          <CardHeader title={t('stress.title')} />
          <CardBody className="space-y-4">
            <p className="text-sm text-muted">{t('stress.desc')}</p>
            <form method="get" className="flex flex-wrap items-end gap-3">
              <Field label={t('stress.fall')} htmlFor="fall"><Input id="fall" name="fall" inputMode="decimal" defaultValue={fallRaw ?? ''} className="w-32" /></Field>
              <Button type="submit">{t('stress.run')}</Button>
            </form>
            {fallRaw !== undefined && fallBps === null && <p className="text-sm text-danger">{t('stress.invalid')}</p>}
            {stress && (
              stress.bands ? (
                <div className="space-y-4">
                  <table className="w-full max-w-xl text-sm">
                    <caption className="sr-only">{t('stress.caption', { fall: formatBps(stress.fallBps) })}</caption>
                    <thead><tr className="border-b border-line text-left text-muted">
                      <th scope="col" className="py-2 pr-3 font-medium">{t('stress.band')}</th>
                      <th scope="col" className="py-2 pr-3 text-right font-medium">{t('stress.now')}</th>
                      <th scope="col" className="py-2 text-right font-medium">{t('stress.after', { fall: formatBps(stress.fallBps) })}</th>
                    </tr></thead>
                    <tbody className="divide-y divide-line">
                      {stress.bands.labels.map((_, i) => (
                        <tr key={i}>
                          <td className="py-2 pr-3"><BandBadge band={i} labels={stress.bands!.labels} /></td>
                          <td className="py-2 pr-3 text-right tabular-nums">{stress.now[i] ?? 0}</td>
                          <td className="py-2 text-right tabular-nums">{stress.after[i] ?? 0}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <div>
                    <h3 className="text-sm font-semibold">{t('stress.toTop', { count: stress.toTop.length, band: stress.bands.labels.at(-1) ?? '' })}</h3>
                    <ul className="mt-2 divide-y divide-line text-sm">
                      {stress.toTop.map((l) => (
                        <li key={l.loanId}>
                          <Link href={`/loans/${l.loanId}`} className="grid min-h-11 grid-cols-[8rem_1fr_auto] items-center gap-2 hover:bg-sunken">
                            <span className="font-mono">{l.loanNo}</span><span>{l.customerName}</span>
                            <span className="tabular-nums">{formatBps(l.ltvBps)} → {formatBps(l.stressedLtvBps)}</span>
                          </Link>
                        </li>
                      ))}
                    </ul>
                  </div>
                  <p className="text-xs text-muted">{t('stress.pledgesLater')}</p>
                </div>
              ) : <p className="text-sm text-muted">{t('bands.notSet')}</p>
            )}
          </CardBody>
        </Card>
      )}
    </div>
  );
}
