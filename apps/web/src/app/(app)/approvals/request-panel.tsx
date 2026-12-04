import Link from 'next/link';
import { FundingPanel } from './funding-panel';
import { goldLoanRequestHref } from '@/lib/loan-links';
import { getFormatter, getTranslations } from 'next-intl/server';
import type { Actor } from '@mmgc/platform';
import { requestTypeEntry, returnedHrefFor, type RequestDetail } from '@mmgc/workflow';
import { Alert, Badge, Money, buttonClass, type BadgeTone } from '@mmgc/ui';
import { humanStep } from '../admin/workflow/chain-preview';
import { CancelForm, CloseForm, DecideForm, ReassignForm, ResubmitForm, type ReassignOption } from './request-forms';
import { RequestTypeSummary } from './request-summaries';

const STATE_TONE: Record<RequestDetail['plannedSteps'][number]['state'], BadgeTone> = { DONE: 'ok', CURRENT: 'gold', WAITING: 'neutral', SKIPPED: 'neutral' };

/** The detail of one request in the Approvals side panel (server-rendered; forms are client components). */
export async function RequestPanel({ r, people, roles, actor }: { r: RequestDetail; people: ReassignOption[]; roles: ReassignOption[]; actor: Actor }) {
  const t = await getTranslations('workflow');
  const tAll = await getTranslations();
  const format = await getFormatter();
  const step = (code: string | null) => (code ? (t.has(`steps.${code}`) ? t(`steps.${code}`) : humanStep(code)) : '');
  const when = (d: Date) => format.dateTime(d, { dateStyle: 'medium', timeStyle: 'short' });
  const who = r.assigneeName ?? (r.assigneeRole ? tAll(`roles.${r.assigneeRole}`) : '');
  const isPayout = r.currentStepKind === 'PAYOUT_PREPARE' || r.currentStepKind === 'PAYOUT_CHECK';
  const target = { requestId: r.id, version: r.version };
  const section = (title: string, children: React.ReactNode, id?: string) => (
    <section className="space-y-2" aria-labelledby={id}>
      <h3 id={id} className="text-sm font-semibold uppercase tracking-wide text-muted">{title}</h3>
      {children}
    </section>
  );

  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <p className="flex flex-wrap items-center gap-2">
          <span className="font-semibold tabular-nums">{r.ref}</span>
          <Badge tone="navy">{t.has(`requestTypes.${r.type}`) ? t(`requestTypes.${r.type}`) : r.type}</Badge>
          <Badge tone={r.status === 'PENDING' ? 'gold' : r.status === 'COMPLETED' ? 'ok' : r.status === 'RETURNED' ? 'warn' : 'neutral'}>{t(`status.${r.status}`)}</Badge>
        </p>
        <p className="text-sm">
          {r.customerCid ? (
            <Link href={`/customers/${r.customerCid}`} className="inline-flex min-h-11 items-center font-medium text-accent underline-offset-2 hover:underline">
              {r.customerName} · {r.customerCid}
            </Link>
          ) : r.subjectType === 'IPM_MEMBER' && r.subjectId ? (
            <Link href={`/funding/ipm-members/${r.subjectId}`} className="inline-flex min-h-11 items-center font-medium text-accent underline-offset-2 hover:underline">
              {r.customerName}
            </Link>
          ) : r.customerName}
        </p>
        <p className="text-sm text-muted">{t('panel.raisedBy', { name: r.raisedByName, date: when(r.raisedAt) })}</p>
        <p className="text-xs text-muted">{t('panel.round', { round: r.round })} · {t('panel.chainVersion', { version: r.chainVersion })}</p>
      </div>

      {section(t('panel.summary'), (
        <>
          {r.amountPaise !== null && r.type !== 'GOLD_LOAN' && <p className="text-lg font-semibold"><Money paise={r.amountPaise} /></p>}
          <RequestTypeSummary requestId={r.id} type={r.type} data={r.data} appraisalId={r.appraisalId} actor={actor} />
          <FundingPanel r={r} />
        </>
      ), `sum-${r.id}`)}

      {r.status === 'PENDING' && (
        <div className="space-y-1 rounded-lg border border-line bg-sunken p-3 text-sm">
          <p className="font-medium">{step(r.currentStep)} · {t('panel.assignedTo', { who })}</p>
          {r.stepStartedAt && <p className="text-muted">{t('panel.stepStarted')}: {when(r.stepStartedAt)}</p>}
          {r.slaDueAt && (
            <p className="flex flex-wrap items-center gap-2 text-muted">
              {t('panel.deadline')}: {when(r.slaDueAt)}
              {r.slaDueAt.getTime() < Date.now() && <Badge tone="danger">{t('overdue')}</Badge>}
              {r.escalationLevel > 0 && <Badge tone="warn">{t(`escalation.${r.escalationLevel as 1 | 2 | 3}`)}</Badge>}
            </p>
          )}
        </div>
      )}

      {r.status === 'PENDING' && (
        isPayout ? (
          <div className="space-y-2">
            <Alert tone="info">{t('panel.payoutStep')}</Alert>
            <Link href="/accounts/payouts" className={buttonClass('secondary')}>{t('panel.openPayouts')}</Link>
          </div>
        ) : r.can.decide && (r.type === 'TAKEOVER' || r.type === 'TAKEOVER_FUNDING') ? (
          <p className="text-sm text-muted">{t('panel.decideInSummary')}</p>
        ) : r.can.decide ? (
          section(t('decide.title'), <DecideForm {...target} />, `dec-${r.id}`)
        ) : (
          <p className="text-sm text-muted">{t('panel.cannotDecide')}</p>
        )
      )}

      {r.can.resubmit && section(t('resubmit.title'), (
        <div className="space-y-3">
          <p className="text-sm text-muted">{t('resubmit.body')}</p>
          {/* A gold loan is sent again from the journey (decision 30 Nov): its screen re-runs the submit checks with their
              warnings (gold rate, scheme version, flagged customer) and lets staff choose another appraisal. */}
          {r.type === 'GOLD_LOAN' ? (
            <Link href={goldLoanRequestHref(r.id)} className={buttonClass('primary')}>{t('resubmit.openJourney')}</Link>
          ) : requestTypeEntry(r.type).resubmit === 'OWN_SERVICE' ? (
            // Stage 3b: sent again from the type's own screen (it re-runs its checks).
            <Link href={returnedHrefFor(r.type, r.id)} className={buttonClass('primary')}>{t('resubmit.openOwnScreen')}</Link>
          ) : (
            <ResubmitForm {...target} />
          )}
        </div>
      ), `res-${r.id}`)}

      {r.can.reassign && section(t('reassign.title'), <ReassignForm {...target} people={people} roles={roles} />, `ras-${r.id}`)}

      {section(t('panel.steps'), (
        <ol className="space-y-1">
          {r.plannedSteps.map((s, i) => (
            <li key={s.code} className="flex items-center justify-between gap-3 text-sm">
              <span><span className="tabular-nums text-muted">{i + 1}.</span> {step(s.code)} <span className="text-muted">· {tAll(`roles.${s.assigneeRole}`)}</span></span>
              <Badge tone={STATE_TONE[s.state]}>{t(`panel.stepState.${s.state}`)}</Badge>
            </li>
          ))}
        </ol>
      ), `steps-${r.id}`)}

      {section(t('panel.history'), (
        <ol className="space-y-2">
          {[...r.history].reverse().map((h) => (
            <li key={h.seq} className="border-l-2 border-line pl-3 text-sm">
              <p className="font-medium">
                {t(`history.${h.action}`)}
                {(h.fromStep ?? h.toStep) && <span className="font-normal text-muted"> · {step(h.fromStep ?? h.toStep)}</span>}
              </p>
              <p className="text-xs text-muted">{h.actorName ?? t('panel.bySystem')} · {when(h.at)} · {t('panel.round', { round: h.round })}</p>
              {h.reason && <p className="mt-1 whitespace-pre-line">{h.reason}</p>}
            </li>
          ))}
        </ol>
      ), `hist-${r.id}`)}

      {r.can.cancel && section(t('cancel.title'), <CancelForm {...target} />, `can-${r.id}`)}
      {r.can.close && section(t('close.title'), <CloseForm {...target} />, `close-${r.id}`)}
    </div>
  );
}
