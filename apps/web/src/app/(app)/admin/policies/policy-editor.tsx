'use client';
// Owner: 3b track F. The policy editor (one form per kind of policy, plain-English conditions, every number typed by an
// MD), its read-only 30-day preview, and pause / resume with a two-step confirm.
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useFormatter, useTranslations } from 'next-intl';
import { formatINR } from '@mmgc/domain';
import { Alert, Badge, Button, Field, Input, Select } from '@mmgc/ui';
import { ConfirmButton } from '@/components/confirm-button';
import { useFormAction } from '@/components/use-form-action';
import { IDLE, type ActionState } from '@/lib/action-state';
import { pausePolicyAction, previewPolicyAction, resumePolicyAction, savePolicyAction, type PreviewWire } from './actions';
import { EMPTY_FIELDS, FIELDS_BY_TYPE, type EditablePolicyType, type PolicyFormFields } from './policy-form-model';

const TYPES: EditablePolicyType[] = ['TOP_UP', 'RENEWAL', 'REPEAT_CUSTOMER_GOLD_LOAN'];

export interface EditorPolicy {
  id: string;
  code: string;
  type: EditablePolicyType;
  version: number;
  fields: PolicyFormFields;
}

/** New policy (no `policy`) or a change to an existing one (kind and code fixed). */
export function PolicyEditor({ policy, idPrefix }: { policy?: EditorPolicy; idPrefix: string }) {
  const t = useTranslations('policies');
  const tc = useTranslations('common');
  const save = useFormAction(savePolicyAction, IDLE as ActionState);
  const preview = useFormAction(previewPolicyAction, IDLE as ActionState<PreviewWire>);
  const [type, setType] = useState<EditablePolicyType | ''>(policy?.type ?? '');
  const formRef = useRef<HTMLFormElement>(null);
  const isNew = !policy;
  const f = policy?.fields ?? EMPTY_FIELDS;
  const fe = save.state.status === 'error' ? save.state.fieldErrors ?? {} : preview.state.status === 'error' ? preview.state.fieldErrors ?? {} : {};
  const shown = type ? FIELDS_BY_TYPE[type] : [];
  const id = (k: string) => `${idPrefix}-${k}`;
  useEffect(() => {
    if (isNew && save.state.status === 'ok') { formRef.current?.reset(); setType(''); }
  }, [isNew, save.state]);

  const onSubmit = (e: FormEvent<HTMLFormElement>) => {
    const submitter = (e.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
    if (submitter?.value === 'preview') preview.onSubmit(e);
    else save.onSubmit(e);
  };

  const monthsLabel = type === 'RENEWAL' ? t('editor.cleanHistoryMonths') : t('editor.noOverdueMonths');
  const ltvLabel = type === 'TOP_UP' ? t('editor.ltvAfterPercent') : t('editor.ltvPercent');
  return (
    <form ref={formRef} method="post" noValidate onSubmit={onSubmit} className="space-y-4" aria-label={isNew ? t('editor.newTitle') : t('editor.editTitle', { code: policy.code })}>
      <p className="text-sm text-muted">{isNew ? t('editor.newDesc') : t('editor.editDesc')}</p>
      {policy && (
        <>
          <input type="hidden" name="type" value={policy.type} />
          <input type="hidden" name="code" value={policy.code} />
          <input type="hidden" name="expectedVersion" value={policy.version} />
        </>
      )}
      {isNew && (
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t('editor.type')} htmlFor={id('type')} error={fe.type} hint={type ? t(`typeHelp.${type}`) : undefined}>
            <Select id={id('type')} name="type" value={type} onChange={(e) => setType(e.target.value as EditablePolicyType | '')}>
              <option value="" disabled>{t('editor.type')}</option>
              {TYPES.map((x) => <option key={x} value={x}>{t(`types.${x}`)}</option>)}
              <option value="INTEREST_UPI_POSTING" disabled>{t('editor.typeUnavailable', { type: t('types.INTEREST_UPI_POSTING') })}</option>
            </Select>
          </Field>
          <Field label={t('editor.code')} htmlFor={id('code')} error={fe.code} hint={t('editor.codeHint')}>
            <Input id={id('code')} name="code" autoCapitalize="characters" spellCheck={false} maxLength={40} />
          </Field>
          <input type="hidden" name="expectedVersion" value="0" />
        </div>
      )}
      {type === 'TOP_UP' && <p className="text-sm">{t('editor.kyc')}</p>}
      {type === 'RENEWAL' && <p className="text-sm">{t('editor.sameGold')}</p>}
      {shown.length > 0 && (
        <div className="grid gap-4 sm:grid-cols-3">
          {shown.includes('minClosedLoans') && (
            <Field label={t('editor.minClosedLoans')} htmlFor={id('minClosedLoans')} error={fe.minClosedLoans} hint={t('editor.minClosedLoansHint')}>
              <Input id={id('minClosedLoans')} name="minClosedLoans" inputMode="numeric" defaultValue={f.minClosedLoans} className="tabular-nums" />
            </Field>
          )}
          {shown.includes('months') && (
            <Field label={monthsLabel} htmlFor={id('months')} error={fe.months} hint={t('editor.monthsHint')}>
              <Input id={id('months')} name="months" inputMode="numeric" defaultValue={f.months} className="tabular-nums" />
            </Field>
          )}
          {shown.includes('ltvPercent') && (
            <Field label={ltvLabel} htmlFor={id('ltvPercent')} error={fe.ltvPercent} hint={t('editor.ltvHint')}>
              <Input id={id('ltvPercent')} name="ltvPercent" inputMode="decimal" defaultValue={f.ltvPercent} className="tabular-nums" />
            </Field>
          )}
          {shown.includes('amountRupees') && (
            <Field label={t('editor.amountRupees')} htmlFor={id('amountRupees')} error={fe.amountRupees} hint={t('editor.amountHint')}>
              <Input id={id('amountRupees')} name="amountRupees" inputMode="decimal" defaultValue={f.amountRupees} className="tabular-nums" />
            </Field>
          )}
        </div>
      )}
      <Field label={t('editor.reason')} htmlFor={id('reason')} error={fe.reason}>
        <Input id={id('reason')} name="reason" maxLength={500} />
      </Field>
      {save.state.status === 'error' && <Alert tone="danger">{save.state.message}</Alert>}
      {save.state.status === 'ok' && save.state.message && <Alert tone="ok">{save.state.message}</Alert>}
      {preview.state.status === 'error' && <Alert tone="danger">{preview.state.message}</Alert>}
      <div className="flex flex-wrap items-center gap-2">
        <ConfirmButton
          variant="primary" label={isNew ? t('editor.save') : t('editor.saveChange')} confirmLabel={isNew ? t('editor.saveConfirm') : t('editor.saveChangeConfirm')}
          cancelLabel={tc('cancel')} pending={save.pending} resetKey={type}
        />
        {type && (
          <Button type="submit" variant="secondary" name="intent" value="preview" disabled={preview.pending} aria-busy={preview.pending}>
            {t('preview.button')}
          </Button>
        )}
      </div>
      {preview.state.status === 'ok' && preview.state.data && <PreviewResult p={preview.state.data} />}
    </form>
  );
}

function PreviewResult({ p }: { p: PreviewWire }) {
  const t = useTranslations('policies');
  const format = useFormatter();
  const day = (iso: string) => format.dateTime(new Date(`${iso}T00:00:00Z`), { dateStyle: 'medium', timeZone: 'UTC' });
  const when = (iso: string) => format.dateTime(new Date(iso), { dateStyle: 'medium', timeZone: 'Asia/Kolkata' });
  const summary = { from: day(p.fromDate), to: day(p.toDate), matched: p.matched, considered: p.considered, amount: formatINR(BigInt(p.matchedAmountPaise)) };
  return (
    <section aria-label={t('preview.title')} className="space-y-3 rounded-lg border border-line bg-sunken p-3">
      <h3 className="text-sm font-semibold">{t('preview.title')}</h3>
      <p className="text-sm" role="status">
        {p.considered === 0 ? t('preview.none') : p.type === 'REPEAT_CUSTOMER_GOLD_LOAN' ? t('preview.summaryRoute', summary) : t('preview.summary', summary)}
      </p>
      {p.truncated && <p className="text-xs text-muted">{t('preview.truncated', { max: p.rows.length })}</p>}
      <p className="text-xs text-muted">{t('preview.note')}</p>
      {p.rows.length > 0 && (
        <div className="overflow-x-auto rounded-lg border border-line bg-surface focus-visible:outline-2 focus-visible:outline-accent" tabIndex={0} role="region" aria-label={t('preview.caption')}>
          <table data-cards className="w-full text-sm">
            <caption className="sr-only">{t('preview.caption')}</caption>
            <thead className="bg-sunken text-left text-xs uppercase tracking-wide text-muted">
              <tr>
                <th scope="col" className="px-3 py-2">{t('preview.ref')}</th>
                <th scope="col" className="px-3 py-2">{t('preview.raised')}</th>
                <th scope="col" className="px-3 py-2 text-right">{t('preview.amount')}</th>
                <th scope="col" className="px-3 py-2">{t('preview.result')}</th>
              </tr>
            </thead>
            <tbody>
              {p.rows.map((r) => (
                <tr key={r.requestId} className="border-t border-line align-top">
                  <td data-label={t('preview.ref')} className="px-3 py-2 font-medium">{r.ref}</td>
                  <td data-label={t('preview.raised')} className="px-3 py-2">{when(r.raisedAt)}</td>
                  <td data-label={t('preview.amount')} className="px-3 py-2 text-right tabular-nums">{r.amountPaise === null ? '—' : formatINR(BigInt(r.amountPaise))}</td>
                  <td data-label={t('preview.result')} className="px-3 py-2">
                    {r.matches ? <Badge tone="ok">{t('preview.matched')}</Badge>
                      : r.failed === null ? <Badge tone="warn">{t('preview.unreadable')}</Badge>
                        : (
                          <span className="space-y-1">
                            <Badge tone="neutral">{t('preview.notMatched')}</Badge>
                            <span className="block text-xs text-muted">{t('preview.failed', { conditions: r.failed.map((c) => t(`checks.${c}`)).join(', ') })}</span>
                          </span>
                        )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

/** Pause (any MD, at once) or resume (an MD, a new ACTIVE version), each with a reason and a two-step confirm. */
export function PolicyStatusForm({ policyId, code, status, version, canResume }: {
  policyId: string; code: string; status: 'ACTIVE' | 'PAUSED'; version: number; canResume: boolean;
}) {
  const t = useTranslations('policies.pause');
  const tc = useTranslations('common');
  const pause = useFormAction(pausePolicyAction, IDLE as ActionState);
  const resume = useFormAction(resumePolicyAction, IDLE as ActionState);
  const active = status === 'ACTIVE';
  const a = active ? pause : resume;
  if (!active && !canResume) return null;
  const rid = `reason-${policyId}`;
  return (
    <form method="post" onSubmit={a.onSubmit} className="space-y-2" aria-label={active ? `${t('button')} ${code}` : `${t('resume')} ${code}`}>
      <input type="hidden" name="policyId" value={policyId} />
      {!active && <input type="hidden" name="expectedVersion" value={version} />}
      <div className="flex flex-wrap items-end gap-2">
        <Field label={active ? t('reason') : t('resumeReason')} htmlFor={rid} className="min-w-48 flex-1"
          error={a.state.status === 'error' ? a.state.fieldErrors?.reason : undefined}>
          <Input id={rid} name="reason" maxLength={500} />
        </Field>
        <ConfirmButton
          variant={active ? 'danger' : 'primary'} label={active ? t('button') : t('resume')}
          confirmLabel={active ? t('confirm', { code }) : t('resumeConfirm', { code })} cancelLabel={tc('cancel')}
          pending={a.pending} resetKey={`${status}-${version}`} ariaLabel={`${active ? t('button') : t('resume')} ${code}`}
        />
      </div>
      {a.state.status === 'error' && <Alert tone="danger">{a.state.message}</Alert>}
      {/* After a pause the form turns into "Resume" (and back): keep the confirmation of what was just done. */}
      {[pause.state, resume.state].map((s, i) => (s.status === 'ok' && s.message ? <Alert key={i} tone="ok">{s.message}</Alert> : null))}
    </form>
  );
}
