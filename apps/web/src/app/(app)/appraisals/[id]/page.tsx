// Owner: 3a track B. Appraisal workbench (phone/tablet first): take, jewels with photos, complete, value + eligibility.
import Link from 'next/link';
import { getFormatter, getTranslations } from 'next-intl/server';
import { formatBps, formatGrams } from '@mmgc/domain';
import { getAppraisal, jewelsValuedAboveTest, type AppraisalDetail } from '@mmgc/lending';
import { NotFoundError, can, getSetting } from '@mmgc/platform';
import { Alert, Badge, Card, CardBody, CardHeader, EmptyState, Money, PageHeader, buttonClass } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { TakeButton } from '../queue-forms';
import { CancelForm, CompleteForm, JewelActions, JewelForm, PhotoUploader, ReopenForm, WithdrawForm } from './workbench';

const STATUS_TONE = { DRAFT: 'navy', WAITING: 'warn', COMPLETED: 'ok', USED: 'gold', CANCELLED: 'neutral' } as const;

export default async function AppraisalPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser({ permission: 'customers.view' });
  const { id } = await params;
  const t = await getTranslations('appraisal');
  const format = await getFormatter();
  const db = getDb();
  let a: AppraisalDetail;
  try {
    a = await getAppraisal(db, user.actor, id);
  } catch (e) {
    if (!(e instanceof NotFoundError)) throw e;
    return (
      <div className="mx-auto max-w-3xl space-y-6">
        <PageHeader title={t('notFound')} subtitle={t('notFoundBody')} />
        <Link href="/appraisals" className={buttonClass('secondary')}>{t('backToQueue')}</Link>
      </div>
    );
  }
  const [purities, categories] = await Promise.all([getSetting(db, 'gold.purities'), getSetting(db, 'appraisal.jewelCategories')]);
  const purityLabel = (p: number) => purities.find((x) => x.ppt === p)?.label ?? String(p);
  const categoryLabel = (c: string) => categories.find((x) => x.code === c)?.label ?? c;
  const canAppraise = can(user.roles, 'appraisal.create');
  const mine = a.appraiserStaffId === user.actor.staffId;
  const waiting = a.status === 'DRAFT' && a.appraiserStaffId === null;
  const editable = canAppraise && mine && a.status === 'DRAFT';
  const canCancel = canAppraise && (a.status === 'DRAFT' || a.status === 'COMPLETED') && (mine || waiting || user.roles.includes('OH'));
  const statusKey = waiting ? 'WAITING' : a.status;
  const canWithdraw = waiting && a.requestedBy === user.actor.staffId && can(user.roles, 'requests.raise');
  const above = new Set(jewelsValuedAboveTest(a.jewels).map((j) => j.id));
  const day = (d: string) => format.dateTime(new Date(`${d}T00:00:00+05:30`), { dateStyle: 'medium' });

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <PageHeader
        title={t('title')}
        subtitle={`${a.customerCid} · ${a.customerName}`}
        actions={<Badge tone={STATUS_TONE[statusKey]}>{t(`status.${statusKey}`)}</Badge>}
      />

      <Card>
        <CardBody className="space-y-2 text-sm">
          <p><span className="text-muted">{t('appraiser')}: </span>{a.appraiserName ?? t('noAppraiser')}</p>
          {waiting && canAppraise && (
            <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
              <p>{t('takeHint')}</p>
              <TakeButton appraisalId={a.id} version={a.version} label={t('takeSubmit')} />
            </div>
          )}
          {a.status === 'DRAFT' && !waiting && !mine && <Alert tone="info">{t('notYours', { name: a.appraiserName ?? '—' })}</Alert>}
        </CardBody>
      </Card>

      <Card>
        <CardHeader title={t('jewels.title')} actions={<Badge>{a.jewels.length}</Badge>} />
        {a.jewels.length === 0 ? (
          <EmptyState title={t('jewels.none')} />
        ) : (
          <ol className="divide-y divide-line">
            {a.jewels.map((j) => (
              <li key={j.id} className="space-y-3 px-4 py-4" data-row-id={j.id}>
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <h3 className="font-medium text-ink">{t('jewels.line', { n: j.lineNo })} · {j.description}</h3>
                    <p className="text-sm text-muted">{categoryLabel(j.category)}</p>
                  </div>
                  <p className="text-lg font-semibold tabular-nums">{formatGrams(j.netMg)}</p>
                </div>
                <ul className="grid gap-1 text-sm tabular-nums">
                  <li>{t('jewels.summaryLine', { gross: formatGrams(j.grossMg), stone: formatGrams(j.stoneMg), net: formatGrams(j.netMg) })}</li>
                  <li>{t('jewels.purityLine', { purity: purityLabel(j.purityPpt), tested: j.testedPurityPpt, method: t(`jewels.testMethods.${j.testMethod}`) })}</li>
                  {j.declaredPurityPpt !== null && <li>{t('jewels.declaredLine', { purity: purityLabel(j.declaredPurityPpt) })}</li>}
                  {above.has(j.id) && <li><Badge tone="warn">{t('jewels.aboveTested')}</Badge></li>}
                  {j.purityOverrideReason && <li className="text-warn-ink">{t('jewels.overrideLine', { reason: j.purityOverrideReason })}</li>}
                  {j.huid && <li>{t('jewels.huidLine', { huid: j.huid })}</li>}
                </ul>
                <div className="flex flex-wrap gap-2">
                  {j.photoKeys.length === 0 && <p className="text-sm text-muted">{t('jewels.noPhotos')}</p>}
                  {j.photoKeys.map((_, i) => (
                    <img
                      key={i}
                      src={`/appraisals/${a.id}/photos/${j.id}/${i + 1}`}
                      alt={t('jewels.photoAlt', { photo: i + 1, n: j.lineNo })}
                      width={96}
                      height={96}
                      loading="lazy"
                      className="h-24 w-24 rounded-lg border border-line object-cover"
                    />
                  ))}
                </div>
                {editable && (
                  <div className="space-y-3">
                    <PhotoUploader appraisalId={a.id} jewelId={j.id} lineNo={j.lineNo} />
                    <JewelActions appraisalId={a.id} jewel={j} purities={purities} categories={categories} />
                  </div>
                )}
              </li>
            ))}
          </ol>
        )}
      </Card>

      {editable && (
        <Card>
          <CardHeader title={t('jewels.add')} />
          <CardBody><JewelForm appraisalId={a.id} purities={purities} categories={categories} /></CardBody>
        </Card>
      )}

      {editable && (
        <Card>
          <CardHeader title={t('complete.title')} />
          <CardBody className="space-y-3">
            <p className="text-sm text-muted">{t('complete.hint')}</p>
            <CompleteForm appraisalId={a.id} version={a.version} disabled={a.jewels.length === 0} />
          </CardBody>
        </Card>
      )}

      {a.valuation && (
        <Card>
          <CardHeader title={t('summary.title')} />
          <CardBody className="space-y-4">
            <p className="text-sm text-muted">{t('summary.rateOf', { date: day(a.valuation.rateDate) })}</p>
            <div tabIndex={0} role="region" aria-label={t('summary.title')} className="overflow-x-auto focus-visible:outline-2 focus-visible:outline-accent">
              <table className="w-full text-sm" data-cards>
                <thead className="bg-sunken text-left text-xs uppercase text-muted">
                  <tr>
                    <th className="px-3 py-2">{t('summary.purity')}</th>
                    <th className="px-3 py-2 text-right">{t('summary.netWeight')}</th>
                    <th className="px-3 py-2 text-right">{t('summary.rate')}</th>
                    <th className="px-3 py-2 text-right">{t('summary.value')}</th>
                  </tr>
                </thead>
                <tbody>
                  {a.valuation.byPurity.map((p) => (
                    <tr key={p.purityPpt} className="border-t border-line">
                      <td data-label={t('summary.purity')} className="px-3 py-2">{purityLabel(p.purityPpt)}</td>
                      <td data-label={t('summary.netWeight')} className="px-3 py-2 text-right tabular-nums">{formatGrams(p.netMg)}</td>
                      <td data-label={t('summary.rate')} className="px-3 py-2 text-right"><Money paise={p.ratePaisePerGram} /></td>
                      <td data-label={t('summary.value')} className="px-3 py-2 text-right"><Money paise={p.valuePaise} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="flex flex-wrap items-baseline justify-between gap-2 rounded-lg bg-sunken px-4 py-3">
              <span className="text-sm text-muted">{t('summary.metalValue')} · {formatGrams(a.valuation.totalNetMg)}</span>
              <span className="text-2xl font-semibold"><Money paise={a.valuation.metalValuePaise} /></span>
            </div>
          </CardBody>
        </Card>
      )}

      {a.eligibility && (
        <Card>
          <CardHeader title={t('eligibility.title')} />
          <CardBody className="space-y-4">
            <Recommendation a={a} />
            {a.eligibility.schemes.length === 0 ? (
              <EmptyState title={t('eligibility.none')} />
            ) : (
              <div tabIndex={0} role="region" aria-label={t('eligibility.title')} className="overflow-x-auto focus-visible:outline-2 focus-visible:outline-accent">
                <table className="w-full text-sm" data-cards>
                  <thead className="bg-sunken text-left text-xs uppercase text-muted">
                    <tr>
                      <th className="px-3 py-2">{t('eligibility.scheme')}</th>
                      <th className="px-3 py-2 text-right">{t('eligibility.amount')}</th>
                      <th className="px-3 py-2 text-right">{t('eligibility.ltv')}</th>
                      <th className="px-3 py-2 text-right">{t('eligibility.maxLtv')}</th>
                      <th className="px-3 py-2">{t('eligibility.rate')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {a.eligibility.schemes.map((s) => {
                      const best = a.eligibility!.bestFit?.schemeId === s.schemeId && a.eligibility!.bestFit?.schemeVersion === s.schemeVersion;
                      return (
                        <tr key={`${s.schemeId}:${s.schemeVersion}`} className="border-t border-line">
                          <td data-label={t('eligibility.scheme')} className="px-3 py-2">
                            <span className="font-medium">{s.code}</span> · {s.name}
                            {best && <> <Badge tone="gold">{t('recommendation.badge')}</Badge></>}
                            {!s.eligible && (
                              <span className="block text-xs text-muted">
                                {t('eligibility.notEligible')}: {s.reasons.map((r) => t(`ineligible.${r}`)).join('; ')}
                              </span>
                            )}
                          </td>
                          <td data-label={t('eligibility.amount')} className="px-3 py-2 text-right font-medium">
                            {s.eligible ? <Money paise={s.eligiblePaise} /> : '—'}
                          </td>
                          <td data-label={t('eligibility.ltv')} className="px-3 py-2 text-right tabular-nums">
                            {s.eligible && s.ltvBps !== null ? formatBps(s.ltvBps) : '—'}
                          </td>
                          <td data-label={t('eligibility.maxLtv')} className="px-3 py-2 text-right tabular-nums">{s.maxLtvBps !== null ? formatBps(s.maxLtvBps) : '—'}</td>
                          <td data-label={t('eligibility.rate')} className="px-3 py-2 tabular-nums">{t(`eligibility.ratePer.${s.interestBasis}`, { rate: formatBps(s.rateBps) })}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
            <p className="text-xs text-muted">{t('eligibility.formulaNote')}</p>
          </CardBody>
        </Card>
      )}

      {a.status === 'COMPLETED' && canAppraise && mine && (
        <Card>
          <CardBody className="space-y-3">
            <p className="text-sm text-muted">{t('complete.reopenHint')}</p>
            <ReopenForm appraisalId={a.id} version={a.version} />
          </CardBody>
        </Card>
      )}

      {canWithdraw && (
        <Card>
          <CardHeader title={t('withdraw.title')} />
          <CardBody className="space-y-3">
            <p className="text-sm text-muted">{t('withdraw.hint')}</p>
            <WithdrawForm appraisalId={a.id} />
          </CardBody>
        </Card>
      )}

      {canCancel && (
        <Card>
          <CardHeader title={t('cancel.title')} />
          <CardBody><CancelForm appraisalId={a.id} /></CardBody>
        </Card>
      )}

      <Link href="/appraisals" className={buttonClass('ghost')}>{t('backToQueue')}</Link>
    </div>
  );
}

async function Recommendation({ a }: { a: AppraisalDetail }) {
  const t = await getTranslations('appraisal');
  const e = a.eligibility!;
  if (e.bestFitRule === null) return <Alert tone="info">{t('recommendation.noRule')}</Alert>;
  const fit = e.bestFit;
  const s = fit && e.schemes.find((x) => x.schemeId === fit.schemeId && x.schemeVersion === fit.schemeVersion);
  if (!fit || !s) return <Alert tone="warn">{t('recommendation.noneEligible')}</Alert>;
  return (
    <div className="rounded-lg border border-gold/40 bg-gold-soft px-4 py-3">
      <p className="text-xs uppercase tracking-wide text-gold-ink">{t('recommendation.title')}</p>
      <p className="text-lg font-semibold text-ink">{s.code} · {s.name} · <Money paise={s.eligiblePaise} /></p>
      <p className="text-sm text-ink">{t('recommendation.because', { reason: t(`bestFit.${fit.reason.code}`, fit.reason.params) })}</p>
    </div>
  );
}
