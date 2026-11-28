// Owner: 3a track F. Server sections of a loan, shared by the list's side panel and the loan page.
import Link from 'next/link';
import type { ReactNode } from 'react';
import { getFormatter, getTranslations } from 'next-intl/server';
import { formatBps, formatGrams, formatINR, type SchemeConfigV2 } from '@mmgc/domain';
import type { LoanPageData } from '@mmgc/lending';
import { Alert, Badge, Card, CardBody, CardHeader, Money, buttonClass } from '@mmgc/ui';
import { goldLoanRequestHref, loanHref } from '@/lib/loan-links';
import { ExplainDrawer } from './[id]/explain-drawer';

const STATUS_TONE = { OPEN: 'ok', REVIEW: 'warn', CLOSED: 'neutral' } as const;
const fileBase = (loanId: string) => loanHref(loanId);

function Dl({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="grid gap-x-4 gap-y-2 text-sm sm:grid-cols-[minmax(10rem,auto)_1fr]">
      {rows.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="text-muted">{k}</dt>
          <dd className="text-ink tabular-nums">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Status, principal and the amount due; used at the top of the loan page and in the list panel. */
export async function LoanSummary({ page }: { page: LoanPageData }) {
  const t = await getTranslations('goldLoan');
  const tl = await getTranslations('loanTypes');
  const { loan } = page;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone={STATUS_TONE[loan.status]}>{t(`loanStatus.${loan.status}`)}</Badge>
        {loan.source === 'IMPORT' && <Badge>{t('list.imported')}</Badge>}
        {loan.goldLot?.frozen && <Badge tone="danger">{t('loan.frozen')}</Badge>}
      </div>
      <Dl rows={[
        [t('loan.customer'), <>{loan.customerName} · <Link href={`/customers/${encodeURIComponent(loan.customerCid)}`} className="text-accent underline">{loan.customerCid}</Link></>],
        [t('loan.concern'), `${loan.concernCode} · ${tl(loan.type)}`],
        [t('loan.branch'), page.branchName],
        [t('loan.loanDate'), loan.loanDate ?? '—'],
        [t('loan.principal'), <Money key="p" paise={loan.principalPaise} />],
        ...(page.request ? [[t('loan.request'), <Link key="r" href={goldLoanRequestHref(page.request.id)} className="text-accent underline">{page.request.ref}</Link>] as [string, ReactNode]] : []),
      ]} />
    </div>
  );
}

/** Amount due today (accrue), or why it cannot be shown. */
export async function AmountDue({ page }: { page: LoanPageData }) {
  const t = await getTranslations('goldLoan');
  const { accrual } = page;
  return (
    <Card>
      <CardHeader title={t('loan.dueTitle')} actions={accrual ? (
        <ExplainDrawer
          asOf={accrual.asOf}
          principalPaise={accrual.principalPaise.toString()}
          totalPaise={accrual.totalPaise.toString()}
          lines={accrual.breakdown.map((l) => ({
            kind: l.kind, from: l.from, to: l.to, days: l.days, basePaise: l.basePaise.toString(), rateBps: l.rateBps, basis: l.basis,
            months: l.months, amountPaise: l.amountPaise.toString(), formula: l.formula,
          }))}
        />
      ) : undefined} />
      <CardBody className="space-y-3">
        {accrual ? (
          <>
            <Dl rows={[
              [t('loan.principal'), <Money key="p" paise={accrual.principalPaise} />],
              [t('loan.interest'), <Money key="i" paise={accrual.interestPaise} />],
              [t('loan.penal'), <Money key="n" paise={accrual.penalPaise} />],
              ...(accrual.roundingAdjustmentPaise !== 0n ? [[t('loan.rounding'), <Money key="r" paise={accrual.roundingAdjustmentPaise} />] as [string, ReactNode]] : []),
              [t('loan.totalDue'), <Money key="t" paise={accrual.totalPaise} className="text-lg font-semibold" />],
            ]} />
            <p className="text-xs text-muted">{t('loan.asOf', { date: accrual.asOf })}</p>
          </>
        ) : page.accrualProblem ? (
          <Alert tone="warn">{t(`loan.problems.${page.accrualProblem}`, { ref: page.accrualRef ?? '' })}</Alert>
        ) : page.importedBalance ? (
          <>
            <Dl rows={[
              [t('loan.principal'), <Money key="p" paise={page.importedBalance.principalPaise} />],
              [t('loan.interest'), <Money key="i" paise={page.importedBalance.interestPaise} />],
              [t('loan.totalDue'), <Money key="t" paise={page.importedBalance.totalPaise} className="font-semibold" />],
            ]} />
            <p className="text-xs text-muted">{t('loan.importedAsOf', { date: page.importedBalance.asOf ?? '—' })}</p>
          </>
        ) : (
          <p className="text-sm text-muted">{t('loan.noScheme')}</p>
        )}
        {page.schemeAssumed.length > 0 && <Alert tone="warn">{t('loan.assumed', { count: page.schemeAssumed.length })}</Alert>}
      </CardBody>
    </Card>
  );
}

/** The pinned scheme version's rules in plain words. */
export async function SchemeRules({ page }: { page: LoanPageData }) {
  const t = await getTranslations('goldLoan');
  const s = page.loan.scheme;
  if (!s) {
    return (
      <Card>
        <CardHeader title={t('loan.schemeTitle')} />
        <CardBody>
          <p className="text-sm text-muted">{t('loan.noScheme')}</p>
          {page.roiBpsPerMonth !== null && <p className="mt-1 text-sm text-ink">{t('loan.legacyRate', { rate: formatBps(page.roiBpsPerMonth) })}</p>}
        </CardBody>
      </Card>
    );
  }
  return (
    <Card>
      <CardHeader title={t('loan.schemeTitle')} />
      <CardBody className="space-y-3">
        <p className="font-medium text-ink">{s.name} <span className="text-sm text-muted">({s.code} · {t('choice.version', { version: s.version })})</span></p>
        <Dl rows={schemeRuleRows(s.config, t)} />
      </CardBody>
    </Card>
  );
}

type T = Awaited<ReturnType<typeof getTranslations<'goldLoan'>>>;
export function schemeRuleRows(c: SchemeConfigV2, t: T): [string, string][] {
  const v = (x: string | null) => (x === null ? t('rules.none') : t(`ruleValues.${x}`));
  const money = (p: string | null) => (p === null ? t('rules.noLimit') : formatINR(BigInt(p)));
  const due = c.interestDueCycle.kind === 'DAYS' ? t('rules.everyDays', { days: c.interestDueCycle.days }) : v(c.interestDueCycle.kind);
  const rows: [string, string][] = [
    [t('rules.rate'), t(c.interestBasis === 'MONTHLY_RATE' ? 'choice.ratePerMonth' : 'choice.ratePerYear', { rate: formatBps(c.rateBps) })],
    [t('rules.toDaily'), v(c.interestBasis === 'MONTHLY_RATE' ? c.monthlyToDaily : c.annualToDaily)],
    [t('rules.monthCounting'), v(c.monthCounting)],
    [t('rules.partMonth'), c.partMonthAsFull ? t('rules.partMonthOn', { days: c.partMonthAsFull.thresholdDays }) : t('rules.off')],
    [t('rules.minimumDays'), t('rules.days', { days: c.minimumDays })],
    [t('rules.graceDays'), t('rules.days', { days: c.graceDays })],
    [t('rules.penal'), c.penalRateBps === 0 ? t('rules.noPenal') : t('rules.penalRate', { rate: formatBps(c.penalRateBps), basis: v(c.penalBasis), start: v(c.penalStart), from: v(c.penalFrom) })],
    [t('rules.dueCycle'), due],
    [t('rules.rounding'), [v(c.roundingMode), c.roundingTieBreak ? v(c.roundingTieBreak) : null, v(c.roundingApplies)].filter(Boolean).join(' · ')],
    [t('rules.allocation'), c.allocationOrder.map((b) => v(b)).join(' → ')],
    [t('rules.perGram'), Object.entries(c.loanPerGramPaise).map(([p, a]) => `${p}: ${formatINR(BigInt(a))}`).join(', ')],
    [t('rules.maxLtv'), c.maxLtvBps === null ? t('rules.none') : formatBps(c.maxLtvBps)],
    [t('rules.tenure'), t(c.tenure.unit === 'MONTHS' ? 'choice.tenureMonths' : 'choice.tenureDays', { count: c.tenure.count })],
    [t('rules.amounts'), `${money(c.minAmountPaise)} – ${money(c.maxAmountPaise)}`],
  ];
  return rows;
}

/** The gold lot with its jewels and photos. */
export async function GoldLot({ page }: { page: LoanPageData }) {
  const t = await getTranslations('goldLoan');
  const lot = page.loan.goldLot;
  const base = fileBase(page.loan.id);
  return (
    <Card>
      <CardHeader title={t('loan.goldTitle')} />
      <CardBody className="space-y-4">
        {!lot ? (
          <p className="text-sm text-muted">{t('loan.noLot')}</p>
        ) : (
          <>
            <Dl rows={[
              [t('loan.lotNo'), lot.lotNo],
              [t('loan.lotStatus'), t(`lotStatus.${lot.status}`)],
              [t('loan.lotLocation'), t(`lotLocation.${lot.location}`)],
              [t('loan.referenceNet'), formatGrams(lot.referenceNetMg)],
            ]} />
            {lot.frozen && <Alert tone="danger">{t('loan.frozenBody')}</Alert>}
            {page.lotReferencePhotoCount > 0 && (
              <div>
                <h3 className="mb-2 text-sm font-medium text-ink">{t('loan.lotPhotos')}</h3>
                <ul className="flex flex-wrap gap-2">
                  {Array.from({ length: page.lotReferencePhotoCount }, (_, i) => (
                    <li key={i}>
                      <a href={`${base}/lot-photos/${i + 1}`} target="_blank" rel="noopener" className="block">
                        <img src={`${base}/lot-photos/${i + 1}`} alt={t('loan.lotPhotoAlt', { lot: lot.lotNo, n: i + 1 })} className="size-24 rounded-lg border border-line object-cover" loading="lazy" />
                      </a>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <div>
              <h3 className="mb-2 text-sm font-medium text-ink">{t('loan.jewels', { count: page.jewels.length })}</h3>
              <ul className="space-y-2">
                {page.jewels.map((j) => (
                  <li key={j.id} className="rounded-lg border border-line p-3">
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <p className="font-medium text-ink"><span className="tabular-nums">{j.lineNo}.</span> {j.description} <span className="text-sm text-muted">({j.category})</span></p>
                      {j.releasedAt && <Badge>{t('loan.released')}</Badge>}
                    </div>
                    <p className="text-sm tabular-nums text-muted">
                      {t('loan.jewelWeights', { gross: formatGrams(j.grossMg), stone: formatGrams(j.stoneMg), net: formatGrams(j.netMg) })}
                    </p>
                    <p className="text-sm tabular-nums text-muted">
                      {t('loan.jewelPurity', { purity: j.purityPpt, tested: j.testedPurityPpt, method: t(`testMethod.${j.testMethod}`) })}
                      {j.huid && <> · {t('loan.huid', { huid: j.huid })}</>}
                    </p>
                    {j.photoCount > 0 && (
                      <ul className="mt-2 flex flex-wrap gap-2">
                        {Array.from({ length: j.photoCount }, (_, i) => (
                          <li key={i}>
                            <a href={`${base}/jewels/${j.id}/photos/${i + 1}`} target="_blank" rel="noopener" className="block">
                              <img src={`${base}/jewels/${j.id}/photos/${i + 1}`} alt={t('loan.jewelPhotoAlt', { line: j.lineNo, n: i + 1 })} className="size-20 rounded-lg border border-line object-cover" loading="lazy" />
                            </a>
                          </li>
                        ))}
                      </ul>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          </>
        )}
      </CardBody>
    </Card>
  );
}

export async function LoanEvents({ page }: { page: LoanPageData }) {
  const t = await getTranslations('goldLoan');
  const format = await getFormatter();
  return (
    <Card>
      <CardHeader title={t('loan.eventsTitle')} />
      {page.events.length === 0 ? (
        <CardBody><p className="text-sm text-muted">{t('loan.noEvents')}</p></CardBody>
      ) : (
        <ol className="divide-y divide-line">
          {page.events.map((e) => (
            <li key={e.seq} className="flex flex-wrap items-baseline justify-between gap-2 px-4 py-2 text-sm">
              <div>
                <p className="font-medium text-ink">{t(`eventKinds.${e.kind}`)}</p>
                <p className="text-muted">{e.eventDate} · {e.createdByName ?? t('status.system')} · {format.dateTime(e.createdAt, { dateStyle: 'medium', timeStyle: 'short' })}</p>
              </div>
              <div className="text-right tabular-nums">
                {e.principalPaise !== 0n && <p className="text-ink">{t('loan.eventPrincipal', { amount: formatINR(e.principalPaise) })}</p>}
                {e.interestPaise !== 0n && <p className="text-muted">{t('loan.eventInterest', { amount: formatINR(e.interestPaise) })}</p>}
              </div>
            </li>
          ))}
        </ol>
      )}
    </Card>
  );
}

export async function LoanDocuments({ page }: { page: LoanPageData }) {
  const t = await getTranslations('goldLoan');
  const format = await getFormatter();
  const base = fileBase(page.loan.id);
  const gen = new Map(page.generated.map((g) => [g.documentId, g]));
  return (
    <Card>
      <CardHeader title={t('loan.documentsTitle')} />
      {page.loan.documents.length === 0 ? (
        <CardBody><p className="text-sm text-muted">{t('loan.noDocuments')}</p></CardBody>
      ) : (
        <ul className="divide-y divide-line">
          {page.loan.documents.map((d) => {
            const g = gen.get(d.id);
            return (
              <li key={d.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2">
                <div>
                  <p className="flex flex-wrap items-center gap-2 font-medium text-ink">
                    {t.has(`documentTypes.${d.type}`) ? t(`documentTypes.${d.type}`) : d.type}
                    {g?.isDraft && <Badge tone="warn">{t('loan.draftDocument')}</Badge>}
                  </p>
                  <p className="text-sm text-muted">{format.dateTime(d.uploadedAt, { dateStyle: 'medium', timeStyle: 'short' })}</p>
                </div>
                <a href={`${base}/documents/${d.id}`} className={buttonClass('secondary', 'sm')} aria-label={t('loan.downloadNamed', { name: t.has(`documentTypes.${d.type}`) ? t(`documentTypes.${d.type}`) : d.type })}>
                  {t('loan.download')}
                </a>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}
