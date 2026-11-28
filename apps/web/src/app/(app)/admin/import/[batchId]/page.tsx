import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getFormatter, getTranslations } from 'next-intl/server';
import { getAiProvider } from '@mmgc/ai';
import { IMPORT_ISSUE_SEVERITIES, LOAN_TYPES, isUuid, type ImportBatchStatus, type ImportIssueSeverity } from '@mmgc/domain';
import {
  IMPORT_TARGET_FIELDS, getImportChoices, getImportDetails, getImportReport, getIssueFacets, getMappingSamples, listStaffForAliases,
  listSubtotalChecks, queryImportIssues, suggestImportMapping, type IssueQuery, type IssueSuggestion,
} from '@mmgc/imports';
import { NotFoundError, can } from '@mmgc/platform';
import { Alert, Badge, Card, CardBody, CardHeader, EmptyState, Money, PageHeader, buttonClass } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { SEVERITY_TONE, STATUS_TONE } from '../_lib/status';
import { importS3 } from '../_lib/s3';
import { GroupAccept, IssueDecision, StepButton } from './batch-forms';
import { MappingForm } from './mapping-form';
import { JobStatus } from './job-status';
import { importJobs } from '../_lib/jobs';

type SP = Promise<Record<string, string | string[] | undefined>>;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? '';
const EDITABLE: ImportBatchStatus[] = ['DRAFT', 'MAPPED', 'CHECKED', 'FAILED'];
const PAGE_SIZE = 50;

type Step = 'map' | 'check' | 'review' | 'commit';
const STEPS: Step[] = ['map', 'check', 'review', 'commit'];
function currentStep(status: ImportBatchStatus, openBlockers: number): Step | 'done' {
  switch (status) {
    case 'DRAFT': return 'map';
    case 'MAPPED': case 'FAILED': return 'check';
    case 'CHECKED': return openBlockers > 0 ? 'review' : 'commit';
    case 'ACCEPTED': return 'commit';
    case 'COMMITTED': return 'done';
  }
}

export default async function ImportBatchPage({ params, searchParams }: { params: Promise<{ batchId: string }>; searchParams: SP }) {
  const user = await requireUser({ permission: 'import.run' });
  const { batchId } = await params;
  if (!isUuid(batchId)) notFound();
  const db = getDb();
  const t = await getTranslations('import');
  const tc = await getTranslations('common');
  const tl = await getTranslations('loanTypes');
  const format = await getFormatter();
  let report;
  try {
    report = await getImportReport(db, user.actor, batchId);
  } catch (e) {
    if (e instanceof NotFoundError) notFound();
    throw e;
  }
  const details = await getImportDetails(db, user.actor, batchId);
  const status = report.batch.status;
  const editable = EDITABLE.includes(status);
  const hasReport = ['CHECKED', 'ACCEPTED', 'COMMITTED'].includes(status) && report.totals !== null;
  const canCommit = can(user.roles, 'import.commit');
  const aiOn = getAiProvider(db) !== null;
  const step = currentStep(status, report.unresolvedBlockers);
  const codeLabel = (code: string) => (t.has(`codes.${code}`) ? t(`codes.${code}`) : code);

  const raw = await searchParams;
  const sev = first(raw.severity);
  const query: IssueQuery = {
    severity: (IMPORT_ISSUE_SEVERITIES as readonly string[]).includes(sev) ? (sev as ImportIssueSeverity) : undefined,
    code: first(raw.code) || undefined,
    sheet: first(raw.sheet) || undefined,
    status: (['open', 'resolved', 'all'] as const).find((s) => s === first(raw.status)) ?? 'all',
    page: /^\d{1,5}$/.test(first(raw.page)) ? Math.max(1, Number(first(raw.page))) : 1,
    pageSize: PAGE_SIZE,
  };
  const showAllSubtotals = first(raw.subtotals) === 'all';
  // The mapping form is loaded before the checks (DRAFT/MAPPED), or on request afterwards (?mapping=1).
  const showMapping = editable && (status === 'DRAFT' || status === 'MAPPED' || first(raw.mapping) === '1');
  const job = importJobs().get(batchId);
  const busy = job?.state === 'running';
  const serverNow = Date.now();

  const [mapping, issues, facets, subtotals, subtotalCount, staffList] = await Promise.all([
    showMapping
      ? Promise.all([
        suggestImportMapping(db, importS3(), null, user.actor, batchId),
        getMappingSamples(db, importS3(), user.actor, batchId).catch(() => ({})),
        getImportChoices(db, user.actor),
      ])
      : null,
    hasReport ? queryImportIssues(db, user.actor, batchId, query) : null,
    hasReport ? getIssueFacets(db, user.actor, batchId) : null,
    hasReport ? listSubtotalChecks(db, user.actor, batchId, { onlyMismatches: !showAllSubtotals, pageSize: 200 }) : null,
    hasReport ? listSubtotalChecks(db, user.actor, batchId, { pageSize: 1 }).then((r) => r.total) : 0,
    hasReport && status === 'CHECKED' ? listStaffForAliases(db, user.actor) : [],
  ]);

  const issueHref = (over: Partial<Record<'severity' | 'code' | 'sheet' | 'status' | 'page' | 'subtotals', string>>) => {
    const p = new URLSearchParams();
    const merged = {
      severity: query.severity ?? '', code: query.code ?? '', sheet: query.sheet ?? '', status: query.status === 'all' ? '' : query.status ?? '',
      page: '', subtotals: showAllSubtotals ? 'all' : '', ...over,
    };
    for (const [k, v] of Object.entries(merged)) if (v) p.set(k, v);
    const qs = p.toString();
    return `/admin/import/${batchId}${qs ? `?${qs}` : ''}`;
  };
  const totalTypes = report.totals
    ? LOAN_TYPES.reduce((a, k) => ({
      loans: a.loans + report.totals!.byType[k].loans, principal: a.principal + report.totals!.byType[k].principalPaise,
      pp: a.pp + report.totals!.byType[k].pendingPrincipalPaise, pi: a.pi + report.totals!.byType[k].pendingInterestPaise,
    }), { loans: 0, principal: 0n, pp: 0n, pi: 0n })
    : null;
  const defaultBranch = mapping?.[2].branches.find((b) => b.code === 'HO')?.code ?? mapping?.[2].branches[0]?.code ?? null;

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <div>
        <Link href="/admin/import" className="inline-flex min-h-11 items-center text-sm text-accent underline-offset-2 hover:underline sm:min-h-0">← {t('back')}</Link>
      </div>
      <PageHeader
        title={t('detailTitle', { file: report.batch.fileName })}
        subtitle={t('detail.uploaded', { name: report.batch.uploadedByName, date: format.dateTime(report.batch.uploadedAt, { dateStyle: 'medium', timeStyle: 'short' }) })}
        actions={<Badge tone={STATUS_TONE[status]}>{t(`status.${status}`)}</Badge>}
      />

      <nav aria-label={t('steps.label')}>
        <ol className="grid gap-2 sm:grid-cols-4">
          {STEPS.map((s, i) => {
            const idx = step === 'done' ? STEPS.length : STEPS.indexOf(step);
            const state = i < idx ? 'done' : i === idx ? 'current' : 'todo';
            return (
              <li key={s} aria-current={state === 'current' ? 'step' : undefined}
                className={`rounded-lg border px-3 py-2 text-sm ${state === 'current' ? 'border-accent bg-navy-soft text-navy font-medium' : state === 'done' ? 'border-line text-ink' : 'border-line text-muted'}`}>
                <span className="tabular-nums">{i + 1}.</span> {t(`steps.${s}`)}{state === 'done' && <span className="text-ok"> ✓<span className="sr-only"> {t('steps.done')}</span></span>}
              </li>
            );
          })}
        </ol>
      </nav>

      {details.failure && <Alert tone="danger">{t('detail.failure', { message: details.failure })}</Alert>}

      <Card>
        <CardHeader title={t('detail.sheets')} />
        <CardBody>
          <ul className="space-y-1 text-sm">
            {details.layouts.map((l) => (
              <li key={l.sheet}>
                {t('detail.sheetLine', { sheet: l.sheet, row: l.headerRow, count: l.dataRowCount })}
                {l.hidden && <span className="text-muted"> ({t('detail.hiddenSheet')})</span>}
              </li>
            ))}
            {details.unreadableSheets.map((u) => <li key={u.sheet} className="text-muted">{t('detail.unreadableSheet', { sheet: u.sheet })}</li>)}
          </ul>
        </CardBody>
      </Card>

      {editable && !showMapping && (
        <p><Link href={`/admin/import/${batchId}?mapping=1`} className="inline-flex min-h-11 items-center text-sm text-accent underline-offset-2 hover:underline sm:min-h-0">{t('mapping.change')}</Link></p>
      )}
      {showMapping && mapping && (
        <Card>
          <CardHeader title={t('mapping.title')} />
          <CardBody>
            {status === 'DRAFT' || first(raw.mapping) === '1' ? (
              <MappingForm
                batchId={batchId} version={report.batch.version} sheets={details.layouts} suggestions={mapping[0]} saved={details.mapping}
                samples={mapping[1]} fields={IMPORT_TARGET_FIELDS.map((f) => f.field)} branches={mapping[2].branches} concerns={mapping[2].concerns}
                defaultBranchCode={defaultBranch} aiOn={aiOn}
              />
            ) : (
              <details>
                <summary className="inline-flex min-h-11 cursor-pointer items-center text-sm text-accent sm:min-h-0">{t('mapping.change')}</summary>
                <div className="mt-4">
                  <MappingForm
                    batchId={batchId} version={report.batch.version} sheets={details.layouts} suggestions={mapping[0]} saved={details.mapping}
                    samples={mapping[1]} fields={IMPORT_TARGET_FIELDS.map((f) => f.field)} branches={mapping[2].branches} concerns={mapping[2].concerns}
                    defaultBranchCode={defaultBranch} aiOn={aiOn}
                  />
                </div>
              </details>
            )}
          </CardBody>
        </Card>
      )}

      {status !== 'DRAFT' && (
        <Card>
          <CardHeader title={t('actions.title')} />
          <CardBody className="space-y-4">
            {job && <JobStatus job={job} serverNow={serverNow} />}
            {hasReport && status !== 'COMMITTED' && report.unresolvedBlockers > 0 && <Alert tone="warn">{t('actions.blockersLeft', { count: report.unresolvedBlockers })}</Alert>}
            {status === 'MAPPED' && <Alert tone="ok">{t('mapping.saved')}</Alert>}
            {status === 'CHECKED' && report.unresolvedBlockers === 0 && <Alert tone="info">{t('actions.readyToAccept')}</Alert>}
            {status === 'ACCEPTED' && <Alert tone="info">{t('actions.readyToCommit')}</Alert>}
            {!canCommit && (status === 'CHECKED' || status === 'ACCEPTED') && <p className="text-sm text-muted">{t('actions.mdOnly')}</p>}
            <div className="flex flex-wrap items-start gap-3" hidden={busy}>
              {(status === 'MAPPED' || status === 'CHECKED' || status === 'FAILED') && (
                <StepButton action="check" batchId={batchId} variant={status === 'CHECKED' ? 'secondary' : 'primary'}
                  label={status === 'CHECKED' ? t('actions.rerunChecks') : t('actions.runChecks')} pendingText={t('actions.running')} />
              )}
              {hasReport && aiOn && report.issueCounts.BLOCKER + report.issueCounts.WARNING + report.issueCounts.INFO > 0 && status !== 'COMMITTED' && (
                <StepButton action="explain" batchId={batchId} variant="secondary" label={t('actions.explain')} pendingText={t('actions.explaining')} />
              )}
              {(status === 'CHECKED' || status === 'ACCEPTED') && report.unresolvedBlockers === 0 && (
                <StepButton action="dryRun" batchId={batchId} variant="secondary" label={t('actions.dryRun')} pendingText={t('actions.dryRunning')} />
              )}
              {canCommit && status === 'CHECKED' && report.unresolvedBlockers === 0 && (
                <StepButton action="accept" batchId={batchId} version={report.batch.version} label={t('actions.accept')} confirmLabel={t('actions.acceptConfirm')} pendingText={t('actions.running')} variant="primary" />
              )}
              {canCommit && status === 'ACCEPTED' && report.totals && (
                <StepButton action="commit" batchId={batchId} version={report.batch.version} label={t('actions.commit')} pendingText={t('actions.running')} variant="primary"
                  confirmLabel={t('actions.commitConfirm', { customers: report.totals.customers, loans: report.totals.loans })} />
              )}
              {hasReport && (
                <a href={`/admin/import/${batchId}/report`} className={buttonClass('secondary')} download>{t('actions.download')}</a>
              )}
            </div>
          </CardBody>
        </Card>
      )}

      {status === 'COMMITTED' && details.committed && (
        <Card>
          <CardHeader title={t('commitResult.title')} />
          <CardBody className="space-y-3">
            <p>{t('commitResult.created', { customers: details.committed.customersCreated, loans: details.committed.loansCreated, aliases: details.committed.aliasesCreated })}</p>
            {details.committed.checkFailed && <Alert tone="danger">{t('commitResult.checkFailed')}</Alert>}
            {(details.committed.aliasConflicts?.length ?? 0) > 0 && (
              <Alert tone="warn">
                {t('commitResult.aliasConflicts')}
                <ul className="mt-1 list-disc pl-5">
                  {details.committed.aliasConflicts!.map((a) => (
                    <li key={a.alias}>{t('commitResult.aliasConflict', { alias: a.alias, existing: a.existingStaffName, chosen: a.chosenStaffName })}</li>
                  ))}
                </ul>
              </Alert>
            )}
            {details.committed.checkFailed ? null : details.committed.mismatches.length === 0 ? (
              <Alert tone="ok">{t('commitResult.checkOk')}</Alert>
            ) : (
              <>
                <Alert tone="warn">{t('commitResult.checkDiff', { count: details.committed.mismatches.length })}</Alert>
                <table className="w-full text-sm" data-cards>
                  <thead className="bg-sunken text-left text-xs uppercase text-muted">
                    <tr><th className="px-3 py-2">{t('subtotals.cid')}</th><th className="px-3 py-2 text-right">{t('commitResult.sheet')}</th><th className="px-3 py-2 text-right">{t('commitResult.db')}</th></tr>
                  </thead>
                  <tbody>
                    {details.committed.mismatches.map((m) => (
                      <tr key={m.cid} className="border-t border-line">
                        <td data-label={t('subtotals.cid')} className="px-3 py-2">{m.cid}</td>
                        <td data-label={t('commitResult.sheet')} className="px-3 py-2 text-right"><Money paise={m.sheetPaise} display="always" /></td>
                        <td data-label={t('commitResult.db')} className="px-3 py-2 text-right"><Money paise={m.dbPaise} display="always" /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </>
            )}
          </CardBody>
        </Card>
      )}

      {hasReport && report.totals && totalTypes && (
        <Card>
          <CardHeader title={t('report.title')} />
          <CardBody className="space-y-6">
            <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
              {[
                [t('report.customers'), report.totals.customers],
                [t('report.loans'), report.totals.loans],
                [t('report.rows'), details.rows ? details.rows.data + details.rows.subtotal + details.rows.ignored : 0],
                [t('report.blockers'), report.issueCounts.BLOCKER],
                [t('report.warnings'), report.issueCounts.WARNING],
                [t('report.notes'), report.issueCounts.INFO],
              ].map(([k, v]) => (
                <div key={String(k)} className="rounded-lg border border-line px-3 py-2">
                  <dt className="text-xs uppercase tracking-wide text-muted">{k}</dt>
                  <dd className="text-xl font-semibold tabular-nums">{v}</dd>
                </div>
              ))}
            </dl>
            {details.rows && <p className="text-sm text-muted">{t('report.rowsDetail', details.rows)} · {t('report.openBlockers', { count: report.unresolvedBlockers })}</p>}
            <div>
              <h3 className="mb-2 font-medium">{t('report.byType')}</h3>
              <div className="overflow-x-auto">
                <table className="w-full text-sm" data-cards>
                  <thead className="bg-sunken text-left text-xs uppercase text-muted">
                    <tr>
                      <th className="px-3 py-2">{t('report.type')}</th><th className="px-3 py-2 text-right">{t('report.typeLoans')}</th>
                      <th className="px-3 py-2 text-right">{t('report.principal')}</th><th className="px-3 py-2 text-right">{t('report.pendingPrincipal')}</th>
                      <th className="px-3 py-2 text-right">{t('report.pendingInterest')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {LOAN_TYPES.map((k) => {
                      const v = report.totals!.byType[k];
                      return (
                        <tr key={k} className="border-t border-line">
                          <td data-label={t('report.type')} className="px-3 py-2">{tl(k)}</td>
                          <td data-label={t('report.typeLoans')} className="px-3 py-2 text-right tabular-nums">{v.loans}</td>
                          <td data-label={t('report.principal')} className="px-3 py-2 text-right"><Money paise={v.principalPaise} display="always" /></td>
                          <td data-label={t('report.pendingPrincipal')} className="px-3 py-2 text-right"><Money paise={v.pendingPrincipalPaise} display="always" /></td>
                          <td data-label={t('report.pendingInterest')} className="px-3 py-2 text-right"><Money paise={v.pendingInterestPaise} display="always" /></td>
                        </tr>
                      );
                    })}
                    <tr className="border-t-2 border-line font-semibold">
                      <td data-label={t('report.type')} className="px-3 py-2">{t('report.total')}</td>
                      <td data-label={t('report.typeLoans')} className="px-3 py-2 text-right tabular-nums">{totalTypes.loans}</td>
                      <td data-label={t('report.principal')} className="px-3 py-2 text-right"><Money paise={totalTypes.principal} display="always" /></td>
                      <td data-label={t('report.pendingPrincipal')} className="px-3 py-2 text-right"><Money paise={totalTypes.pp} display="always" /></td>
                      <td data-label={t('report.pendingInterest')} className="px-3 py-2 text-right"><Money paise={totalTypes.pi} display="always" /></td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>
            {report.explanations.length > 0 && (
              <div>
                <h3 className="mb-2 font-medium">{t('report.explanations')}</h3>
                <ul className="space-y-2 text-sm">
                  {report.explanations.map((e) => (
                    <li key={e.code} className="rounded-lg border border-line p-3">
                      <p className="font-medium">{codeLabel(e.code)}</p>
                      <p>{e.summary}</p>
                      {e.suggestedFix && <p className="text-muted">{t('report.suggestedFix', { fix: e.suggestedFix })}</p>}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </CardBody>
        </Card>
      )}

      {hasReport && subtotals && (
        <Card>
          <CardHeader
            title={t('subtotals.title')}
            actions={<Link href={issueHref({ subtotals: showAllSubtotals ? '' : 'all' })} className="inline-flex min-h-11 items-center text-sm text-accent sm:min-h-0">{showAllSubtotals ? t('subtotals.showMismatches') : t('subtotals.showAll')}</Link>}
          />
          <CardBody className="space-y-3">
            <p className="text-sm text-muted">{t('subtotals.intro')}</p>
            {subtotalCount === 0 ? (
              <EmptyState title={t('subtotals.none')} />
            ) : subtotals.mismatches === 0 && !showAllSubtotals ? (
              <Alert tone="ok">{t('subtotals.allMatch', { count: subtotalCount })}</Alert>
            ) : (
              <>
                {subtotals.mismatches > 0 && <Alert tone="danger">{t('subtotals.mismatches', { count: subtotals.mismatches })}</Alert>}
                <div className="overflow-x-auto">
                  <table className="w-full text-sm" data-cards>
                    <thead className="bg-sunken text-left text-xs uppercase text-muted">
                      <tr>
                        <th className="px-3 py-2">{tc('number')}</th><th className="px-3 py-2">{t('subtotals.where')}</th><th className="px-3 py-2">{t('subtotals.cid')}</th>
                        <th className="px-3 py-2">{t('subtotals.column')}</th><th className="px-3 py-2 text-right">{t('subtotals.sheetSays')}</th>
                        <th className="px-3 py-2 text-right">{t('subtotals.rowsAddUp')}</th><th className="px-3 py-2 text-right">{t('subtotals.difference')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {subtotals.rows.map((c, i) => (
                        <tr key={`${c.sheet}-${c.rowNumber}-${c.column}`} className="border-t border-line">
                          <td data-label={tc('number')} className="px-3 py-2 tabular-nums text-muted">{i + 1}</td>
                          <td data-label={t('subtotals.where')} className="px-3 py-2">{c.sheet} · {t('issues.row', { row: c.rowNumber })}</td>
                          <td data-label={t('subtotals.cid')} className="px-3 py-2">{c.cid ?? t('subtotals.wholeSheet')}</td>
                          <td data-label={t('subtotals.column')} className="px-3 py-2">{c.column}</td>
                          <td data-label={t('subtotals.sheetSays')} className="px-3 py-2 text-right"><Money paise={c.sheetPaise} display="always" /></td>
                          <td data-label={t('subtotals.rowsAddUp')} className="px-3 py-2 text-right"><Money paise={c.computedPaise} display="always" /></td>
                          <td data-label={t('subtotals.difference')} className="px-3 py-2 text-right">
                            {c.ok ? <Badge tone="ok">{t('subtotals.match')}</Badge> : <span className="font-semibold text-danger"><Money paise={c.sheetPaise - c.computedPaise} display="always" /></span>}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </CardBody>
        </Card>
      )}

      {hasReport && issues && facets && (
        <Card>
          <CardHeader title={t('issues.title')} />
          <CardBody className="space-y-5">
            <p className="text-sm text-muted">{t('issues.intro')}</p>
            {facets.codes.length > 0 && (
              <div>
                <h3 className="mb-2 font-medium">{t('issues.groups')}</h3>
                <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                  {facets.codes.map((c) => (
                    <li key={c.code} className="space-y-1 rounded-lg border border-line p-3 text-sm">
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge tone={SEVERITY_TONE[c.severity]}>{t(`severity.${c.severity}`)}</Badge>
                        <Link href={issueHref({ code: c.code, page: '' })} className="font-medium text-accent underline-offset-2 hover:underline">{codeLabel(c.code)}</Link>
                      </div>
                      <p className="text-muted">{t('issues.groupOpen', { open: c.open, total: c.total })}</p>
                      {status === 'CHECKED' && c.open > 0 && (c.severity !== 'BLOCKER' || c.canAccept) && (
                        <GroupAccept batchId={batchId} code={c.code} codeLabel={codeLabel(c.code)} count={c.open} />
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <form method="get" action={`/admin/import/${batchId}`} className="flex flex-wrap items-end gap-3" aria-label={t('issues.filters')}>
              {showAllSubtotals && <input type="hidden" name="subtotals" value="all" />}
              <label className="text-sm">{t('issues.severity')}
                <select name="severity" defaultValue={query.severity ?? ''} className="mt-1 block h-11 rounded-lg border border-line bg-surface px-2 sm:h-10">
                  <option value="">{t('issues.all')}</option>
                  {IMPORT_ISSUE_SEVERITIES.map((s) => <option key={s} value={s}>{t(`severity.${s}`)}</option>)}
                </select>
              </label>
              <label className="text-sm">{t('issues.code')}
                <select name="code" defaultValue={query.code ?? ''} className="mt-1 block h-11 max-w-64 rounded-lg border border-line bg-surface px-2 sm:h-10">
                  <option value="">{t('issues.all')}</option>
                  {facets.codes.map((c) => <option key={c.code} value={c.code}>{codeLabel(c.code)}</option>)}
                </select>
              </label>
              <label className="text-sm">{t('issues.sheet')}
                <select name="sheet" defaultValue={query.sheet ?? ''} className="mt-1 block h-11 rounded-lg border border-line bg-surface px-2 sm:h-10">
                  <option value="">{t('issues.all')}</option>
                  {facets.sheets.map((s) => <option key={s} value={s}>{s}</option>)}
                </select>
              </label>
              <label className="text-sm">{t('issues.status')}
                <select name="status" defaultValue={query.status === 'all' ? '' : query.status} className="mt-1 block h-11 rounded-lg border border-line bg-surface px-2 sm:h-10">
                  <option value="">{t('issues.all')}</option>
                  <option value="open">{t('issues.open')}</option>
                  <option value="resolved">{t('issues.resolved')}</option>
                </select>
              </label>
              <button type="submit" className={buttonClass('secondary', 'sm')}>{t('issues.apply')}</button>
              <Link href={issueHref({ severity: '', code: '', sheet: '', status: '', page: '' })} className="inline-flex min-h-11 items-center text-sm text-accent sm:min-h-0">{t('issues.clear')}</Link>
            </form>
            {issues.total === 0 ? (
              <EmptyState title={t('issues.none')} />
            ) : (
              <>
                <p className="text-sm text-muted" role="status">
                  {t('issues.showing', { from: (query.page! - 1) * PAGE_SIZE + 1, to: Math.min(query.page! * PAGE_SIZE, issues.total), total: issues.total })}
                </p>
                <div className="overflow-x-auto">
                  <table className="w-full text-sm" data-cards>
                    <thead className="bg-sunken text-left text-xs uppercase text-muted">
                      <tr>
                        <th className="px-3 py-2">{tc('number')}</th><th className="px-3 py-2">{t('issues.severity')}</th><th className="px-3 py-2">{t('issues.where')}</th>
                        <th className="px-3 py-2">{t('issues.whatWrong')}</th><th className="px-3 py-2">{t('issues.decision')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {issues.rows.map((i, n) => {
                        const s = (i.suggestion ?? {}) as IssueSuggestion;
                        const res = i.resolution as { action: 'ACCEPT' | 'EXCLUDE' | 'MAP_ALIAS'; reason?: string | null; staffName?: string } | null;
                        const where = [i.sheet, i.rowNumber ? t('issues.row', { row: i.rowNumber }) : null, i.column].filter(Boolean).join(' · ') || '—';
                        return (
                          <tr key={i.id} className="border-t border-line align-top">
                            <td data-label={tc('number')} className="px-3 py-2 tabular-nums text-muted">{(query.page! - 1) * PAGE_SIZE + n + 1}</td>
                            <td data-label={t('issues.severity')} className="px-3 py-2"><Badge tone={SEVERITY_TONE[i.severity]}>{t(`severity.${i.severity}`)}</Badge></td>
                            <td data-label={t('issues.where')} className="px-3 py-2 break-words">{where}</td>
                            <td data-label={t('issues.whatWrong')} className="px-3 py-2 text-left">
                              <span className="block font-medium">{codeLabel(i.code)}</span>
                              <span className="block">{i.message}</span>
                              {s.fix && <span className="block text-xs text-muted">{t('issues.fix', { fix: s.fix })}</span>}
                            </td>
                            <td data-label={t('issues.decision')} className="px-3 py-2">
                              <div className="space-y-1 text-left">
                                {res ? (
                                  <p><Badge tone="ok">{res.action === 'MAP_ALIAS' ? t('issues.resolution.MAP_ALIAS', { name: res.staffName ?? '' }) : t(`issues.resolution.${res.action}`)}</Badge>{res.reason ? <span className="ml-1 text-xs text-muted">{res.reason}</span> : null}</p>
                                ) : (
                                  <p className="text-xs text-muted">{i.severity === 'BLOCKER' ? t('issues.openState') : t('issues.noteState')}</p>
                                )}
                                {status === 'CHECKED' && (
                                  <IssueDecision
                                    batchId={batchId} staff={staffList}
                                    issue={{
                                      id: i.id, code: i.code, codeLabel: codeLabel(i.code), where, severity: i.severity, canAccept: !!s.canAccept,
                                      canExclude: !!s.canExclude, isStaff: i.code === 'UNKNOWN_STAFF', resolved: i.resolved,
                                      candidates: (s.candidates ?? []).map((c) => ({ staffId: c.staffId, name: c.name })),
                                    }}
                                  />
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                <div className="flex flex-wrap gap-3">
                  {query.page! > 1 && <Link href={issueHref({ page: String(query.page! - 1) })} className={buttonClass('secondary', 'sm')}>{t('issues.prev')}</Link>}
                  {query.page! * PAGE_SIZE < issues.total && <Link href={issueHref({ page: String(query.page! + 1) })} className={buttonClass('secondary', 'sm')}>{t('issues.next')}</Link>}
                </div>
              </>
            )}
          </CardBody>
        </Card>
      )}
    </div>
  );
}
