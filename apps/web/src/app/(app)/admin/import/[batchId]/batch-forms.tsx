'use client';
import { useEffect, useId, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Alert, Button, Field, Select, Textarea, type ButtonVariant } from '@mmgc/ui';
import { ConfirmButton } from '@/components/confirm-button';
import { SubmitButton } from '@/components/submit-button';
import { useFormAction } from '@/components/use-form-action';
import { IDLE, type ActionState } from '@/lib/action-state';
import { acceptAction, commitAction, dryRunAction, explainAction, resolveGroupAction, resolveIssueAction, runChecksAction } from '../actions';

const ACTIONS = { check: runChecksAction, explain: explainAction, dryRun: dryRunAction, accept: acceptAction, commit: commitAction } as const;

/** Refreshes the server-rendered page after an action finished (ok or error: a failed commit changes the status too). */
function useRefreshAfter(state: ActionState) {
  const router = useRouter();
  useEffect(() => {
    if (state.status !== 'idle') router.refresh();
  }, [state, router]);
}

/** One step of the import (run checks, explain, dry run, accept, commit), optionally a two-step confirm. */
export function StepButton({
  action, batchId, version, label, pendingText, confirmLabel, variant = 'primary',
}: {
  action: keyof typeof ACTIONS;
  batchId: string;
  version?: number;
  label: string;
  pendingText: string;
  confirmLabel?: string;
  variant?: ButtonVariant;
}) {
  const tc = useTranslations('common');
  const { state, pending, onSubmit } = useFormAction(ACTIONS[action], IDLE as ActionState);
  useRefreshAfter(state);
  return (
    <form method="post" onSubmit={onSubmit} className="space-y-2">
      <input type="hidden" name="batchId" value={batchId} />
      {version !== undefined && <input type="hidden" name="version" value={version} />}
      {confirmLabel ? (
        <ConfirmButton variant={variant} label={label} confirmLabel={confirmLabel} cancelLabel={tc('cancel')} resetKey={`${batchId}:${version ?? ''}`} pending={pending} />
      ) : (
        <SubmitButton variant={variant} pending={pending} pendingText={pendingText}>{label}</SubmitButton>
      )}
      {pending && confirmLabel && <p className="text-sm text-muted" role="status">{pendingText}</p>}
      {state.status === 'error' && <Alert tone="danger">{state.message}</Alert>}
      {state.status === 'ok' && state.message && <Alert tone="ok">{state.message}</Alert>}
    </form>
  );
}

export interface IssueForDecision {
  id: string;
  code: string;
  codeLabel: string;
  where: string;
  severity: 'BLOCKER' | 'WARNING' | 'INFO';
  canAccept: boolean;
  canExclude: boolean;
  isStaff: boolean;
  resolved: boolean;
  candidates: { staffId: string; name: string }[];
}

/** Accept / leave out / link a staff name, with a reason kept in the audit log; or undo a decision. */
export function IssueDecision({ issue, batchId, staff }: { issue: IssueForDecision; batchId: string; staff: { id: string; name: string }[] }) {
  const t = useTranslations('import');
  const id = useId();
  const decide = useFormAction(resolveIssueAction, IDLE as ActionState);
  const reopen = useFormAction(resolveIssueAction, IDLE as ActionState);
  useRefreshAfter(decide.state);
  useRefreshAfter(reopen.state);
  const choices = [
    ...(issue.isStaff ? ['MAP_ALIAS' as const] : []),
    ...(issue.canAccept || issue.severity !== 'BLOCKER' ? ['ACCEPT' as const] : []),
    ...(issue.canExclude ? ['EXCLUDE' as const] : []),
  ];
  const [choice, setChoice] = useState(choices[0] ?? 'ACCEPT');
  if (issue.resolved) {
    return (
      <form method="post" onSubmit={reopen.onSubmit} className="space-y-1">
        <input type="hidden" name="batchId" value={batchId} />
        <input type="hidden" name="issueId" value={issue.id} />
        <input type="hidden" name="decision" value="REOPEN" />
        <Button type="submit" variant="ghost" size="sm" disabled={reopen.pending} aria-busy={reopen.pending}
          aria-label={`${t('issues.reopen')}: ${issue.codeLabel}, ${issue.where}`}>{t('issues.reopen')}</Button>
        {reopen.state.status === 'error' && <Alert tone="danger">{reopen.state.message}</Alert>}
      </form>
    );
  }
  if (choices.length === 0) return null;
  const sorted = [...staff].sort((a, b) => {
    const ai = issue.candidates.findIndex((c) => c.staffId === a.id);
    const bi = issue.candidates.findIndex((c) => c.staffId === b.id);
    return (ai < 0 ? 99 : ai) - (bi < 0 ? 99 : bi) || a.name.localeCompare(b.name);
  });
  return (
    <details className="group">
      <summary className="inline-flex min-h-11 cursor-pointer items-center text-sm text-accent sm:min-h-8">
        {t('issues.decide')}<span className="sr-only">: {issue.codeLabel}, {issue.where}</span>
      </summary>
      <form method="post" onSubmit={decide.onSubmit} className="mt-2 space-y-3 text-left">
        <input type="hidden" name="batchId" value={batchId} />
        <input type="hidden" name="issueId" value={issue.id} />
        <fieldset className="space-y-1">
          <legend className="text-sm font-medium">{t('issues.choice')}</legend>
          {choices.map((c) => (
            <label key={c} className="flex min-h-11 items-center gap-2 text-sm sm:min-h-8">
              <input type="radio" name="decision" value={c} checked={choice === c} onChange={() => setChoice(c)} />
              {c === 'ACCEPT' ? t(issue.code === 'IMPLICIT_SUBTOTAL' ? 'issues.acceptImplicit' : 'issues.accept') : c === 'EXCLUDE' ? t('issues.exclude') : t('issues.alias')}
            </label>
          ))}
        </fieldset>
        {choice === 'MAP_ALIAS' && (
          <Field label={t('issues.staff')} htmlFor={`${id}-staff`}>
            <Select id={`${id}-staff`} name="staffId" required defaultValue={issue.candidates[0]?.staffId ?? ''}>
              <option value="" disabled>{t('issues.chooseStaff')}</option>
              {sorted.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </Select>
          </Field>
        )}
        <Field label={t('issues.reason')} htmlFor={`${id}-reason`} hint={t('issues.reasonHint')}>
          <Textarea id={`${id}-reason`} name="reason" rows={2} required={choice !== 'MAP_ALIAS'} minLength={choice !== 'MAP_ALIAS' ? 3 : undefined} maxLength={500} />
        </Field>
        <SubmitButton pending={decide.pending}>{t('issues.save')}</SubmitButton>
        {decide.state.status === 'error' && <Alert tone="danger">{decide.state.message}</Alert>}
      </form>
    </details>
  );
}

/** Accept every open issue of one type at once (only offered where accepting is allowed). */
export function GroupAccept({ batchId, code, codeLabel, count }: { batchId: string; code: string; codeLabel: string; count: number }) {
  const t = useTranslations('import');
  const id = useId();
  const { state, pending, onSubmit } = useFormAction(resolveGroupAction, IDLE as ActionState);
  useRefreshAfter(state);
  return (
    <details>
      <summary className="inline-flex min-h-11 cursor-pointer items-center text-sm text-accent sm:min-h-8">
        {t('issues.acceptGroup', { count })}<span className="sr-only">: {codeLabel}</span>
      </summary>
      <form method="post" onSubmit={onSubmit} className="mt-2 space-y-2 text-left">
        <input type="hidden" name="batchId" value={batchId} />
        <input type="hidden" name="code" value={code} />
        <Field label={t('issues.groupReason')} htmlFor={`${id}-reason`} hint={t('issues.reasonHint')}>
          <Textarea id={`${id}-reason`} name="reason" rows={2} required minLength={3} maxLength={500} />
        </Field>
        <SubmitButton pending={pending}>{t('issues.save')}</SubmitButton>
        {state.status === 'error' && <Alert tone="danger">{state.message}</Alert>}
      </form>
    </details>
  );
}
