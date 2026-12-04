'use client';
// Owner: 3a track F. Scheme → amount → documents → review, on one screen with an autosaved draft (phone first).
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { formatBps, formatGrams, formatINR, type ChecklistStatus } from '@mmgc/domain';
import { Alert, Badge, Button, Card, CardBody, Field, Input, Textarea, cn } from '@mmgc/ui';
import { ConfirmButton } from '@/components/confirm-button';
import { useFormAction } from '@/components/use-form-action';
import { IDLE, type ActionState } from '@/lib/action-state';
import { goldLoanRequestHref } from '@/lib/loan-links';
import { resubmitGoldLoanAction, submitGoldLoanAction } from './actions';
import { browserDraftStorage, clearDraft, loadDraft, purgeOtherStaffDrafts, saveDraft } from './draft';
import {
  CHOICE_STEPS, amountLtvBps, amountPaise, checklistPayload, draftScope, fieldsChangedBy, initialChoice, offerUsable, stepForField, stepProblems,
  type ChecklistItem, type ChoiceMode, type ChoiceState, type ChoiceStep, type SchemeOffer,
} from './journey-model';
import { JourneyStepper } from './journey-stepper';

export type { ChoiceMode } from './journey-model';

export interface ChoiceAppraisal {
  id: string;
  jewelCount: number;
  totalNetMg: number;
  metalValuePaise: string;
  rateDate: string;
  appraiserName: string | null;
  /** The MD has chosen a best-fit rule (otherwise there is no recommendation). */
  bestFitRuleSet: boolean;
  bestFitReason: { code: string; params: Record<string, string | number> } | null;
}

const STATUSES: ChecklistStatus[] = ['WITH_US', 'WITH_CUSTOMER', 'NOT_MARKED'];
const rupees = (paise: string | bigint) => formatINR(typeof paise === 'bigint' ? paise : BigInt(paise));

export function ChoiceSteps({
  mode, staffId, customer, appraisal, offers, checklist, headingLevel = 2, flagged = null,
}: {
  mode: ChoiceMode;
  staffId: string;
  customer: { name: string; cid: string };
  appraisal: ChoiceAppraisal;
  offers: SchemeOffer[];
  checklist: { label: string; items: ChecklistItem[] } | null;
  /** 3 when the steps sit under the page's own section heading (resubmit). */
  headingLevel?: 2 | 3;
  /** Decision 30 Nov: the MD's flagged-customer policy and the customer's flags (shown on the review step). */
  flagged?: { policy: 'BLOCK' | 'WARN' | 'UNSET'; flags: string[] } | null;
}) {
  const t = useTranslations('goldLoan');
  const tc = useTranslations('common');
  const router = useRouter();
  const items = useMemo(() => checklist?.items ?? [], [checklist]);
  // The draft is tied to the version it was made on: a newer appraisal or request version starts clean.
  const scope = draftScope(mode);
  const [step, setStep] = useState<ChoiceStep>('scheme');
  const [choice, setChoice] = useState<ChoiceState>(() => (mode.kind === 'resubmit' ? mode.initial : initialChoice(offers, items)));
  const [shown, setShown] = useState<Partial<Record<ChoiceStep, boolean>>>({});
  const [restored, setRestored] = useState(false);
  /** Saved only after the user changed something (never on mount or restore). */
  const dirty = useRef(false);
  const headingRef = useRef<HTMLHeadingElement>(null);

  // Restore this staff member's draft once, after hydration; drop other people's drafts.
  useEffect(() => {
    const storage = browserDraftStorage();
    purgeOtherStaffDrafts(storage, staffId);
    const d = loadDraft(storage, staffId, scope);
    if (d) {
      setChoice((c) => ({ ...c, ...d.state, checklist: { ...c.checklist, ...d.state.checklist } }));
      setStep(d.step);
      setRestored(true);
    }
  }, [staffId, scope]);
  useEffect(() => {
    if (dirty.current) saveDraft(browserDraftStorage(), staffId, scope, step, choice);
  }, [staffId, scope, step, choice]);

  const action = mode.kind === 'submit' ? submitGoldLoanAction : resubmitGoldLoanAction;
  const { state, pending, onSubmit } = useFormAction(action, IDLE as ActionState<{ requestId: string; ref: string }>);
  useEffect(() => {
    if (state.status === 'ok' && state.data) {
      clearDraft(browserDraftStorage(), staffId, scope);
      router.push(goldLoanRequestHref(state.data.requestId));
    }
  }, [state, staffId, scope, router]);
  // A field's server error disappears as soon as the user changes that field.
  const [cleared, setCleared] = useState<{ for: unknown; fields: Set<string> }>({ for: null, fields: new Set() });
  const clearedFields = cleared.for === state ? cleared.fields : new Set<string>();
  const serverErrors = Object.fromEntries(
    Object.entries(state.status === 'error' ? state.fieldErrors ?? {} : {}).filter(([k]) => !clearedFields.has(k)),
  );

  const offer = offers.find((o) => o.key === choice.schemeKey) ?? null;
  const hasBest = offers.some((o) => o.best);
  const amount = amountPaise(choice.amount);
  const ltv = amountLtvBps(amount, appraisal.metalValuePaise);
  const problems = (s: ChoiceStep) => stepProblems(s, choice, offers, items);
  const errorFor = (s: ChoiceStep, field: string): string | undefined => {
    if (serverErrors[field]) return serverErrors[field];
    const key = shown[s] ? problems(s)[field] : undefined;
    return key ? t(`problems.${key}`) : undefined;
  };
  const touch = useCallback((fields: string[]) => {
    dirty.current = true;
    if (fields.length > 0) setCleared((c) => ({ for: state, fields: new Set([...(c.for === state ? c.fields : []), ...fields]) }));
  }, [state]);
  const update = (patch: Partial<ChoiceState>) => {
    touch(fieldsChangedBy(patch));
    setChoice((c) => ({ ...c, ...patch }));
  };
  const setItem = (code: string, patch: Partial<{ status: ChecklistStatus; note: string }>) => {
    touch([`checklist.${code}`]);
    setChoice((c) => ({ ...c, checklist: { ...c.checklist, [code]: { status: 'NOT_MARKED', note: '', ...c.checklist[code], ...patch } } }));
  };

  const index = CHOICE_STEPS.indexOf(step);
  const go = (s: ChoiceStep) => {
    touch([]);
    setStep(s);
    requestAnimationFrame(() => headingRef.current?.focus());
  };
  const next = () => {
    if (Object.keys(problems(step)).length > 0) {
      setShown((x) => ({ ...x, [step]: true }));
      // Never a disabled control (an ineligible scheme's radio).
      requestAnimationFrame(() => document.querySelector<HTMLElement>('[aria-invalid="true"]:not(:disabled)')?.focus());
      return;
    }
    go(CHOICE_STEPS[index + 1]!);
  };
  const startAgain = () => {
    clearDraft(browserDraftStorage(), staffId, scope);
    dirty.current = false;
    setChoice(mode.kind === 'resubmit' ? mode.initial : initialChoice(offers, items));
    setShown({});
    setRestored(false);
    setStep('scheme');
    requestAnimationFrame(() => headingRef.current?.focus());
  };

  const reviewProblems = Object.entries({ ...problems('review'), ...Object.fromEntries(Object.keys(serverErrors).map((k) => [k, ''])) });
  const Heading = headingLevel === 3 ? 'h3' : 'h2';
  const schemeError = errorFor('scheme', 'schemeId');

  return (
    <div className="space-y-4">
      <JourneyStepper current={step} onGo={go} />

      {restored && (
        <Alert tone="info">
          <span className="mr-2">{t('choice.draftRestored')}</span>
          <button type="button" onClick={startAgain} className="min-h-11 font-medium underline sm:min-h-0">{t('choice.startAgain')}</button>
        </Alert>
      )}

      <Card>
        <CardBody className="space-y-4">
          <Heading ref={headingRef} tabIndex={-1} className="font-serif text-xl text-ink focus:outline-none">{t(`choice.titles.${step}`)}</Heading>

          {step === 'scheme' && (
            <div className="space-y-3">
              {!appraisal.bestFitRuleSet && <Alert tone="info">{t('choice.noRecommendationRule')}</Alert>}
              <fieldset className="space-y-2" aria-describedby={schemeError ? 'scheme-error' : undefined}>
                <legend className="sr-only">{t('choice.titles.scheme')}</legend>
                {offers.length === 0 && <Alert tone="warn">{t('choice.noSchemes')}</Alert>}
                {offers.map((o) => {
                  const usable = offerUsable(o);
                  const id = `scheme-${o.key}`;
                  return (
                    <label
                      key={o.key}
                      htmlFor={id}
                      className={cn(
                        'flex min-h-11 gap-3 rounded-lg border p-3',
                        choice.schemeKey === o.key ? 'border-navy bg-navy-soft' : 'border-line',
                        usable ? 'cursor-pointer' : 'opacity-70',
                      )}
                    >
                      <input
                        id={id} type="radio" name="scheme" value={o.key} disabled={!usable} checked={choice.schemeKey === o.key}
                        onChange={() => update({ schemeKey: o.key })} className="mt-1 size-5 shrink-0"
                        aria-invalid={usable && !!schemeError}
                      />
                      <span className="min-w-0 flex-1 space-y-1">
                        <span className="flex flex-wrap items-center gap-2">
                          <span className="font-medium text-ink">{o.name}</span>
                          <span className="text-xs text-muted">{o.code} · {t('choice.version', { version: o.schemeVersion })}</span>
                          {o.best && <Badge tone="gold">{t('choice.recommended')}</Badge>}
                          {o.inactive && <Badge tone="neutral">{t('choice.switchedOff')}</Badge>}
                          {o.superseded && <Badge tone="warn">{t('choice.changedSince')}</Badge>}
                        </span>
                        <span className="block text-sm tabular-nums text-muted">
                          {t(o.interestBasis === 'MONTHLY_RATE' ? 'choice.ratePerMonth' : 'choice.ratePerYear', { rate: formatBps(o.rateBps) })}
                          {o.tenure && <> · {t(o.tenure.unit === 'MONTHS' ? 'choice.tenureMonths' : 'choice.tenureDays', { count: o.tenure.count })}</>}
                        </span>
                        {o.eligible ? (
                          <span className="block text-sm tabular-nums text-ink">
                            {t('choice.eligibleUpTo', { amount: rupees(o.eligiblePaise) })}
                            {o.ltvBps !== null && <> · {t('choice.ltvAt', { ltv: formatBps(o.ltvBps), max: o.maxLtvBps === null ? '—' : formatBps(o.maxLtvBps) })}</>}
                          </span>
                        ) : (
                          <span className="block text-sm text-danger">
                            {t('choice.notEligible')}: {o.reasons.map((r) => t(`ineligible.${r}`)).join(', ')}
                          </span>
                        )}
                        {o.superseded && <span className="block text-sm text-ink">{t('choice.changedSinceHint')}</span>}
                        {o.best && appraisal.bestFitReason && (
                          <span className="block text-xs text-muted">{t(`bestFit.${appraisal.bestFitReason.code}`, appraisal.bestFitReason.params)}</span>
                        )}
                      </span>
                    </label>
                  );
                })}
              </fieldset>
              {schemeError && <p id="scheme-error" className="text-sm text-danger" role="alert">{schemeError}</p>}
              {hasBest && offer && !offer.best && (
                <Field label={t('choice.reason')} htmlFor="choice-reason" hint={t('choice.reasonHint')} error={errorFor('scheme', 'schemeChoiceReason')}>
                  <Textarea id="choice-reason" value={choice.reason} maxLength={500} onChange={(e) => update({ reason: e.target.value })} />
                </Field>
              )}
            </div>
          )}

          {step === 'amount' && offer && (
            <div className="space-y-3">
              <Field
                label={t('choice.amount')}
                htmlFor="choice-amount"
                hint={[
                  t('choice.amountHint', { amount: rupees(offer.eligiblePaise), scheme: offer.name }),
                  offer.minAmountPaise ? t('choice.minHint', { amount: rupees(offer.minAmountPaise) }) : null,
                  offer.maxAmountPaise ? t('choice.maxHint', { amount: rupees(offer.maxAmountPaise) }) : null,
                ].filter(Boolean).join(' ')}
                error={errorFor('amount', 'amountPaise')}
              >
                <Input
                  id="choice-amount" inputMode="decimal" autoComplete="off" value={choice.amount} className="max-w-xs text-lg tabular-nums"
                  onChange={(e) => update({ amount: e.target.value })}
                />
              </Field>
              <Button variant="secondary" size="sm" onClick={() => update({ amount: formatINR(BigInt(offer.eligiblePaise), { symbol: false }) })}>
                {t('choice.useEligible')}
              </Button>
              <p className="text-sm tabular-nums text-muted" aria-live="polite">
                {ltv === null ? t('choice.ltvUnknown', { value: rupees(appraisal.metalValuePaise) }) : t('choice.ltvPreview', { ltv: formatBps(ltv), value: rupees(appraisal.metalValuePaise) })}
              </p>
            </div>
          )}

          {step === 'documents' && (
            <div className="space-y-4">
              {!checklist ? (
                <Alert tone="info">{t('choice.noChecklist')}</Alert>
              ) : (
                items.map((i) => {
                  const c = choice.checklist[i.code] ?? { status: 'NOT_MARKED' as const, note: '' };
                  const err = errorFor('documents', `checklist.${i.code}`);
                  return (
                    <fieldset key={i.code} className="space-y-2 rounded-lg border border-line p-3" aria-describedby={err ? `doc-${i.code}-error` : undefined}>
                      <legend className="flex flex-wrap items-center gap-2 px-1 font-medium text-ink">
                        {i.label}
                        <Badge tone={i.required ? 'navy' : 'neutral'}>{i.required ? t('choice.required') : tc('optional')}</Badge>
                        {i.onFile && <Badge tone="ok">{t('choice.onFile')}</Badge>}
                      </legend>
                      <div className="flex flex-wrap gap-x-4">
                        {STATUSES.map((s) => (
                          <label key={s} className="flex min-h-11 items-center gap-2 text-sm">
                            <input
                              type="radio" name={`doc-${i.code}`} value={s} checked={c.status === s} onChange={() => setItem(i.code, { status: s })}
                              className="size-5" aria-invalid={!!err}
                            />
                            {t(`checklistStatus.${s}`)}
                          </label>
                        ))}
                      </div>
                      <label className="sr-only" htmlFor={`doc-${i.code}-note`}>{t('choice.noteFor', { item: i.label })}</label>
                      <Input
                        id={`doc-${i.code}-note`} value={c.note} maxLength={200} placeholder={t('choice.notePlaceholder')}
                        onChange={(e) => setItem(i.code, { note: e.target.value })}
                      />
                      {err && <p id={`doc-${i.code}-error`} className="text-sm text-danger" role="alert">{err}</p>}
                    </fieldset>
                  );
                })
              )}
            </div>
          )}

          {step === 'review' && (
            <form method="post" onSubmit={onSubmit} className="space-y-4">
              {mode.kind === 'submit' ? (
                <input type="hidden" name="appraisalId" value={mode.appraisalId} />
              ) : (
                <>
                  <input type="hidden" name="requestId" value={mode.requestId} />
                  <input type="hidden" name="expectedVersion" value={mode.expectedVersion} />
                  {mode.appraisalId && <input type="hidden" name="appraisalId" value={mode.appraisalId} />}
                </>
              )}
              <input type="hidden" name="schemeId" value={offer?.schemeId ?? ''} />
              <input type="hidden" name="schemeVersion" value={offer?.schemeVersion ?? ''} />
              <input type="hidden" name="schemeChoiceReason" value={hasBest && offer && !offer.best ? choice.reason : ''} />
              <input type="hidden" name="amount" value={choice.amount} />
              <input type="hidden" name="checklist" value={JSON.stringify(checklistPayload(choice, items))} />

              {flagged && flagged.flags.length > 0 && (
                <Alert tone={flagged.policy === 'WARN' ? 'warn' : 'danger'}>
                  {t(`flagged.${flagged.policy}`, { flags: flagged.flags.map((f) => t(`flagged.flags.${f}`)).join(', ') })}
                </Alert>
              )}
              <dl className="divide-y divide-line rounded-lg border border-line">
                <Row label={t('review.customer')}>{customer.name} · <span className="tabular-nums">{customer.cid}</span></Row>
                <Row label={t('review.gold')}>
                  <span className="tabular-nums">
                    {t('review.goldValue', { count: appraisal.jewelCount, weight: formatGrams(appraisal.totalNetMg), value: rupees(appraisal.metalValuePaise), date: appraisal.rateDate })}
                  </span>
                </Row>
                <Row label={t('review.scheme')}>
                  {offer ? (
                    <>
                      <p>{offer.name} ({offer.code} · {t('choice.version', { version: offer.schemeVersion })})</p>
                      <p className="text-sm tabular-nums text-muted">
                        {t(offer.interestBasis === 'MONTHLY_RATE' ? 'choice.ratePerMonth' : 'choice.ratePerYear', { rate: formatBps(offer.rateBps) })}
                        {offer.tenure && <> · {t(offer.tenure.unit === 'MONTHS' ? 'choice.tenureMonths' : 'choice.tenureDays', { count: offer.tenure.count })}</>}
                        {' · '}{t('choice.eligibleUpTo', { amount: rupees(offer.eligiblePaise) })}
                      </p>
                    </>
                  ) : '—'}
                  {hasBest && offer && !offer.best && choice.reason.trim() && <p className="text-sm text-muted">{t('review.reason', { reason: choice.reason.trim() })}</p>}
                </Row>
                <Row label={t('review.amount')}>
                  <span className="text-lg font-semibold tabular-nums">{amount !== null ? rupees(amount) : '—'}</span>
                  {ltv !== null && <p className="text-sm tabular-nums text-muted">{t('review.ltv', { ltv: formatBps(ltv) })}</p>}
                </Row>
                <Row label={t('review.documents')}>
                  {items.length === 0 ? t('review.noChecklist') : (
                    <ul className="space-y-0.5 text-sm">
                      {items.map((i) => <li key={i.code}>{i.label}: {t(`checklistStatus.${choice.checklist[i.code]?.status ?? 'NOT_MARKED'}`)}</li>)}
                    </ul>
                  )}
                </Row>
              </dl>

              {reviewProblems.length > 0 && state.status !== 'error' && (
                <Alert tone="warn">
                  <p className="font-medium">{t('review.fixFirst')}</p>
                  <ul className="mt-1 space-y-1">
                    {[...new Set(reviewProblems.map(([f]) => stepForField(f)))].map((s) => (
                      <li key={s}><button type="button" className="min-h-11 underline sm:min-h-0" onClick={() => { setShown((x) => ({ ...x, [s]: true })); go(s); }}>{t('review.goTo', { step: t(`choice.steps.${s}`) })}</button></li>
                    ))}
                  </ul>
                </Alert>
              )}
              {state.status === 'error' && (
                <Alert tone="danger">
                  <p>{state.message}</p>
                  {Object.keys(serverErrors).length > 0 && (
                    <ul className="mt-1 space-y-1">
                      {[...new Set(Object.keys(serverErrors).map(stepForField))].filter((s) => s !== 'review').map((s) => (
                        <li key={s}><button type="button" className="min-h-11 underline sm:min-h-0" onClick={() => go(s)}>{t('review.goTo', { step: t(`choice.steps.${s}`) })}</button></li>
                      ))}
                    </ul>
                  )}
                </Alert>
              )}
              {/* Stage 10 · C: the case copilot checks at submit; its warnings go ahead only with a reason. */}
              <Field label={t('review.copilotReason')} htmlFor="copilot-reason" hint={t('review.copilotHint')} error={serverErrors.copilotReason}>
                <Textarea id="copilot-reason" name="copilotReason" maxLength={500} rows={2} />
              </Field>
              <p className="text-sm text-muted">{t(mode.kind === 'submit' ? 'review.whatNext' : 'review.whatNextResubmit')}</p>
              {reviewProblems.length === 0 || state.status === 'error' ? (
                <ConfirmButton
                  variant="primary"
                  pending={pending}
                  label={t(mode.kind === 'submit' ? 'review.submit' : 'review.resubmit')}
                  confirmLabel={t('review.confirm', { amount: amount !== null ? rupees(amount) : '—' })}
                  cancelLabel={tc('cancel')}
                />
              ) : null}
            </form>
          )}

          {step !== 'review' && (
            <div className="flex flex-wrap gap-2 border-t border-line pt-4">
              {index > 0 && <Button variant="secondary" onClick={() => go(CHOICE_STEPS[index - 1]!)}>{t('choice.back')}</Button>}
              <Button onClick={next} disabled={step === 'amount' && !offer}>{t('choice.continue')}</Button>
            </div>
          )}
          {step === 'review' && (
            <div className="border-t border-line pt-4">
              <Button variant="ghost" onClick={() => go('documents')}>{t('choice.back')}</Button>
            </div>
          )}
          {step === 'amount' && !offer && <Alert tone="warn">{t('problems.chooseScheme')}</Alert>}
        </CardBody>
      </Card>
    </div>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid gap-1 px-3 py-2 sm:grid-cols-3 sm:gap-4">
      <dt className="text-sm text-muted">{label}</dt>
      <dd className="text-ink sm:col-span-2">{children}</dd>
    </div>
  );
}
