// Owner: 3b track A. Assign a scheme to imported loans (one MD assigns it; it applies at once — PO 3 Dec) —
// ?request=<id> resumes a request raised before 3 Dec.
//
// Product owner (2 Dec): every old loan comes in from MMGC's Excel files and waits here until an MD assigns its scheme
// (nothing is processed on it until then). "Create a scheme" links to the scheme editor when the right one does not
// exist yet. The AI suggests each loan's scheme when it is configured (a hint, never applied by itself); the suggester
// is passed for this MD's request only (final review P-I5), and the list waits for it a few seconds at most.
import Link from 'next/link';
import { getFormatter, getTranslations } from 'next-intl/server';
import { getAiProvider } from '@mmgc/ai';
import { aiSchemeSuggester, assignableSchemes, listImportedLoansWithoutScheme } from '@mmgc/lending';
import { formatBps } from '@mmgc/domain';
import { can } from '@mmgc/platform';
import { Alert, Badge, Card, CardBody, EmptyState, Field, Money, PageHeader, Select, Textarea, buttonClass } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { ActionForm } from '../../payments/_components/action-form';
import { applySchemeAction, assignSchemeAction } from '../../payments/actions';

export default async function Page({ searchParams }: { searchParams: Promise<{ loan?: string; request?: string }> }) {
  const user = await requireUser({ permission: 'importedLoans.assignScheme' });
  const t = await getTranslations('importedLoans');
  const format = await getFormatter();
  const sp = await searchParams;
  const db = getDb();
  // H (controller 3 Dec): the AI suggests each loan's scheme when it is configured (ANTHROPIC_API_KEY); else the rate match.
  const ai = getAiProvider(getDb());
  const suggester = ai ? aiSchemeSuggester(db, (input, loanId) => ai.suggestScheme(input, { actorStaffId: user.actor.staffId, entityType: 'loan', entityId: loanId })) : null;
  const rows = await listImportedLoansWithoutScheme(db, user.actor, { suggester });
  const concernIds = [...new Set(rows.map((r) => r.concernId))];
  const schemesByConcern = new Map(await Promise.all(concernIds.map(async (c) => [c, await assignableSchemes(db, user.actor, c)] as const)));
  const focus = sp.loan ?? rows.find((r) => r.request?.id === sp.request)?.loanId ?? null;
  const ordered = focus ? [...rows.filter((r) => r.loanId === focus), ...rows.filter((r) => r.loanId !== focus)] : rows;
  const mayEditSchemes = can(user.actor, 'schemes.manage');
  const createLink = (cls: string) => (mayEditSchemes ? <Link href="/admin/schemes?open=new" className={cls}>{t('createScheme')}</Link> : null);
  const day = (iso: string) => format.dateTime(new Date(`${iso}T00:00:00+05:30`), { dateStyle: 'medium' });
  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <PageHeader title={t('title')} subtitle={t('subtitle')}
        actions={createLink(buttonClass('secondary'))} />
      <Alert tone="info">{t('blockedNote')}</Alert>
      {ordered.length === 0 && <EmptyState title={t('emptyTitle')} body={t('emptyBody')} />}
      <ul className="space-y-3">
        {ordered.map((r) => {
          const schemes = schemesByConcern.get(r.concernId) ?? [];
          const bookable = schemes.filter((s) => s.bookable && s.active);
          const notReady = schemes.filter((s) => !s.bookable && s.active);
          return (
            <li key={r.loanId}>
              <Card>
                <CardBody className="space-y-3">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <h2 className="font-semibold">
                      <Link href={`/loans/${r.loanId}`} className="inline-flex min-h-11 items-center text-accent underline underline-offset-2">{r.subHead}</Link>
                      <span className="ml-2 text-sm font-normal text-muted">{r.customerName} · {r.customerCid}</span>
                    </h2>
                    {r.request && <Badge tone={r.request.status === 'COMPLETED' ? 'ok' : 'warn'}>{t(`status.${r.request.status}`)}</Badge>}
                  </div>
                  <dl className="grid grid-cols-2 gap-x-6 gap-y-1 text-sm tabular-nums sm:grid-cols-4">
                    <div><dt className="text-muted">{t('excelAsOf')}</dt><dd>{day(r.asOf)}</dd></div>
                    <div><dt className="text-muted">{t('principal')}</dt><dd><Money paise={r.principalPaise} /></dd></div>
                    <div><dt className="text-muted">{t('interest')}</dt><dd><Money paise={r.interestPaise} /></dd></div>
                    <div><dt className="text-muted">{t('excelRate')}</dt><dd>{r.sheetRateBpsPerMonth === null ? '—' : t('perMonth', { rate: formatBps(r.sheetRateBpsPerMonth) })}</dd></div>
                  </dl>
                  {r.suggestion && <Alert tone="info">{t('suggestion', { why: r.suggestion.why })}</Alert>}
                  {!r.request && notReady.length > 0 && (
                    <p className="flex flex-wrap items-center gap-x-3 text-sm text-muted">
                      {t('notReady', { list: notReady.map((s) => s.code).join(', ') })}
                      {mayEditSchemes && notReady.map((s) => (
                        <Link key={s.schemeId} href={`/admin/schemes?open=${s.schemeId}`} className="inline-flex min-h-11 items-center font-medium text-accent underline underline-offset-2">
                          {t('upgradeScheme', { code: s.code })}
                        </Link>
                      ))}
                    </p>
                  )}
                  {r.request?.status === 'COMPLETED' ? (
                    <ActionForm action={applySchemeAction} submitLabel={t('apply')} confirm={{ confirmLabel: t('applyConfirm') }} hidden={{ requestId: r.request.id }}>
                      <p className="text-sm">{t('confirmedLine', { ref: r.request.ref })}</p>
                    </ActionForm>
                  ) : r.request ? (
                    <p className="flex flex-wrap items-center gap-x-3 text-sm text-muted">
                      {t(r.request.status === 'RETURNED' ? 'returnedLine' : 'waitingLine', { ref: r.request.ref })}
                      <Link href={`/approvals?view=open&open=${r.request.id}`} className="inline-flex min-h-11 items-center font-medium text-accent underline underline-offset-2">{t('openRequest')}</Link>
                    </p>
                  ) : bookable.length === 0 ? (
                    <Alert tone="warn">
                      {t('noScheme')} {createLink('inline-flex min-h-11 items-center font-medium underline underline-offset-2')}
                    </Alert>
                  ) : (
                    <ActionForm action={assignSchemeAction} submitLabel={t('assignSubmit')} variant="secondary" hidden={{ loanId: r.loanId }}>
                      <div className="grid gap-3 sm:grid-cols-2">
                        <Field label={t('scheme')} htmlFor={`sch-${r.loanId}`} hint={t('schemeHint')}>
                          <Select id={`sch-${r.loanId}`} name="scheme" required defaultValue="">
                            <option value="" disabled>{t('chooseScheme')}</option>
                            {bookable.map((s) => <option key={s.schemeId} value={`${s.schemeId}:${s.schemeVersion}`}>{`${s.code} · ${s.name} · v${s.schemeVersion}`}</option>)}
                          </Select>
                        </Field>
                        <fieldset className="space-y-1">
                          <legend className="text-sm font-medium">{t('anchorLegend')}</legend>
                          {(['AS_OF_DATE', 'ORIGINAL_LOAN_DATE'] as const).map((a) => (
                            <label key={a} className="flex min-h-11 items-center gap-2 text-sm">
                              <input type="radio" name="openingAnchor" value={a} disabled={a === 'ORIGINAL_LOAN_DATE' && !r.loanDate} />
                              {t(`anchors.${a}`, { date: r.loanDate ? day(r.loanDate) : '—' })}
                            </label>
                          ))}
                        </fieldset>
                      </div>
                      <Field label={t('reason')} htmlFor={`why-${r.loanId}`}><Textarea id={`why-${r.loanId}`} name="reason" required /></Field>
                    </ActionForm>
                  )}
                </CardBody>
              </Card>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
