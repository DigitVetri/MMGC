'use client';
import { useTranslations } from 'next-intl';
import { Alert, Field, Select, Textarea } from '@mmgc/ui';
import { ConfirmButton } from '@/components/confirm-button';
import { SubmitButton } from '@/components/submit-button';
import { useFormAction } from '@/components/use-form-action';
import { IDLE, type ActionState } from '@/lib/action-state';
import { cancelAction, closeAction, decideAction, reassignAction, resubmitAction } from './actions';

interface Target { requestId: string; version: number }

function Result({ state, clientError }: { state: ActionState; clientError?: string | null }) {
  if (clientError) return <Alert tone="danger">{clientError}</Alert>;
  if (state.status === 'error') {
    const extra = Object.values(state.fieldErrors ?? {}).filter((m) => m !== state.message);
    return <Alert tone="danger">{[state.message, ...new Set(extra)].join(' ')}</Alert>;
  }
  if (state.status === 'ok' && state.message) return <Alert tone="ok">{state.message}</Alert>;
  return null;
}

const Hidden = ({ requestId, version }: Target) => (
  <>
    <input type="hidden" name="requestId" value={requestId} />
    <input type="hidden" name="expectedVersion" value={version} />
  </>
);

/** Approve, send back or reject the current step. Send back and reject need a reason. */
export function DecideForm({ requestId, version }: Target) {
  const t = useTranslations('workflow.decide');
  const tc = useTranslations('common');
  const { state, pending, onSubmit } = useFormAction(decideAction, IDLE as ActionState);
  const id = `decide-reason-${requestId}`;
  return (
    <form method="post" onSubmit={onSubmit} className="space-y-3" aria-label={t('title')}>
      <Hidden requestId={requestId} version={version} />
      <Field label={t('reason')} htmlFor={id} hint={t('reasonHint')}>
        <Textarea id={id} name="reason" rows={2} maxLength={500} />
      </Field>
      <Result state={state} />
      <div className="flex flex-wrap gap-2">
        <ConfirmButton label={t('approve')} confirmLabel={t('approveConfirm')} cancelLabel={tc('cancel')} variant="primary" name="decision" value="APPROVE" resetKey={`${requestId}:${version}`} pending={pending} />
        <ConfirmButton label={t('return')} confirmLabel={t('returnConfirm')} cancelLabel={tc('cancel')} variant="secondary" name="decision" value="RETURN" resetKey={`${requestId}:${version}`} pending={pending} />
        <ConfirmButton label={t('reject')} confirmLabel={t('rejectConfirm')} cancelLabel={tc('cancel')} name="decision" value="REJECT" resetKey={`${requestId}:${version}`} pending={pending} />
      </div>
    </form>
  );
}

export interface ReassignOption { value: string; label: string }

/** An OH gives the step to one person or back to everyone with a role (reason required). */
export function ReassignForm({ requestId, version, people, roles }: Target & { people: ReassignOption[]; roles: ReassignOption[] }) {
  const t = useTranslations('workflow.reassign');
  const { state, pending, clientError, onSubmit } = useFormAction(reassignAction, IDLE as ActionState, {
    prepare: (fd) => {
      if (!!fd.get('toStaffId') === !!fd.get('toRole')) throw new Error(t('pickOne'));
    },
  });
  const p = `reassign-${requestId}`;
  return (
    <form method="post" onSubmit={onSubmit} className="space-y-3">
      <Hidden requestId={requestId} version={version} />
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={t('toPerson')} htmlFor={`${p}-staff`}>
          <Select id={`${p}-staff`} name="toStaffId" defaultValue="">
            <option value="">{t('choose')}</option>
            {people.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </Select>
        </Field>
        <Field label={t('toRole')} htmlFor={`${p}-role`}>
          <Select id={`${p}-role`} name="toRole" defaultValue="">
            <option value="">{t('choose')}</option>
            {roles.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </Select>
        </Field>
      </div>
      <Field label={t('reason')} htmlFor={`${p}-reason`}>
        <Textarea id={`${p}-reason`} name="reason" rows={2} maxLength={500} required />
      </Field>
      <Result state={state} clientError={clientError} />
      <SubmitButton variant="secondary" pending={pending}>{t('submit')}</SubmitButton>
    </form>
  );
}

/** The raiser cancels (before any approval in this round). */
export function CancelForm({ requestId, version }: Target) {
  const t = useTranslations('workflow.cancel');
  const tc = useTranslations('common');
  const { state, pending, onSubmit } = useFormAction(cancelAction, IDLE as ActionState);
  const id = `cancel-reason-${requestId}`;
  return (
    <form method="post" onSubmit={onSubmit} className="space-y-3">
      <Hidden requestId={requestId} version={version} />
      <Field label={t('reason')} htmlFor={id}>
        <Textarea id={id} name="reason" rows={2} maxLength={500} required />
      </Field>
      <Result state={state} />
      <ConfirmButton label={t('submit')} confirmLabel={t('confirm')} cancelLabel={tc('cancel')} resetKey={`${requestId}:${version}`} pending={pending} />
    </form>
  );
}

/** An OH / MD (not the raiser) closes an approved request before its payout, with a reason (product owner, 30 Nov). */
export function CloseForm({ requestId, version }: Target) {
  const t = useTranslations('workflow.close');
  const tc = useTranslations('common');
  const { state, pending, onSubmit } = useFormAction(closeAction, IDLE as ActionState);
  const id = `close-reason-${requestId}`;
  return (
    <form method="post" onSubmit={onSubmit} className="space-y-3">
      <Hidden requestId={requestId} version={version} />
      <p className="text-sm text-muted">{t('body')}</p>
      <Field label={t('reason')} htmlFor={id}>
        <Textarea id={id} name="reason" rows={2} maxLength={500} required />
      </Field>
      <Result state={state} />
      <ConfirmButton label={t('submit')} confirmLabel={t('confirm')} cancelLabel={tc('cancel')} resetKey={`${requestId}:${version}`} pending={pending} />
    </form>
  );
}

/** The raiser sends a returned request again unchanged. */
export function ResubmitForm({ requestId, version }: Target) {
  const t = useTranslations('workflow.resubmit');
  const { state, pending, onSubmit } = useFormAction(resubmitAction, IDLE as ActionState);
  return (
    <form method="post" onSubmit={onSubmit} className="space-y-3">
      <Hidden requestId={requestId} version={version} />
      <Result state={state} />
      <SubmitButton pending={pending}>{t('submit')}</SubmitButton>
    </form>
  );
}
