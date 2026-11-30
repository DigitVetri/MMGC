'use client';
// Owner: 3a track D. Payout queue (list + side panel) and the prepare / check / cancel / proof forms.
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import type { ColumnDef } from '@tanstack/react-table';
import { Alert, Badge, Button, DataTable, Field, Input, Money, Select, SidePanel } from '@mmgc/ui';
import { ConfirmButton } from '@/components/confirm-button';
import { SubmitButton } from '@/components/submit-button';
import { useFormAction } from '@/components/use-form-action';
import { useListPanel } from '@/components/use-list-panel';
import { IDLE, type ActionState } from '@/lib/action-state';
import { IDEMPOTENCY_FIELD, newIdempotencyKey } from '@/lib/idempotency';
import { attachProofAction, cancelPayoutAction, checkPayoutAction, preparePayoutAction } from './actions';

export interface QueueRow {
  /** request id (to prepare) or payout id (to check) */
  id: string;
  kind: 'prepare' | 'check';
  ref: string;
  customerCid: string;
  customerName: string;
  amountPaise: string;
  preparedByName: string | null;
  /** ISO time the row started waiting (sorting) and its relative text (formatted on the server). */
  since: string | null;
  sinceText: string | null;
}

export function PayoutQueue({ rows, panelTitle, children }: { rows: QueueRow[]; panelTitle: string; children: ReactNode }) {
  const t = useTranslations();
  const panel = useListPanel();
  const [order, setOrder] = useState<string[]>(() => rows.map((r) => r.id));
  const lastId = useRef<string | null>(null);
  useEffect(() => { if (panel.openId) lastId.current = panel.openId; }, [panel.openId]);
  const { openId, open, replaceOpen } = panel;
  const onRowOpen = useCallback((id: string) => (openId ? replaceOpen(id) : open(id)), [openId, open, replaceOpen]);
  const onOrderChange = useCallback((ids: string[]) => setOrder(ids), []);

  const columns = useMemo<ColumnDef<QueueRow, unknown>[]>(() => [
    { id: 'ref', accessorKey: 'ref', header: t('payout.colRequest'), meta: { label: t('payout.colRequest') },
      cell: ({ row }) => <span className="font-medium tabular-nums text-ink">{row.original.ref}</span> },
    { id: 'customer', accessorKey: 'customerName', header: t('payout.colCustomer'), meta: { label: t('payout.colCustomer') },
      cell: ({ row }) => (
        <div>
          <p className="text-ink">{row.original.customerName}</p>
          <p className="text-xs tabular-nums text-muted">{row.original.customerCid}</p>
        </div>
      ) },
    { id: 'amount', accessorFn: (r) => Number(BigInt(r.amountPaise) / 100n), header: t('payout.colAmount'), meta: { label: t('payout.colAmount') },
      cell: ({ row }) => <Money paise={row.original.amountPaise} /> },
    { id: 'stage', accessorKey: 'kind', header: t('payout.colStage'), meta: { label: t('payout.colStage') },
      cell: ({ row }) => row.original.kind === 'prepare'
        ? <Badge tone="warn">{t('payout.stagePrepare')}</Badge>
        : <Badge tone="navy">{t('payout.stageCheck')}</Badge> },
    { id: 'preparedBy', accessorFn: (r) => r.preparedByName ?? '', header: t('payout.colPreparedBy'), meta: { label: t('payout.colPreparedBy') },
      cell: ({ row }) => row.original.preparedByName ?? '—' },
    { id: 'since', accessorFn: (r) => r.since ?? '', header: t('payout.colWaiting'), meta: { label: t('payout.colWaiting') },
      cell: ({ row }) => (row.original.sinceText ? <span className="tabular-nums">{row.original.sinceText}</span> : '—') },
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
        caption={t('payout.waitingCaption')}
        emptyText={t('payout.waitingEmpty')}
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

type Upload = { status: 'idle' } | { status: 'uploading' } | { status: 'done'; documentId: string; name: string } | { status: 'error'; message: string };

/** Uploads the proof as soon as a file is picked (route handler — files can be up to 10 MB); keeps its document id in a hidden field. */
export function ProofUpload({ requestId, inputId }: { requestId: string; inputId: string }) {
  const t = useTranslations('payout');
  const [up, setUp] = useState<Upload>({ status: 'idle' });
  const onChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) { setUp({ status: 'idle' }); return; }
    if (file.size > 10 * 1024 * 1024) { setUp({ status: 'error', message: t('proofTooLarge') }); return; }
    setUp({ status: 'uploading' });
    const fd = new FormData();
    fd.set('file', file);
    fd.set('requestId', requestId);
    fd.set(IDEMPOTENCY_FIELD, newIdempotencyKey());
    try {
      const res = await fetch('/accounts/payouts/proof', { method: 'POST', body: fd, credentials: 'same-origin' });
      const body = (await res.json().catch(() => null)) as { ok?: boolean; documentId?: string; message?: string } | null;
      if (res.ok && body?.ok && body.documentId) setUp({ status: 'done', documentId: body.documentId, name: file.name });
      else setUp({ status: 'error', message: body?.message ?? t('proofFailed') });
    } catch {
      setUp({ status: 'error', message: t('proofFailed') });
    }
  };
  return (
    <Field label={t('proofLabel')} htmlFor={inputId} hint={t('proofHint')} error={up.status === 'error' ? up.message : undefined}>
      <div>
        <input
          id={inputId}
          type="file"
          accept="image/jpeg,image/png,image/webp,application/pdf"
          onChange={onChange}
          className="block min-h-11 w-full text-sm text-ink file:mr-3 file:min-h-11 file:rounded-lg file:border file:border-line file:bg-sunken file:px-3 file:text-ink"
        />
        <input type="hidden" name="proofDocumentId" value={up.status === 'done' ? up.documentId : ''} />
        {up.status === 'uploading' && <p className="mt-1 text-xs text-muted" role="status">{t('proofUploading')}</p>}
        {up.status === 'done' && <p className="mt-1 text-xs text-ok" role="status">✓ {up.name}</p>}
      </div>
    </Field>
  );
}

/**
 * D-4 (optional): photos of the whole lot taken at the counter before "Check and pay". Each is uploaded as soon as it
 * is picked (route handler); the stored keys go with the check and become the lot's reference photos. Without any,
 * the jewels' appraisal photos are used.
 */
function LotPhotos({ payoutId }: { payoutId: string }) {
  const t = useTranslations('payout');
  const [keys, setKeys] = useState<string[]>([]);
  const [status, setStatus] = useState<{ kind: 'idle' | 'uploading' } | { kind: 'error'; message: string }>({ kind: 'idle' });
  const inputId = `lot-photos-${payoutId.slice(0, 8)}`;
  const onChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = [...(e.target.files ?? [])].slice(0, 8 - keys.length);
    for (const file of files) {
      if (file.size > 10 * 1024 * 1024) { setStatus({ kind: 'error', message: t('lotPhotoTooLarge') }); continue; }
      setStatus({ kind: 'uploading' });
      const fd = new FormData();
      fd.set('file', file);
      fd.set('payoutId', payoutId);
      fd.set(IDEMPOTENCY_FIELD, newIdempotencyKey());
      try {
        const res = await fetch('/accounts/payouts/proof/lot', { method: 'POST', body: fd, credentials: 'same-origin' });
        const body = (await res.json().catch(() => null)) as { ok?: boolean; key?: string; message?: string } | null;
        if (res.ok && body?.ok && body.key) {
          setKeys((k) => [...k, body.key!]);
          setStatus({ kind: 'idle' });
        } else setStatus({ kind: 'error', message: body?.message ?? t('lotPhotoFailed') });
      } catch {
        setStatus({ kind: 'error', message: t('lotPhotoFailed') });
      }
    }
    e.target.value = '';
  };
  return (
    <Field label={t('lotPhotosLabel')} htmlFor={inputId} hint={t('lotPhotosHint')} error={status.kind === 'error' ? status.message : undefined}>
      <div>
        <input
          id={inputId}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          capture="environment"
          multiple
          disabled={keys.length >= 8}
          onChange={onChange}
          className="block min-h-11 w-full text-sm text-ink file:mr-3 file:min-h-11 file:rounded-lg file:border file:border-line file:bg-sunken file:px-3 file:text-ink"
        />
        {keys.map((k) => <input key={k} type="hidden" name="referencePhotoKeys" value={k} />)}
        {status.kind === 'uploading' && <p className="mt-1 text-xs text-muted" role="status">{t('lotPhotoUploading')}</p>}
        {keys.length > 0 && <p className="mt-1 text-xs text-ok" role="status">{t('lotPhotosTaken', { count: keys.length })}</p>}
      </div>
    </Field>
  );
}

export interface PrepareFormProps {
  requestId: string;
  requestRef: string;
  version: number;
  cashAllowed: boolean;
  cashBlockedText: string;
  cashLimitHint: string;
  cashAccounts: { id: string; name: string }[];
  bankSources: { id: string; label: string }[];
  customerBanks: { id: string; label: string }[];
  /** Decision Q5: the customer's saved UPI ids (masked); a UPI payout goes only to one of these. */
  customerUpiIds: { id: string; label: string }[];
}

export function PrepareForm(p: PrepareFormProps) {
  const t = useTranslations('payout');
  const { state, pending, onSubmit } = useFormAction(preparePayoutAction, IDLE as ActionState);
  const [mode, setMode] = useState<'CASH' | 'BANK' | 'UPI'>(p.cashAllowed ? 'CASH' : 'BANK');
  const fe = state.status === 'error' ? state.fieldErrors ?? {} : {};
  const id = (k: string) => `pp-${p.requestId.slice(0, 8)}-${k}`;
  return (
    <form method="post" onSubmit={onSubmit} className="space-y-4">
      <input type="hidden" name="requestId" value={p.requestId} />
      <input type="hidden" name="expectedVersion" value={p.version} />
      <input type="hidden" name="ref" value={p.requestRef} />
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium text-ink">{t('modeLabel')}</legend>
        <div className="flex flex-wrap gap-2">
          {(['CASH', 'BANK', 'UPI'] as const).map((m) => (
            <label key={m} className="flex min-h-11 items-center gap-2 rounded-lg border border-line px-3 text-sm has-[:checked]:border-accent has-[:disabled]:opacity-50">
              <input type="radio" name="mode" value={m} checked={mode === m} disabled={m === 'CASH' && !p.cashAllowed} onChange={() => setMode(m)} className="size-4" />
              {t(`mode.${m}`)}
            </label>
          ))}
        </div>
        <p className="text-xs text-muted">{p.cashAllowed ? p.cashLimitHint : p.cashBlockedText}</p>
        {fe.mode && <p className="text-xs text-danger" role="alert">{fe.mode}</p>}
      </fieldset>

      {mode === 'CASH' ? (
        <Field label={t('sourceLabel')} htmlFor={id('src')} hint={t('sourceHint')} error={fe.sourceAccountId}>
          <Select id={id('src')} name="sourceCash" defaultValue={p.cashAccounts[0]?.id}>
            {p.cashAccounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </Select>
        </Field>
      ) : p.bankSources.length === 0 ? (
        <Alert tone="warn">{t('noBankAccounts')}</Alert>
      ) : (
        <Field label={t('sourceLabel')} htmlFor={id('src')} hint={t('sourceHint')} error={fe.sourceAccountId}>
          <Select id={id('src')} name="sourceBank" defaultValue={p.bankSources[0]?.id}>
            {p.bankSources.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}
          </Select>
        </Field>
      )}

      {mode === 'BANK' && (p.customerBanks.length === 0 ? (
        <Alert tone="warn">{t('noCustomerBank')}</Alert>
      ) : (
        <Field label={t('beneficiaryLabel')} htmlFor={id('ben')} error={fe.beneficiaryKycSecretId}>
          <Select id={id('ben')} name="beneficiaryKycSecretId" defaultValue={p.customerBanks[0]?.id}>
            {p.customerBanks.map((b) => <option key={b.id} value={b.id}>{b.label}</option>)}
          </Select>
        </Field>
      ))}
      {mode === 'UPI' && (p.customerUpiIds.length === 0 ? (
        <Alert tone="warn">{t('noCustomerUpi')}</Alert>
      ) : (
        <Field label={t('upiLabel')} htmlFor={id('upi')} hint={t('upiHint')} error={fe.beneficiaryUpiSecretId}>
          <Select id={id('upi')} name="beneficiaryUpiSecretId" defaultValue={p.customerUpiIds[0]?.id}>
            {p.customerUpiIds.map((u) => <option key={u.id} value={u.id}>{u.label}</option>)}
          </Select>
        </Field>
      ))}
      <Field label={mode === 'CASH' ? t('referenceCashLabel') : t('referenceLabel')} htmlFor={id('ref')} hint={t('referenceHint')} error={fe.reference}>
        <Input id={id('ref')} name="reference" autoComplete="off" spellCheck={false} required={mode !== 'CASH'} />
      </Field>
      {mode !== 'CASH' && <ProofUpload requestId={p.requestId} inputId={id('proof')} />}
      {state.status === 'error' && <Alert tone="danger">{state.message}</Alert>}
      <SubmitButton pending={pending} pendingText={t('preparing')}>{t('prepareSubmit')}</SubmitButton>
    </form>
  );
}

/** Check and pay (two-step confirm). When the person may not check (preparer / raiser), the button is shown disabled with why. */
export function CheckForm({ payoutId, version, amountText, blockedReason }: { payoutId: string; version: number; amountText: string; blockedReason: string | null }) {
  const t = useTranslations('payout');
  const tc = useTranslations('common');
  const { state, pending, onSubmit } = useFormAction(checkPayoutAction, IDLE as ActionState);
  if (blockedReason) {
    return (
      <div className="space-y-2">
        <Alert tone="warn">{blockedReason}</Alert>
        <Button type="button" disabled aria-disabled="true">{t('checkSubmit')}</Button>
      </div>
    );
  }
  return (
    <form method="post" onSubmit={onSubmit} className="space-y-2">
      <input type="hidden" name="payoutId" value={payoutId} />
      <input type="hidden" name="expectedVersion" value={version} />
      <LotPhotos payoutId={payoutId} />
      {state.status === 'error' && <Alert tone="danger">{state.message}</Alert>}
      <ConfirmButton
        label={t('checkSubmit')}
        confirmLabel={t('checkConfirm', { amount: amountText })}
        cancelLabel={tc('cancel')}
        variant="primary"
        resetKey={payoutId}
        pending={pending}
      />
    </form>
  );
}

export function AttachProofForm({ payoutId, version, requestId }: { payoutId: string; version: number; requestId: string }) {
  const t = useTranslations('payout');
  const { state, pending, onSubmit } = useFormAction(attachProofAction, IDLE as ActionState);
  return (
    <form method="post" onSubmit={onSubmit} className="space-y-3">
      <input type="hidden" name="payoutId" value={payoutId} />
      <input type="hidden" name="expectedVersion" value={version} />
      <ProofUpload requestId={requestId} inputId={`ap-${payoutId.slice(0, 8)}`} />
      {state.status === 'error' && <Alert tone="danger">{state.message}</Alert>}
      {state.status === 'ok' && state.message && <Alert tone="ok">{state.message}</Alert>}
      <SubmitButton pending={pending} variant="secondary">{t('attachSubmit')}</SubmitButton>
    </form>
  );
}

export function CancelPayoutForm({ payoutId, version }: { payoutId: string; version: number }) {
  const t = useTranslations('payout');
  const tc = useTranslations('common');
  const { state, pending, onSubmit } = useFormAction(cancelPayoutAction, IDLE as ActionState);
  const fe = state.status === 'error' ? state.fieldErrors ?? {} : {};
  const inputId = `cp-${payoutId.slice(0, 8)}`;
  return (
    <form method="post" onSubmit={onSubmit} className="space-y-3">
      <input type="hidden" name="payoutId" value={payoutId} />
      <input type="hidden" name="expectedVersion" value={version} />
      <Field label={t('cancelReason')} htmlFor={inputId} hint={t('cancelHelp')} error={fe.reason}>
        <Input id={inputId} name="reason" required minLength={3} maxLength={500} />
      </Field>
      {state.status === 'error' && !fe.reason && <Alert tone="danger">{state.message}</Alert>}
      <ConfirmButton label={t('cancelSubmit')} confirmLabel={t('cancelConfirm')} cancelLabel={tc('cancel')} resetKey={payoutId} pending={pending} />
    </form>
  );
}
