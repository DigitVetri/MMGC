// Owner: 3a track F. Server sections of a loan, shared by the list's side panel and the loan page.
import Link from 'next/link';
import type { ReactNode } from 'react';
import { getFormatter, getTranslations } from 'next-intl/server';
import { formatBps, formatGrams, formatINR, isRestrictedDocumentType, type DocumentType } from '@mmgc/domain';
import { documentsHref } from '@mmgc/kyc';
import type { LoanPageData } from '@mmgc/lending';
import { getSetting } from '@mmgc/platform';
import { getDb } from '@/server/db';
import { documentFileUrl } from '@/server/documents';
import { Alert, Badge, Card, CardBody, CardHeader, Money, buttonClass } from '@mmgc/ui';
import { goldLoanRequestHref, loanHref } from '@/lib/loan-links';
import { toAccrualWire } from '@/lib/accrual-wire';
import { ExplainDrawer } from './[id]/explain-drawer';
import { GenerateDocumentsForm } from './[id]/generate-documents';
import { schemeRuleRows, type GoldLoanT } from './scheme-rule-rows';
import { importedSheetEntries, type ImportedSheetEntry } from './imported-sheet';

const STATUS_TONE = { OPEN: 'ok', REVIEW: 'warn', CLOSED: 'neutral' } as const;
const fileBase = (loanId: string) => loanHref(loanId);
/** Inline links are 44 px tap targets on phones. */
const INLINE_LINK = 'inline-flex min-h-11 items-center text-accent underline sm:min-h-0';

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
        [t('loan.customer'), <>{loan.customerName} · <Link href={`/customers/${encodeURIComponent(loan.customerCid)}`} className={INLINE_LINK}>{loan.customerCid}</Link></>],
        [t('loan.concern'), `${loan.concernCode} · ${tl(loan.type)}`],
        [t('loan.branch'), page.branchName],
        [t('loan.loanDate'), loan.loanDate ?? '—'],
        [t('loan.principal'), <Money key="p" paise={loan.principalPaise} />],
        ...(page.request ? [[t('loan.request'), <Link key="r" href={goldLoanRequestHref(page.request.id)} className={INLINE_LINK}>{page.request.ref}</Link>] as [string, ReactNode]] : []),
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
        <ExplainDrawer accrual={toAccrualWire(accrual)} />
      ) : undefined} />
      <CardBody className="space-y-3">
        {accrual ? (
          <>
            <Dl rows={[
              [t('loan.principal'), <Money key="p" paise={accrual.principalPaise} />],
              [t('loan.interest'), <Money key="i" paise={accrual.interestPaise} />],
              [t('loan.penal'), <Money key="n" paise={accrual.penalPaise} />],
              [t('loan.totalDue'), <Money key="t" paise={accrual.totalPaise} className="text-lg font-semibold" />],
            ]} />
            <p className="text-xs text-muted">{t('loan.asOf', { date: accrual.asOf })}</p>
          </>
        ) : page.emiBalance ? (
          <>
            {/* M2 I-2: an EMI loan's figures from its schedule (the EMI section below explains them). */}
            <Dl rows={[
              [t('loan.emi.principal'), <Money key="p" paise={page.emiBalance.principalPaise} />],
              [t('loan.emi.interest'), <Money key="i" paise={page.emiBalance.interestPaise} />],
              [t('loan.emi.charges'), <Money key="c" paise={page.emiBalance.chargesPaise} />],
              [t('loan.emi.dueNow'), <Money key="d" paise={page.emiBalance.dueNowPaise} className="font-semibold" />],
              [t('loan.emi.total'), <Money key="t" paise={page.emiBalance.totalPaise} className="text-lg font-semibold" />],
            ]} />
            <p className="text-xs text-muted">{t('loan.asOf', { date: page.emiBalance.asOf })}</p>
          </>
        ) : page.accrualProblem && !page.importedBalance ? (
          <Alert tone="warn">{t(`loan.problems.${page.accrualProblem}`, { ref: page.accrualRef ?? '' })}</Alert>
        ) : page.importedBalance ? (
          <>
            <Dl rows={[
              [t('loan.principal'), <Money key="p" paise={page.importedBalance.principalPaise} />],
              [t('loan.interest'), <Money key="i" paise={page.importedBalance.interestPaise} />],
              [t('loan.totalDue'), <Money key="t" paise={page.importedBalance.totalPaise} className="font-semibold" />],
            ]} />
            <p className="text-xs text-muted">{t('loan.importedAsOf', { date: page.importedBalance.asOf ?? '—' })}</p>
            {/* I3: what the accrued balance waits for (scheme, opening anchor or bookable rules) — never a made-up figure. */}
            {page.accrualProblem && <Alert tone="info">{t(`loan.problems.${page.accrualProblem}`, { ref: page.accrualRef ?? '' })}</Alert>}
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
        <Dl rows={schemeRuleRows(s.config, t as GoldLoanT)} />
      </CardBody>
    </Card>
  );
}

/** Imported loans only: what the import stored (old sheet's row), read-only. Nothing for a native loan. */
export async function ImportedSheetSection({ page }: { page: LoanPageData }) {
  if (!page.importedSheet) return null;
  const t = await getTranslations('goldLoan');
  const entries = importedSheetEntries(page.importedSheet, page.roiBpsPerMonth);
  const value = (e: ImportedSheetEntry): ReactNode => {
    if ('sheet' in e) return t('loan.importedSheet.source', { sheet: e.sheet, row: e.row });
    if ('paise' in e) return <Money paise={e.paise} />;
    if ('bps' in e) return t('loan.importedSheet.roiValue', { rate: formatBps(e.bps) });
    return e.text;
  };
  return (
    <Card aria-label={t('loan.importedSheet.title')}>
      <CardHeader title={t('loan.importedSheet.title')} />
      <CardBody className="space-y-3">
        <p className="text-xs text-muted">{t('loan.importedSheet.intro')}</p>
        {entries.length === 0 ? <p className="text-sm text-muted">{t('loan.importedSheet.empty')}</p> : (
          <Dl rows={entries.map((e) => [t(`loan.importedSheet.labels.${e.key}`), value(e)] as [string, ReactNode])} />
        )}
      </CardBody>
    </Card>
  );
}

/** The gold lot with its jewels and photos. */
export async function GoldLot({ page }: { page: LoanPageData }) {
  const t = await getTranslations('goldLoan');
  const categories = await getSetting(getDb(), 'appraisal.jewelCategories');
  const categoryLabel = (code: string) => categories.find((c) => c.code === code)?.label ?? code;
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
                      <p className="font-medium text-ink"><span className="tabular-nums">{j.lineNo}.</span> {j.description} <span className="text-sm text-muted">({categoryLabel(j.category)})</span></p>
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

/**
 * I-2: the loan's PDFs open through the documents route (signed link, getDocumentFile: its scope rules and its
 * de-duplicated view audit), the same way as on the Customer 360. A restricted image (a payment proof shows a bank
 * account number) is opened by Compliance from the customer's documents, with a reason.
 */
export async function LoanDocuments({ page, staffId, canGenerate = false }: { page: LoanPageData; staffId: string; canGenerate?: boolean }) {
  const t = await getTranslations('goldLoan');
  const format = await getFormatter();
  const gen = new Map(page.generated.map((g) => [g.documentId, g]));
  // D-7: a booked (native, paid-out) loan has three generated PDFs; while any is missing, offer to generate them again.
  const missing = page.loan.source === 'NATIVE' && page.request !== null && new Set(page.generated.map((g) => g.kind)).size < 3;
  return (
    <Card>
      <CardHeader title={t('loan.documentsTitle')} />
      {missing && (
        <CardBody className="space-y-2 border-b border-line">
          <Alert tone="warn">{t('loan.documentsMissing')}</Alert>
          {canGenerate && <GenerateDocumentsForm loanId={page.loan.id} />}
        </CardBody>
      )}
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
                {isRestrictedDocumentType(d.type as DocumentType) ? (
                  <Link href={documentsHref(page.loan.customerCid)} className={INLINE_LINK}>{t('loan.restrictedDocument')}</Link>
                ) : (
                  <a href={documentFileUrl(d.id, staffId, { download: true })} className={buttonClass('secondary', 'sm')} aria-label={t('loan.downloadNamed', { name: t.has(`documentTypes.${d.type}`) ? t(`documentTypes.${d.type}`) : d.type })}>
                    {t('loan.download')}
                  </a>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}
