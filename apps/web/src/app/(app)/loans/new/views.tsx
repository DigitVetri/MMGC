// Owner: 3a track F. Server views of the gold-loan journey: service picker, customer, appraisal hand-off, choice, status.
import Link from 'next/link';
import { getFormatter, getTranslations } from 'next-intl/server';
import { Banknote, Gem, type LucideIcon, Bike, ArrowLeftRight, RefreshCw, Scale, ShoppingBag, Unlock, Wallet } from 'lucide-react';
import { formatGrams, formatINR, goldLoanRequestDataSchema } from '@mmgc/domain';
import {
  findJourneyCustomer, getJourneyAppraisal, goldLoanChecklist, journeyDocumentsOnFile, journeySchemeTerms, listJourneyAppraisals,
  type JourneyAppraisal,
} from '@mmgc/lending';
import { NotFoundError, can } from '@mmgc/platform';
import { Alert, Badge, Card, CardBody, CardHeader, buttonClass, cn, type BadgeTone } from '@mmgc/ui';
import { getRequest, type RequestDetail } from '@mmgc/workflow';
import { goldLoanAppraisalHref, loanHref, newLoanHref } from '@/lib/loan-links';
import { getDb } from '@/server/db';
import type { CurrentUser } from '@/server/session';
import { ChoiceSteps, type ChoiceAppraisal } from './choice-steps';
import { CancelRequestForm, CheckAgainButton, CustomerLookupForm, RequestAppraisalForm } from './journey-forms';
import { JOURNEY_STEPS, schemeKey, type ChecklistItem, type ChoiceState, type JourneyStep, type SchemeOffer } from './journey-model';

// ---------- "What does the customer want?" ----------

const LATER: { key: string; icon: LucideIcon; stage: '3b' | '5' }[] = [
  { key: 'interestPayment', icon: Wallet, stage: '3b' },
  { key: 'topUp', icon: Banknote, stage: '3b' },
  { key: 'partRelease', icon: Unlock, stage: '3b' },
  { key: 'closure', icon: Scale, stage: '3b' },
  { key: 'renewal', icon: RefreshCw, stage: '3b' },
  { key: 'goldPurchase', icon: ShoppingBag, stage: '3b' },
  { key: 'vehicleLoan', icon: Bike, stage: '3b' },
  { key: 'takeover', icon: ArrowLeftRight, stage: '5' },
];

export async function ServicePicker() {
  const t = await getTranslations('goldLoan');
  return (
    <div className="space-y-4">
      <Link
        href="/loans/new?service=gold"
        className="flex min-h-20 items-center gap-4 rounded-xl border-2 border-navy bg-surface p-4 hover:bg-navy-soft focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
      >
        <span className="grid size-12 shrink-0 place-items-center rounded-full bg-gold-soft text-gold-ink" aria-hidden><Gem className="size-6" /></span>
        <span>
          <span className="block font-serif text-xl text-ink">{t('services.goldLoan')}</span>
          <span className="block text-sm text-muted">{t('services.goldLoanBody')}</span>
        </span>
      </Link>
      <section aria-labelledby="later-services">
        <h2 id="later-services" className="mb-2 text-sm font-medium text-muted">{t('services.laterTitle')}</h2>
        <ul className="grid gap-2 sm:grid-cols-2">
          {LATER.map(({ key, icon: Icon, stage }) => (
            <li key={key} className="flex min-h-14 items-center gap-3 rounded-lg border border-line bg-sunken px-3 py-2 text-muted" aria-disabled="true">
              <Icon className="size-5 shrink-0" aria-hidden />
              <span className="flex-1 text-sm text-ink">{t(`services.${key}`)}</span>
              <Badge>{t('services.comingIn', { stage })}</Badge>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

// ---------- Step indicator ----------

export async function JourneySteps({ current }: { current: JourneyStep }) {
  const t = await getTranslations('goldLoan');
  const at = JOURNEY_STEPS.indexOf(current);
  return (
    <nav aria-label={t('stepsLabel')}>
      <ol className="flex flex-wrap gap-x-3 gap-y-1 text-sm">
        {JOURNEY_STEPS.map((s, i) => (
          <li key={s} aria-current={i === at ? 'step' : undefined} className={cn('flex items-center gap-1.5', i === at ? 'font-semibold text-ink' : i < at ? 'text-ink' : 'text-muted')}>
            <span className={cn('grid size-6 place-items-center rounded-full text-xs tabular-nums', i <= at ? 'bg-navy text-on-navy' : 'bg-sunken')} aria-hidden>{i + 1}</span>
            {t(`steps.${s}`)}
          </li>
        ))}
      </ol>
    </nav>
  );
}

export async function NotFoundView({ what }: { what: 'request' | 'appraisal' | 'customer' }) {
  const t = await getTranslations('goldLoan');
  return (
    <div className="space-y-3">
      <Alert tone="danger">{t(`notFound.${what}`)}</Alert>
      <Link href="/loans/new" className={buttonClass('secondary')}>{t('startOver')}</Link>
    </div>
  );
}

// ---------- Customer ----------

export async function CustomerView() {
  const t = await getTranslations('goldLoan');
  return (
    <div className="space-y-4">
      <JourneySteps current="customer" />
      <Card>
        <CardHeader title={t('customer.title')} />
        <CardBody className="space-y-4">
          <CustomerLookupForm />
          <p className="text-sm text-muted">
            {t('customer.newHint')}{' '}
            <Link href="/customers/new" className="inline-flex min-h-11 items-center font-medium text-accent underline sm:min-h-0">{t('customer.register')}</Link>
          </p>
        </CardBody>
      </Card>
    </div>
  );
}

async function CustomerCard({ customer }: { customer: { fullName: string; cid: string; branchName: string } }) {
  const t = await getTranslations('goldLoan');
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-surface px-4 py-3">
      <div>
        <p className="font-medium text-ink">{customer.fullName}</p>
        <p className="text-sm tabular-nums text-muted">{customer.cid} · {customer.branchName}</p>
      </div>
      <Link href="/loans/new?service=gold" className={buttonClass('ghost', 'sm')}>{t('customer.change')}</Link>
    </div>
  );
}

async function loadOrNull<T>(fn: () => Promise<T>): Promise<T | null> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof NotFoundError) return null;
    throw e;
  }
}

// ---------- Appraisal hand-off ----------

export async function AppraisalView({ user, customerId }: { user: CurrentUser; customerId: string }) {
  const t = await getTranslations('goldLoan');
  const format = await getFormatter();
  const db = getDb();
  const customer = await loadOrNull(() => findJourneyCustomer(db, user.actor, customerId));
  if (!customer) return <NotFoundView what="customer" />;
  const rows = await listJourneyAppraisals(db, user.actor, customer.id);
  const done = rows.filter((r) => r.status === 'COMPLETED');
  const open = rows.filter((r) => r.status === 'DRAFT');
  return (
    <div className="space-y-4">
      <JourneySteps current="appraisal" />
      <CustomerCard customer={customer} />
      <Card>
        <CardHeader title={t('appraisal.title')} />
        <CardBody className="space-y-4">
          {rows.length === 0 && <p className="text-sm text-muted">{t('appraisal.none')}</p>}
          {done.length > 0 && (
            <ul className="space-y-2">
              {done.map((a) => (
                <li key={a.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line p-3">
                  <div>
                    <p className="font-medium text-ink">
                      {t('appraisal.completedOn', { when: a.completedAt ? format.dateTime(a.completedAt, { dateStyle: 'medium', timeStyle: 'short' }) : '—' })}
                    </p>
                    <p className="text-sm tabular-nums text-muted">
                      {t('appraisal.summary', {
                        count: a.jewelCount, weight: formatGrams(a.totalNetMg ?? 0), value: formatINR(a.metalValuePaise ?? 0n), date: a.rateDate ?? '—',
                      })}
                    </p>
                    {a.appraiserName && <p className="text-xs text-muted">{t('appraisal.by', { name: a.appraiserName })}</p>}
                  </div>
                  <Link href={goldLoanAppraisalHref(a.id)} className={buttonClass()}>{t('appraisal.use')}</Link>
                </li>
              ))}
            </ul>
          )}
          {open.length > 0 && (
            <ul className="space-y-2" aria-live="polite">
              {open.map((a) => (
                <li key={a.id} className="flex flex-wrap items-center gap-2 rounded-lg border border-dashed border-line p-3">
                  <Badge tone={a.waiting ? 'warn' : 'navy'}>{t(a.waiting ? 'appraisal.waitingBadge' : 'appraisal.inProgressBadge')}</Badge>
                  <span className="text-sm text-ink">
                    {a.waiting
                      ? t('appraisal.waitingSince', { when: format.relativeTime(a.createdAt) })
                      : t('appraisal.inProgress', { name: a.appraiserName ?? '—', count: a.jewelCount })}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {open.length > 0 && <p className="text-sm text-muted">{t('appraisal.notifyHint')}</p>}
          <div className="flex flex-wrap items-start gap-2">
            {open.length > 0 && <CheckAgainButton />}
            {open.length === 0 && <RequestAppraisalForm customerId={customer.id} again={done.length > 0} />}
          </div>
        </CardBody>
      </Card>
    </div>
  );
}

// ---------- Scheme, amount, documents, review ----------

async function choiceData(user: CurrentUser, a: JourneyAppraisal) {
  const db = getDb();
  const e = a.eligibility!;
  const [terms, template, onFile] = await Promise.all([
    journeySchemeTerms(db, e.schemes),
    goldLoanChecklist(db),
    journeyDocumentsOnFile(db, user.actor, a.customerId),
  ]);
  const offers: SchemeOffer[] = e.schemes.map((s) => {
    const term = terms.find((x) => x.schemeId === s.schemeId && x.schemeVersion === s.schemeVersion);
    return {
      key: schemeKey(s.schemeId, s.schemeVersion), schemeId: s.schemeId, schemeVersion: s.schemeVersion, code: s.code, name: s.name,
      eligible: s.eligible, reasons: s.reasons, eligiblePaise: s.eligiblePaise, ltvBps: s.ltvBps, maxLtvBps: s.maxLtvBps, rateBps: s.rateBps,
      interestBasis: s.interestBasis, best: e.bestFit !== null && e.bestFit.schemeId === s.schemeId && e.bestFit.schemeVersion === s.schemeVersion,
      inactive: term ? !term.active : false,
      minAmountPaise: term?.minAmountPaise?.toString() ?? null, maxAmountPaise: term?.maxAmountPaise?.toString() ?? null, tenure: term?.tenure ?? null,
    };
  });
  const onFileSet = new Set<string>(onFile);
  const items: ChecklistItem[] = (template?.items ?? []).map((i) => ({
    code: i.code, label: i.label, required: i.required, onFile: i.documentType !== null && onFileSet.has(i.documentType),
  }));
  const appraisal: ChoiceAppraisal = {
    id: a.id, jewelCount: a.jewelCount, totalNetMg: a.valuation?.totalNetMg ?? 0, metalValuePaise: a.valuation?.metalValuePaise ?? '0',
    rateDate: a.valuation?.rateDate ?? '—', appraiserName: a.appraiserName, bestFitRuleSet: e.bestFitRule !== null,
    bestFitReason: e.bestFit ? { code: e.bestFit.reason.code, params: e.bestFit.reason.params } : null,
  };
  return { offers, checklist: template ? { label: template.label, items } : null, appraisal };
}

export async function ChoiceView({ user, appraisalId }: { user: CurrentUser; appraisalId: string }) {
  const t = await getTranslations('goldLoan');
  const db = getDb();
  const a = await loadOrNull(() => getJourneyAppraisal(db, user.actor, appraisalId));
  if (!a) return <NotFoundView what="appraisal" />;
  const customer = await findJourneyCustomer(db, user.actor, a.customerId);
  if (a.status !== 'COMPLETED' || !a.eligibility) {
    return (
      <div className="space-y-4">
        <JourneySteps current="appraisal" />
        <CustomerCard customer={customer} />
        <Alert tone={a.status === 'DRAFT' ? 'info' : 'warn'}>{t(`appraisal.notReady.${a.status}`)}</Alert>
        <div className="flex flex-wrap gap-2">
          {a.status === 'DRAFT' && <CheckAgainButton />}
          <Link href={newLoanHref(customer.id)} className={buttonClass('secondary')}>{t('appraisal.backToCustomer')}</Link>
        </div>
      </div>
    );
  }
  const data = await choiceData(user, a);
  return (
    <div className="space-y-4">
      <JourneySteps current="scheme" />
      <CustomerCard customer={customer} />
      <ChoiceSteps
        mode={{ kind: 'submit', appraisalId: a.id }}
        staffId={user.actor.staffId}
        customer={{ name: customer.fullName, cid: customer.cid }}
        {...data}
      />
    </div>
  );
}

// ---------- Status timeline (after submit) ----------

const STATUS_TONE: Record<RequestDetail['status'], BadgeTone> = {
  PENDING: 'navy', RETURNED: 'warn', COMPLETED: 'ok', REJECTED: 'danger', CANCELLED: 'neutral',
};
const STEP_TONE = { DONE: 'ok', CURRENT: 'navy', WAITING: 'neutral', SKIPPED: 'neutral' } as const;

export async function RequestStatusView({ user, requestId }: { user: CurrentUser; requestId: string }) {
  const t = await getTranslations('goldLoan');
  const tr = await getTranslations('roles');
  const format = await getFormatter();
  const db = getDb();
  const r = await loadOrNull(() => getRequest(db, user.actor, requestId));
  if (!r || r.type !== 'GOLD_LOAN') return <NotFoundView what="request" />;
  const data = goldLoanRequestDataSchema.safeParse(r.data);
  const when = (d: Date) => format.dateTime(d, { dateStyle: 'medium', timeStyle: 'short' });
  const lastReturn = [...r.history].reverse().find((h) => h.action === 'RETURNED' || h.action === 'REJECTED');
  const mine = r.raisedBy === user.actor.staffId;

  let resubmit: { appraisal: JourneyAppraisal; initial: ChoiceState } | null = null;
  if (r.status === 'RETURNED' && r.can.resubmit && data.success && can(user.actor, 'requests.raise', { branchId: r.branchId })) {
    const a = await loadOrNull(() => getJourneyAppraisal(db, user.actor, data.data.appraisalId));
    if (a?.eligibility) {
      resubmit = {
        appraisal: a,
        initial: {
          schemeKey: schemeKey(data.data.schemeId, data.data.schemeVersion),
          reason: data.data.schemeChoiceReason ?? '',
          amount: formatINR(BigInt(data.data.amountPaise), { symbol: false }),
          checklist: Object.fromEntries(data.data.checklist.map((c) => [c.itemCode, { status: c.status, note: c.note ?? '' }])),
        },
      };
    }
  }

  return (
    <div className="space-y-4">
      <Card>
        <CardBody className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="font-serif text-xl tabular-nums text-ink">{r.ref}</h2>
            <Badge tone={STATUS_TONE[r.status]}>{t(`status.statuses.${r.status}`)}</Badge>
          </div>
          <p className="text-ink">
            {r.customerName} · <span className="tabular-nums">{r.customerCid}</span>
            {r.amountPaise !== null && <> · <span className="font-semibold tabular-nums">{formatINR(r.amountPaise)}</span></>}
          </p>
          <p className="text-sm text-muted">{t('status.raised', { name: r.raisedByName, when: when(r.raisedAt) })}</p>
        </CardBody>
      </Card>

      {r.status === 'RETURNED' && lastReturn?.reason && <Alert tone="warn">{t('status.returnedReason', { reason: lastReturn.reason })}</Alert>}
      {r.status === 'REJECTED' && lastReturn?.reason && <Alert tone="danger">{t('status.rejectedReason', { reason: lastReturn.reason })}</Alert>}
      {r.status === 'COMPLETED' && r.loanId && (
        <Alert tone="ok">
          {t('status.booked')}{' '}
          <Link href={loanHref(r.loanId)} className="inline-flex min-h-11 items-center font-medium underline sm:min-h-0">{t('status.openLoan')}</Link>
        </Alert>
      )}

      <Card>
        <CardHeader title={t('status.timeline')} />
        <CardBody>
          <ol className="space-y-3">
            <li className="flex gap-3">
              <Badge tone="ok">{t('status.stepStates.DONE')}</Badge>
              <div><p className="font-medium text-ink">{t('status.submitted')}</p><p className="text-sm text-muted">{when(r.raisedAt)}</p></div>
            </li>
            {r.plannedSteps.map((s) => (
              <li key={s.code} className="flex gap-3" aria-current={s.state === 'CURRENT' ? 'step' : undefined}>
                <Badge tone={STEP_TONE[s.state]}>{t(`status.stepStates.${s.state}`)}</Badge>
                <div>
                  <p className={cn('font-medium', s.state === 'SKIPPED' ? 'text-muted line-through' : 'text-ink')}>
                    {t(`status.stepKinds.${s.kind}`, { role: tr(s.assigneeRole) })}
                  </p>
                  {s.state === 'CURRENT' && r.status === 'PENDING' && (
                    <p className="text-sm text-muted">
                      {r.assigneeName ? t('status.with', { name: r.assigneeName }) : t('status.withRole', { role: tr(r.assigneeRole ?? s.assigneeRole) })}
                      {r.slaDueAt && <> · {t('status.due', { when: format.relativeTime(r.slaDueAt) })}</>}
                    </p>
                  )}
                </div>
              </li>
            ))}
            <li className="flex gap-3">
              <Badge tone={r.loanId ? 'ok' : 'neutral'}>{t(r.loanId ? 'status.stepStates.DONE' : 'status.stepStates.WAITING')}</Badge>
              <p className="font-medium text-ink">{t('status.loanBooked')}</p>
            </li>
          </ol>
        </CardBody>
      </Card>

      {resubmit && (
        <section aria-labelledby="resubmit-title" className="space-y-3">
          <h2 id="resubmit-title" className="font-serif text-xl text-ink">{t('status.fixAndResubmit')}</h2>
          <ChoiceSteps
            mode={{ kind: 'resubmit', requestId: r.id, ref: r.ref, expectedVersion: r.version, initial: resubmit.initial }}
            staffId={user.actor.staffId}
            customer={{ name: r.customerName, cid: r.customerCid }}
            {...await choiceData(user, resubmit.appraisal)}
          />
        </section>
      )}
      {r.can.cancel && mine && (r.status === 'PENDING' || r.status === 'RETURNED') && <CancelRequestForm requestId={r.id} expectedVersion={r.version} />}

      {r.history.length > 0 && (
        <Card>
          <CardHeader title={t('status.history')} />
          <ul className="divide-y divide-line">
            {r.history.map((h) => (
              <li key={h.seq} className="px-4 py-2 text-sm">
                <p className="text-ink">{t(`status.actions.${h.action}`)} · {h.actorName ?? t('status.system')}</p>
                <p className="text-muted">{when(h.at)}{h.reason && <> · {h.reason}</>}</p>
              </li>
            ))}
          </ul>
        </Card>
      )}
      <Link href="/loans/new" className={buttonClass('secondary')}>{t('startAnother')}</Link>
    </div>
  );
}
