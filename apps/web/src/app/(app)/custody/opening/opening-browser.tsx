'use client';
// Owner: Stage 4 track B (Q14). Registrations waiting for a second person, and the imported loans whose gold is still to
// be registered (a side panel with the register form: purity lines, jewels, photos taken now).
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import type { ColumnDef } from '@tanstack/react-table';
import type { OpeningCandidate, PendingOpening } from '@mmgc/custody';
import { formatGrams } from '@mmgc/domain';
import { Alert, Button, Card, CardBody, CardHeader, DataTable, Field, Input, Select, SidePanel, Textarea } from '@mmgc/ui';
import { ConfirmButton } from '@/components/confirm-button';
import { SubmitButton } from '@/components/submit-button';
import { useFormAction } from '@/components/use-form-action';
import { useListPanel } from '@/components/use-list-panel';
import { IDLE, type ActionState } from '@/lib/action-state';
import { PhotoCapture } from '../_components/photo-capture';
import { istDayTime } from '../audits/_components/dates';
import { decideOpeningAction, registerOpeningAction } from './actions';

type Place = { id: string; branchId: string; label: string };
const fieldErrors = (s: ActionState) => (s.status === 'error' ? s.fieldErrors ?? {} : {});
function Result({ state }: { state: ActionState }) {
  if (state.status === 'error') {
    return <Alert tone="danger">{[state.message, ...Object.values(state.fieldErrors ?? {})].filter((m, i, a) => a.indexOf(m) === i).join(' ')}</Alert>;
  }
  if (state.status === 'ok' && state.message) return <Alert tone="ok">{state.message}</Alert>;
  return null;
}

function RegisterForm({ loan, purities }: { loan: OpeningCandidate; purities: { ppt: number; label: string }[] }) {
  const t = useTranslations('lockers.opening');
  // The lot id this registration will get: photos are stored under it before the lot exists (one per form).
  const [plannedLotId] = useState(() => crypto.randomUUID());
  const [rows, setRows] = useState([0]);
  const next = useRef(1);
  const { state, pending, onSubmit } = useFormAction(registerOpeningAction, IDLE as ActionState);
  return (
    <form method="post" onSubmit={onSubmit} className="space-y-4">
      <input type="hidden" name="loanId" value={loan.loanId} />
      {rows.map((key, i) => (
        <fieldset key={key} className="space-y-3 rounded-lg border border-line p-3">
          <legend className="px-1 text-sm font-medium">{t('line', { n: i + 1 })}</legend>
          <Field label={t('purity')} htmlFor={`p-${key}`}>
            <Select id={`p-${key}`} name="purityPpt" required defaultValue="">
              <option value="" disabled>{t('choosePurity')}</option>
              {purities.map((p) => <option key={p.ppt} value={p.ppt}>{p.label}</option>)}
            </Select>
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label={t('gross')} htmlFor={`g-${key}`}><Input id={`g-${key}`} name="grossGrams" inputMode="decimal" required className="h-12 text-xl tabular-nums" /></Field>
            <Field label={t('net')} htmlFor={`n-${key}`}><Input id={`n-${key}`} name="netGrams" inputMode="decimal" required className="h-12 text-xl tabular-nums" /></Field>
          </div>
          <Field label={t('jewels')} htmlFor={`j-${key}`}><Input id={`j-${key}`} name="jewelCount" inputMode="numeric" required className="tabular-nums" /></Field>
          <Field label={t('description')} htmlFor={`d-${key}`}><Textarea id={`d-${key}`} name="description" rows={2} required /></Field>
          {rows.length > 1 && <Button variant="ghost" className="min-h-11" onClick={() => setRows(rows.filter((k) => k !== key))}>{t('removeLine')}</Button>}
        </fieldset>
      ))}
      <Button variant="secondary" className="min-h-11" onClick={() => setRows([...rows, next.current++])}>{t('addLine')}</Button>
      <PhotoCapture lotId={plannedLotId} scopeId={loan.loanId} label={t('photos')} hint={t('photosHint')} />
      <Result state={state} />
      <SubmitButton pending={pending} className="h-12 w-full text-base">{t('register')}</SubmitButton>
    </form>
  );
}

function DecideForm({ o, places }: { o: PendingOpening; places: Place[] }) {
  const t = useTranslations('lockers.opening');
  const tc = useTranslations('common');
  const confirm = useFormAction(decideOpeningAction, IDLE as ActionState);
  const reject = useFormAction(decideOpeningAction, IDLE as ActionState);
  const fe = fieldErrors(reject.state);
  return (
    <div className="space-y-3">
      <form method="post" onSubmit={confirm.onSubmit} className="space-y-3">
        <input type="hidden" name="openingId" value={o.openingId} />
        <input type="hidden" name="decision" value="CONFIRM" />
        <Field label={t('keptIn')} htmlFor={`pl-${o.openingId}`} hint={t('keptInHint')}>
          <Select id={`pl-${o.openingId}`} name="locationId" defaultValue="">
            <option value="">{t('counter')}</option>
            {places.filter((p) => p.branchId === o.branchId).map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
          </Select>
        </Field>
        <ConfirmButton variant="primary" resetKey={o.openingId} pending={confirm.pending} label={t('confirm')} confirmLabel={t('confirmSure')} cancelLabel={tc('cancel')} />
        <Result state={confirm.state} />
      </form>
      <form method="post" onSubmit={reject.onSubmit} className="space-y-2">
        <input type="hidden" name="openingId" value={o.openingId} />
        <input type="hidden" name="decision" value="REJECT" />
        <Field label={t('rejectReason')} htmlFor={`rj-${o.openingId}`} error={fe.note}>
          <Textarea id={`rj-${o.openingId}`} name="note" rows={2} />
        </Field>
        <ConfirmButton resetKey={`r:${o.openingId}`} pending={reject.pending} label={t('reject')} confirmLabel={t('rejectSure')} cancelLabel={tc('cancel')} />
        {reject.state.status !== 'error' || !fe.note ? <Result state={reject.state} /> : null}
      </form>
    </div>
  );
}

export function OpeningBrowser({ candidates, pending, purities, places, me, canConfirm, canRegister = true }: {
  candidates: OpeningCandidate[];
  pending: PendingOpening[];
  purities: { ppt: number; label: string }[];
  places: Place[];
  me: string;
  canConfirm: boolean;
  /** False for a confirmer who does not register (Compliance): only the pending list is shown. */
  canRegister?: boolean;
}) {
  const t = useTranslations();
  const panel = useListPanel();
  const lastId = useRef<string | null>(null);
  useEffect(() => { if (panel.openId) lastId.current = panel.openId; }, [panel.openId]);
  const cols = useMemo<ColumnDef<OpeningCandidate, unknown>[]>(() => [
    { id: 'subHead', accessorKey: 'subHead', header: t('lockers.opening.loan'), enableSorting: false, meta: { label: t('lockers.opening.loan') }, cell: ({ row }) => <span className="font-medium">{row.original.subHead}</span> },
    {
      id: 'sheet', header: t('lockers.opening.sheet'), enableSorting: false, meta: { label: t('lockers.opening.sheet') },
      cell: ({ row }) => (row.original.sheetGrossMg === null ? <span className="text-muted">{t('lockers.opening.noSheet')}</span> : formatGrams(row.original.sheetGrossMg)),
    },
  ], [t]);
  const { openId, open, replaceOpen } = panel;
  const loan = openId ? candidates.find((c) => c.loanId === openId) : undefined;
  return (
    <>
      <Card>
        <CardHeader title={t('lockers.opening.pendingTitle')} />
        <CardBody>
          {pending.length === 0 ? <p className="text-sm text-muted">{t('lockers.opening.pendingEmpty')}</p> : (
            <ul className="space-y-4">
              {pending.map((o) => (
                <li key={o.openingId} className="space-y-3 rounded-lg border border-line p-3">
                  <div>
                    <p className="font-medium">{o.subHead}</p>
                    <p className="text-sm tabular-nums">{t('lockers.opening.totals', { gross: formatGrams(o.grossMg), net: formatGrams(o.netMg), jewels: o.jewelCount, photos: o.photoCount })}</p>
                    <p className="text-xs text-muted">{t('lockers.opening.registeredBy', { name: o.registeredByName, at: istDayTime(o.registeredAt) })}</p>
                  </div>
                  <ul className="text-sm">
                    {o.lines.map((l) => (
                      <li key={l.purityPpt} className="tabular-nums">{t('lockers.opening.lineSummary', { purity: l.purityPpt, gross: formatGrams(l.grossMg), net: formatGrams(l.netMg), jewels: l.jewelCount, description: l.description })}</li>
                    ))}
                  </ul>
                  {canConfirm && o.registeredById !== me ? <DecideForm o={o} places={places} />
                    : <p className="text-sm text-muted">{o.registeredById === me ? t('lockers.opening.yours') : t('lockers.opening.othersConfirm')}</p>}
                </li>
              ))}
            </ul>
          )}
        </CardBody>
      </Card>
      {canRegister && (<Card>
        <CardHeader title={t('lockers.opening.toRegisterTitle')} />
        <DataTable
          columns={cols} data={candidates} getRowId={(r) => r.loanId} caption={t('lockers.opening.toRegisterTitle')} emptyText={t('lockers.opening.toRegisterEmpty')}
          activeRowId={openId} onRowOpen={(id) => (openId ? replaceOpen(id) : open(id))}
        />
      </Card>)}
      <SidePanel
        open={!!openId}
        title={loan ? t('lockers.opening.registerTitle', { subHead: loan.subHead }) : t('lockers.opening.notFound')}
        restoreFocusSelector={lastId.current ? `[data-row-id="${CSS.escape(lastId.current)}"]` : undefined}
        onClose={panel.close}
        labels={{
          close: t('common.close'), prev: t('common.panelPrev'), next: t('common.panelNext'), expand: t('common.panelExpand'),
          position: (i, total) => t('common.panelPosition', { index: i, total }),
        }}
      >
        {loan ? <RegisterForm key={loan.loanId} loan={loan} purities={purities} /> : null}
      </SidePanel>
    </>
  );
}
