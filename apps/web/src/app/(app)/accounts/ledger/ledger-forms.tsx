'use client';
// Owner: 3a track D. Postings list (+ drill-down side panel) and the ledger forms.
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import type { ColumnDef } from '@tanstack/react-table';
import { Alert, Badge, Button, DataTable, Field, Input, Money, SidePanel } from '@mmgc/ui';
import { ConfirmButton } from '@/components/confirm-button';
import { SubmitButton } from '@/components/submit-button';
import { useFormAction } from '@/components/use-form-action';
import { useListPanel } from '@/components/use-list-panel';
import { IDLE, type ActionState } from '@/lib/action-state';
import { addBankAccountAction, decideReversalAction, postOpeningBalancesAction, requestReversalAction } from './actions';

export interface TxnRow {
  id: string;
  txnNo: number;
  businessDate: string;
  kind: string;
  narration: string;
  amountPaise: string;
  reversed: boolean;
}

export function PostingsList({ rows, panelTitle, caption, children }: { rows: TxnRow[]; panelTitle: string; caption: string; children: ReactNode }) {
  const t = useTranslations();
  const panel = useListPanel();
  const [order, setOrder] = useState<string[]>(() => rows.map((r) => r.id));
  const lastId = useRef<string | null>(null);
  useEffect(() => { if (panel.openId) lastId.current = panel.openId; }, [panel.openId]);
  const { openId, open, replaceOpen } = panel;
  const onRowOpen = useCallback((id: string) => (openId ? replaceOpen(id) : open(id)), [openId, open, replaceOpen]);
  const onOrderChange = useCallback((ids: string[]) => setOrder(ids), []);
  const columns = useMemo<ColumnDef<TxnRow, unknown>[]>(() => [
    { id: 'txnNo', accessorKey: 'txnNo', header: t('ledger.colNo'), meta: { label: t('ledger.colNo') },
      cell: ({ row }) => <span className="tabular-nums">{row.original.txnNo}</span> },
    { id: 'date', accessorKey: 'businessDate', header: t('ledger.colDate'), meta: { label: t('ledger.colDate') },
      cell: ({ row }) => <span className="tabular-nums">{row.original.businessDate}</span> },
    { id: 'kind', accessorKey: 'kind', header: t('ledger.colKind'), meta: { label: t('ledger.colKind') },
      cell: ({ row }) => (
        <div className="flex flex-wrap justify-end gap-1 sm:justify-start">
          <Badge tone={row.original.kind === 'REVERSAL' ? 'warn' : 'navy'}>{t(`ledger.kind.${row.original.kind}`)}</Badge>
          {row.original.reversed && <Badge tone="neutral">{t('ledger.reversedBadge')}</Badge>}
        </div>
      ) },
    { id: 'narration', accessorKey: 'narration', header: t('ledger.colNarration'), enableSorting: false, meta: { label: t('ledger.colNarration') } },
    { id: 'amount', accessorFn: (r) => Number(BigInt(r.amountPaise) / 100n), header: t('ledger.colAmount'), meta: { label: t('ledger.colAmount') },
      cell: ({ row }) => <Money paise={row.original.amountPaise} /> },
  ], [t]);
  const index = panel.openId ? order.indexOf(panel.openId) : -1;
  const prevId = index > 0 ? order[index - 1] : undefined;
  const nextId = index >= 0 && index < order.length - 1 ? order[index + 1] : undefined;
  return (
    <>
      <DataTable
        columns={columns}
        data={rows}
        getRowId={(r) => r.id}
        caption={caption}
        emptyText={t('ledger.transactionsEmpty')}
        numberLabel={t('common.number')}
        activeRowId={panel.openId}
        sorting={panel.sorting}
        onSortingChange={panel.setSorting}
        onRowOpen={onRowOpen}
        onOrderChange={onOrderChange}
      />
      <SidePanel
        open={!!panel.openId}
        title={panelTitle}
        restoreFocusSelector={lastId.current ? `[data-row-id="${CSS.escape(lastId.current)}"]` : undefined}
        onClose={panel.close}
        onPrev={prevId ? () => panel.replaceOpen(prevId) : undefined}
        onNext={nextId ? () => panel.replaceOpen(nextId) : undefined}
        position={index >= 0 ? { index, total: order.length } : undefined}
        labels={{
          close: t('common.close'), prev: t('common.panelPrev'), next: t('common.panelNext'), expand: t('common.panelExpand'),
          position: (i, total) => t('common.panelPosition', { index: i, total }),
        }}
      >
        {children}
      </SidePanel>
    </>
  );
}

export function RequestReversalForm({ transactionId }: { transactionId: string }) {
  const t = useTranslations('ledger');
  const { state, pending, onSubmit } = useFormAction(requestReversalAction, IDLE as ActionState);
  const fe = state.status === 'error' ? state.fieldErrors ?? {} : {};
  const id = `rr-${transactionId.slice(0, 8)}`;
  return (
    <form method="post" onSubmit={onSubmit} className="space-y-3">
      <input type="hidden" name="transactionId" value={transactionId} />
      <Field label={t('reversalReasonLabel')} htmlFor={id} error={fe.reason}>
        <Input id={id} name="reason" required minLength={3} maxLength={500} />
      </Field>
      {state.status === 'error' && !fe.reason && <Alert tone="danger">{state.message}</Alert>}
      {state.status === 'ok' && state.message && <Alert tone="ok">{state.message}</Alert>}
      <SubmitButton pending={pending} variant="secondary">{t('reversalSubmit')}</SubmitButton>
    </form>
  );
}

/** MD: approve (two-step) or reject (reveals an optional note) a reversal request. */
export function DecideReversalForms({ transactionId }: { transactionId: string }) {
  const t = useTranslations('ledger');
  const tc = useTranslations('common');
  const approve = useFormAction(decideReversalAction, IDLE as ActionState);
  const reject = useFormAction(decideReversalAction, IDLE as ActionState);
  const [rejecting, setRejecting] = useState(false);
  const error = approve.state.status === 'error' ? approve.state.message : reject.state.status === 'error' ? reject.state.message : null;
  const ok = approve.state.status === 'ok' ? approve.state.message : reject.state.status === 'ok' ? reject.state.message : null;
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-start gap-2">
        <form method="post" onSubmit={approve.onSubmit}>
          <input type="hidden" name="transactionId" value={transactionId} />
          <input type="hidden" name="decision" value="APPROVE" />
          <ConfirmButton label={t('reversalApprove')} confirmLabel={t('reversalApproveConfirm')} cancelLabel={tc('cancel')} resetKey={transactionId} pending={approve.pending} />
        </form>
        {!rejecting && <Button type="button" variant="ghost" onClick={() => setRejecting(true)}>{t('reversalReject')}</Button>}
      </div>
      {rejecting && (
        <form method="post" onSubmit={reject.onSubmit} className="flex flex-wrap items-end gap-2">
          <input type="hidden" name="transactionId" value={transactionId} />
          <input type="hidden" name="decision" value="REJECT" />
          <Input name="note" aria-label={t('reversalRejectNote')} placeholder={t('reversalRejectNote')} className="max-w-64" />
          <Button type="submit" variant="danger" disabled={reject.pending} aria-busy={reject.pending}>{t('reversalRejectConfirm')}</Button>
        </form>
      )}
      {error && <Alert tone="danger">{error}</Alert>}
      {ok && <Alert tone="ok">{ok}</Alert>}
    </div>
  );
}

export function AddBankAccountForm() {
  const t = useTranslations('ledger');
  const { state, pending, onSubmit } = useFormAction(addBankAccountAction, IDLE as ActionState);
  const formRef = useRef<HTMLFormElement>(null);
  useEffect(() => { if (state.status === 'ok') formRef.current?.reset(); }, [state]);
  const fe = state.status === 'error' ? state.fieldErrors ?? {} : {};
  return (
    <form ref={formRef} method="post" onSubmit={onSubmit} className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label={t('bankName')} htmlFor="ba-name" hint={t('bankNameHint')} error={fe.name}><Input id="ba-name" name="name" required /></Field>
        <Field label={t('bankBank')} htmlFor="ba-bank" error={fe.bankName}><Input id="ba-bank" name="bankName" required /></Field>
        <Field label={t('bankLast4')} htmlFor="ba-last4" error={fe.last4}>
          <Input id="ba-last4" name="last4" inputMode="numeric" pattern="[0-9]{4}" maxLength={4} autoComplete="off" required />
        </Field>
      </div>
      {state.status === 'error' && <Alert tone="danger">{state.message}</Alert>}
      {state.status === 'ok' && state.message && <Alert tone="ok">{state.message}</Alert>}
      <SubmitButton pending={pending} variant="secondary">{t('bankSubmit')}</SubmitButton>
    </form>
  );
}

export function OpeningBalancesForm() {
  const t = useTranslations('ledger');
  const { state, pending, onSubmit } = useFormAction(postOpeningBalancesAction, IDLE as ActionState);
  return (
    <form method="post" onSubmit={onSubmit} className="space-y-3">
      {state.status === 'error' && <Alert tone="danger">{state.message}</Alert>}
      {state.status === 'ok' && state.message && <Alert tone="ok">{state.message}</Alert>}
      <SubmitButton pending={pending} variant="secondary">{t('openingSubmit')}</SubmitButton>
    </form>
  );
}
