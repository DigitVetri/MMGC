'use client';
// Owner: Stage 6 track D. Client pieces: a queue card (Send on WhatsApp → mark sent; call instead; skip with a reason), the
// template draft editor, and the holiday / stop-list forms.
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Badge, Field, Input, Select, Textarea, buttonClass } from '@mmgc/ui';
import { ActionForm, ConfirmForm } from '@/components/takeover-forms';
import {
  addHolidayAction, addStopAction, approveTemplateAction, buildNowAction, liftStopAction, markSentAction, removeHolidayAction, saveDraftAction, skipAction, withdrawTemplateAction,
} from './actions';

export interface ReminderCard {
  id: string; customerId: string; customerName: string; customerCid: string; mobile: string | null; kinds: string[]; loans: string[]; amount: string;
  breakup: string; message: string | null; callInstead: boolean; collectorName: string | null; carried: boolean; status: string; skipReason: string | null;
}

export function ReminderCards({ rows, canSend, showCollector }: { rows: ReminderCard[]; canSend: boolean; showCollector: boolean }) {
  const t = useTranslations('reminders');
  const [opened, setOpened] = useState<Record<string, boolean>>({});
  if (rows.length === 0) return <p className="text-sm text-muted">{t('queue.empty')}</p>;
  return (
    <ul className="grid gap-3 lg:grid-cols-2">
      {rows.map((r) => (
        <li key={r.id} className="space-y-2 rounded-xl border border-line bg-surface p-4">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <a href={`/customers/${r.customerId}`} className="font-semibold hover:underline">{r.customerName}</a>
              <p className="text-sm text-muted">{r.customerCid} · {r.loans.join(', ')}{showCollector ? ` · ${r.collectorName ?? t('queue.pool')}` : ''}</p>
            </div>
            <div className="flex flex-wrap gap-1">
              {r.carried && <Badge tone="warn">{t('queue.carried')}</Badge>}
              {r.callInstead && <Badge tone="navy">{t('queue.callInstead')}</Badge>}
              {r.kinds.map((k) => <Badge key={k} tone={k === 'OVERDUE' ? 'danger' : 'neutral'}>{t(`kind.${k}` as never)}</Badge>)}
              {r.status !== 'QUEUED' && <Badge tone={r.status === 'SENT' ? 'ok' : 'neutral'}>{t(`status.${r.status}` as never)}</Badge>}
            </div>
          </div>
          <p className="text-sm"><span className="font-medium tabular-nums">{r.amount}</span>{r.breakup ? <span className="text-muted"> · {r.breakup}</span> : null}</p>
          {r.message && <p className="whitespace-pre-wrap rounded-lg bg-canvas p-3 text-sm">{r.message}</p>}
          {r.skipReason && <p className="text-sm text-muted">{t('queue.skippedBecause', { reason: r.skipReason })}</p>}
          {canSend && r.status === 'QUEUED' && (
            <div className="space-y-2">
              {!r.mobile ? <p className="text-sm text-warn-ink">{t('queue.noPhone')}</p> : r.callInstead ? (
                <a href={`tel:+91${r.mobile}`} onClick={() => setOpened((o) => ({ ...o, [r.id]: true }))} className={buttonClass('primary')}>{t('queue.call')}</a>
              ) : (
                <a
                  href={`https://wa.me/91${r.mobile}?text=${encodeURIComponent(r.message ?? '')}`} target="_blank" rel="noreferrer"
                  onClick={() => setOpened((o) => ({ ...o, [r.id]: true }))} className={buttonClass('primary')}
                >{t('queue.send')}</a>
              )}
              {opened[r.id] && <ActionForm action={markSentAction} hidden={{ id: r.id }} submitLabel={r.callInstead ? t('queue.markCalled') : t('queue.markSent')} />}
              <details>
                <summary className="inline-flex min-h-11 cursor-pointer items-center text-sm text-muted">{t('queue.skip')}</summary>
                <SkipForm id={r.id} />
              </details>
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}

function SkipForm({ id }: { id: string }) {
  const t = useTranslations('reminders');
  return (
    <ActionForm action={skipAction} hidden={{ id }} submitLabel={t('queue.skipSubmit')} variant="secondary">
      {(fe) => <Field label={t('queue.skipReason')} htmlFor={`sk-${id}`} error={fe.reason}><Input id={`sk-${id}`} name="reason" required maxLength={300} /></Field>}
    </ActionForm>
  );
}

export function DraftForm({ kind, language, body, fields }: { kind: string; language: string; body: string; fields: string }) {
  const t = useTranslations('reminders.templates');
  return (
    <ActionForm action={saveDraftAction} hidden={{ kind, language }} submitLabel={t('saveDraft')} variant="secondary">
      {(fe) => (
        <Field label={t('newDraft')} htmlFor={`d-${kind}-${language}`} hint={t('fields', { fields })} error={fe.body}>
          <Textarea id={`d-${kind}-${language}`} name="body" rows={5} defaultValue={body} lang={language} />
        </Field>
      )}
    </ActionForm>
  );
}

export function ApproveButton({ id }: { id: string }) {
  const t = useTranslations('reminders.templates');
  return <ConfirmForm action={approveTemplateAction} hidden={{ id }} label={t('approve')} confirmLabel={t('approveConfirm')} variant="primary" />;
}

export function WithdrawButton({ id }: { id: string }) {
  const t = useTranslations('reminders.templates');
  return <ConfirmForm action={withdrawTemplateAction} hidden={{ id }} label={t('withdraw')} confirmLabel={t('withdrawConfirm')} />;
}

export function HolidayForm() {
  const t = useTranslations('reminders.holidays');
  return (
    <ActionForm action={addHolidayAction} submitLabel={t('add')} className="grid items-end gap-3 sm:grid-cols-[auto_1fr_auto]">
      {(fe) => (
        <>
          <Field label={t('date')} htmlFor="h-date" error={fe.date}><Input id="h-date" name="date" type="date" required /></Field>
          <Field label={t('name')} htmlFor="h-name" error={fe.name}><Input id="h-name" name="name" required maxLength={80} /></Field>
        </>
      )}
    </ActionForm>
  );
}

export function RemoveHoliday({ date }: { date: string }) {
  const t = useTranslations('reminders.holidays');
  return <ConfirmForm action={removeHolidayAction} hidden={{ date }} label={t('remove')} confirmLabel={t('removeConfirm')} />;
}

export function StopForm({ reasons }: { reasons: string[] }) {
  const t = useTranslations('reminders.stops');
  return (
    <ActionForm action={addStopAction} submitLabel={t('add')} className="grid items-end gap-3 sm:grid-cols-3">
      {(fe) => (
        <>
          <Field label={t('cid')} htmlFor="s-cid" error={fe.cid}><Input id="s-cid" name="cid" required placeholder="CID0001" /></Field>
          <Field label={t('reason')} htmlFor="s-reason" error={fe.reason}>
            <Select id="s-reason" name="reason" required defaultValue="">
              <option value="" disabled>{t('choose')}</option>
              {reasons.map((r) => <option key={r} value={r}>{t(`reasons.${r}` as never)}</option>)}
            </Select>
          </Field>
          <Field label={t('note')} htmlFor="s-note"><Input id="s-note" name="note" maxLength={500} /></Field>
        </>
      )}
    </ActionForm>
  );
}

export function LiftStop({ id }: { id: string }) {
  const t = useTranslations('reminders.stops');
  return <ConfirmForm action={liftStopAction} hidden={{ id }} label={t('lift')} confirmLabel={t('liftConfirm')} />;
}

export function BuildNowButton() {
  const t = useTranslations('reminders.queue');
  return <ActionForm action={buildNowAction} submitLabel={t('buildNow')} variant="secondary" className="flex flex-wrap items-center gap-2" />;
}
