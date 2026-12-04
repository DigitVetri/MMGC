'use client';
// Owner: T3. Documents on file: upload, versions, view/download, AI reading + person confirmation, verification.
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { useFormatter, useTranslations } from 'next-intl';
import { CUSTOMER_UPLOAD_DOCUMENT_TYPES, LOAN_DOCUMENT_TYPES, addDays, type DocumentType } from '@mmgc/domain';
import { Alert, Badge, Button, Card, EmptyState, Field, Input, Select, Textarea, buttonClass, cn, type BadgeTone } from '@mmgc/ui';
import { ConfirmButton } from '@/components/confirm-button';
import { useFormAction } from '@/components/use-form-action';
import { IDLE, type ActionState } from '@/lib/action-state';
import { IDEMPOTENCY_FIELD, newIdempotencyKey } from '@/lib/idempotency';
import {
  confirmFieldsAction, readWithAiAction, revealDocumentAction, verifyDocumentAction, type AiReadResult, type ConfirmFieldsResult, type RevealDocumentResult,
} from './actions';
import { DuplicateConfirm } from '@/components/duplicate-confirm';
import type { DocView, DocumentsPermissions } from './types';
import { DocHeading } from './heading';

/** Mirrors @mmgc/kyc DOCUMENT_MAX_BYTES / LOW_CONFIDENCE (kept here so the client bundle does not pull in the server package). */
const MAX_BYTES = 10 * 1024 * 1024;
const LOW_CONFIDENCE = 0.9; // Stage 10 · A (DV 10.040): red below 90 %; below 60 % or an always-retyped field comes back blank to type
const RETYPE_FIELDS = new Set(['accountNumber']);
const ACCEPT = 'image/jpeg,image/png,image/webp,application/pdf';
const VAULT_FIELDS = new Set(['pan', 'accountNumber']);

const STATUS_TONE: Record<DocView['verificationStatus'], BadgeTone> = { PENDING: 'neutral', VERIFIED: 'ok', REJECTED: 'danger' };

function useDates() {
  const format = useFormatter();
  return {
    when: (iso: string) => format.dateTime(new Date(iso), { dateStyle: 'medium', timeStyle: 'short' }),
    day: (ymd: string) => format.dateTime(new Date(`${ymd}T00:00:00+05:30`), { dateStyle: 'medium' }),
    time: (ms: number) => format.dateTime(new Date(ms), { timeStyle: 'short' }),
  };
}

type UploadState = { status: 'idle' } | { status: 'ok'; message: string } | { status: 'error'; message: string; fieldErrors?: Record<string, string> };

function UploadForm({ customerId, currentTypes, onUploaded }: { customerId: string; currentTypes: Set<DocumentType>; onUploaded: (id: string) => void }) {
  const t = useTranslations('documents');
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [type, setType] = useState('');
  const [state, setState] = useState<UploadState>({ status: 'idle' });
  const [pending, setPending] = useState(false);
  const keyRef = useRef<string | null>(null);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const fd = new FormData(form);
    const camera = fd.get('camera');
    const picked = fd.get('file');
    const file = camera instanceof File && camera.size > 0 ? camera : picked instanceof File && picked.size > 0 ? picked : null;
    fd.delete('camera');
    if (!type) return setState({ status: 'error', message: t('upload.noType'), fieldErrors: { type: t('upload.noType') } });
    if (!file) return setState({ status: 'error', message: t('upload.noFile'), fieldErrors: { file: t('upload.noFile') } });
    if (file.size > MAX_BYTES) return setState({ status: 'error', message: t('upload.tooLarge'), fieldErrors: { file: t('upload.tooLarge') } });
    if (!ACCEPT.split(',').includes(file.type)) return setState({ status: 'error', message: t('upload.wrongType'), fieldErrors: { file: t('upload.wrongType') } });
    fd.set('file', file);
    keyRef.current ??= newIdempotencyKey();
    fd.set(IDEMPOTENCY_FIELD, keyRef.current);
    setPending(true);
    try {
      const res = await fetch('/api/documents/upload', { method: 'POST', body: fd, credentials: 'same-origin' });
      const body = (await res.json().catch(() => null)) as
        | { ok: true; documentId: string; version: number }
        | { ok: false; message: string; fieldErrors?: Record<string, string> }
        | null;
      if (!body) return setState({ status: 'error', message: t('upload.failed') });
      if (!body.ok) return setState({ status: 'error', message: body.message, fieldErrors: body.fieldErrors });
      keyRef.current = null;
      form.reset();
      setType('');
      setOpen(false);
      setState({ status: 'ok', message: t('upload.doneNext', { version: body.version }) });
      onUploaded(body.documentId);
      router.refresh();
    } catch {
      setState({ status: 'error', message: t('upload.failed') });
    } finally {
      setPending(false);
    }
  }

  const err = state.status === 'error' ? state.fieldErrors ?? {} : {};
  if (!open) {
    return (
      <div className="space-y-3 px-4 py-3">
        {state.status === 'ok' && <Alert tone="ok">{state.message}</Alert>}
        <Button onClick={() => { setOpen(true); setState({ status: 'idle' }); }}>{t('upload.open')}</Button>
      </div>
    );
  }
  return (
    <form method="post" encType="multipart/form-data" onSubmit={onSubmit} className="space-y-4 border-b border-line px-4 py-4" aria-labelledby="doc-upload-title">
      <DocHeading offset={1} id="doc-upload-title" className="font-medium text-ink">{t('upload.title')}</DocHeading>
      <input type="hidden" name="customerId" value={customerId} />
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t('upload.type')} htmlFor="doc-type" error={err.type} hint={type && currentTypes.has(type as DocumentType) && type !== 'OTHER' ? t('upload.replaces', { type: t(`types.${type as DocumentType}`) }) : undefined}>
          <Select id="doc-type" name="type" value={type} onChange={(e) => setType(e.target.value)} required>
            <option value="">{t('upload.chooseType')}</option>
            {CUSTOMER_UPLOAD_DOCUMENT_TYPES.map((d) => <option key={d} value={d}>{t(`types.${d}`)}</option>)}
          </Select>
        </Field>
        <Field label={t('upload.expiry')} htmlFor="doc-expiry" hint={t('upload.expiryHint')} error={err.expiryDate}>
          <Input id="doc-expiry" name="expiryDate" type="date" />
        </Field>
        <Field label={t('upload.file')} htmlFor="doc-file" error={err.file}>
          <input
            id="doc-file" name="file" type="file" accept={ACCEPT}
            className="block min-h-11 w-full text-sm text-ink file:mr-3 file:min-h-11 file:rounded-lg file:border-0 file:bg-navy file:px-3 file:text-on-navy sm:file:min-h-9"
          />
        </Field>
        <Field label={t('upload.camera')} htmlFor="doc-camera">
          <input
            id="doc-camera" name="camera" type="file" accept="image/*" capture="environment"
            className="block min-h-11 w-full text-sm text-ink file:mr-3 file:min-h-11 file:rounded-lg file:border file:border-line file:bg-surface file:px-3 file:text-ink sm:file:min-h-9"
          />
        </Field>
      </div>
      {state.status === 'error' && <Alert tone="danger">{state.message}</Alert>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={pending} aria-busy={pending}>{pending ? t('upload.uploading') : t('upload.submit')}</Button>
        <Button variant="ghost" onClick={() => { setOpen(false); setState({ status: 'idle' }); }}>{t('upload.cancel')}</Button>
      </div>
    </form>
  );
}

function FieldsForm({ doc, canEdit, canIdNumbers, aiOn, aadhaarQrVerified }: {
  doc: DocView; canEdit: boolean; canIdNumbers: boolean; aiOn: boolean; aadhaarQrVerified: boolean;
}) {
  const t = useTranslations('documents');
  const read = useFormAction(readWithAiAction, IDLE as ActionState<AiReadResult>);
  const ai = read.state.status === 'ok' && read.state.data?.documentId === doc.id ? read.state.data : null;
  // Fields the person must tick "I checked this" for (AI confidence under LOW_CONFIDENCE), M-4.
  const lowFields = new Set<string>();
  const confirm = useFormAction(confirmFieldsAction, IDLE as ActionState<ConfirmFieldsResult>, {
    prepare: (fd) => {
      for (const f of lowFields) if (fd.get(`checked-${f}`) !== 'on') throw new Error(t('read.checkLowFirst'));
      fd.set('fields', JSON.stringify(Object.fromEntries(doc.fieldNames.map((f) => [f, String(fd.get(`f-${f}`) ?? '')]))));
      for (const f of doc.fieldNames) { fd.delete(`f-${f}`); fd.delete(`checked-${f}`); }
    },
  });
  if (doc.fieldNames.length === 0) return null;
  const errors = confirm.state.status === 'error' ? confirm.state.fieldErrors ?? {} : {};
  const duplicates = confirm.state.status === 'ok' ? confirm.state.data?.duplicates : undefined;
  const isAadhaar = doc.type === 'AADHAAR';
  // C1: the AI result can show full ID numbers, so only staff who may store them (front desk, Compliance) run it.
  // N2: never for a document whose details are confirmed: a re-read would show the stored numbers in full (a reveal).
  const canAi = aiOn && doc.aiReadable && canEdit && canIdNumbers && !(isAadhaar && aadhaarQrVerified) && !doc.fieldsConfirmed;
  return (
    <section aria-labelledby={`fields-${doc.id}`} className="space-y-3">
      <DocHeading offset={2} id={`fields-${doc.id}`} className="font-medium text-ink">{t('read.title')}</DocHeading>
      {canEdit && (canAi ? (
        <form method="post" onSubmit={read.onSubmit} className="space-y-2">
          <input type="hidden" name="documentId" value={doc.id} />
          {isAadhaar && (
            // I-2: the printed Aadhaar goes to AI only when its QR code could not be read; the person says so.
            <label className="flex min-h-11 items-start gap-2 text-sm sm:min-h-9">
              <input type="checkbox" name="qrUnreadable" required className="mt-1 size-4 accent-[var(--color-navy)]" aria-describedby={`${doc.id}-qr-hint`} />
              <span>
                {t('read.qrUnreadable')}
                <span id={`${doc.id}-qr-hint`} className="block text-xs text-muted">{t('read.qrUnreadableHint')}</span>
              </span>
            </label>
          )}
          <div className="flex flex-wrap items-center gap-3">
            <Button type="submit" variant="secondary" disabled={read.pending} aria-busy={read.pending}>
              {read.pending ? t('read.aiReading') : t('read.aiButton')}
            </Button>
            {read.state.status === 'ok' && <span role="status" className="text-sm text-muted">{read.state.message}</span>}
          </div>
        </form>
      ) : (
        <p className="text-sm text-muted">
          {aiOn && isAadhaar && aadhaarQrVerified ? t('read.qrVerified')
            : aiOn && doc.fieldsConfirmed && doc.aiReadable ? t('read.aiConfirmed')
            : aiOn && !doc.aiReadable ? t('read.aiCannot')
              : aiOn && !canIdNumbers ? t('read.aiNeedsDesk') : t('read.aiOff')}
        </p>
      ))}
      {read.state.status === 'error' && <Alert tone="danger">{read.state.message}</Alert>}
      {doc.fieldsConfirmed && !ai && <p className="text-sm text-ok">{t('read.confirmedBy')}</p>}
      {/* key: a new AI read replaces the default values shown */}
      <form key={ai?.readAt ?? 'saved'} method="post" onSubmit={confirm.onSubmit} className="space-y-3">
        <input type="hidden" name="documentId" value={doc.id} />
        <div className="grid gap-3 sm:grid-cols-2">
          {doc.fieldNames.map((f) => {
            const aiField = ai?.fields[f];
            // Stored confidences describe an AI read nobody has confirmed yet; after confirmation they are not shown (M-3).
            const conf = aiField ? aiField.confidence : ai ? undefined : doc.source === 'AI' && !doc.fieldsConfirmed ? doc.confidence?.[f] : undefined;
            const id = `${doc.id}-${f}`;
            const lockedId = VAULT_FIELDS.has(f) && !canIdNumbers;
            // Without customers.edit the full number cannot be confirmed: show (and send back) only the masked value on file.
            const value = lockedId ? doc.extracted?.[f] ?? '' : aiField ? aiField.value ?? '' : doc.extracted?.[f] ?? '';
            const typeIt = !!aiField && aiField.value === null && aiField.confidence > 0;
            const low = !lockedId && conf !== undefined && conf < LOW_CONFIDENCE && !typeIt;
            if (low) lowFields.add(f);
            const percent = conf !== undefined ? Math.round(conf * 100) : 0;
            const hint = [
              lockedId ? t('read.idNumbersOnlyDesk') : null,
              lockedId || conf === undefined ? null : typeIt ? (RETYPE_FIELDS.has(f) ? t('read.retype') : t('read.typeIt', { percent })) : aiField && aiField.value === null ? t('read.notRead') : low ? t('read.lowConfidence', { percent }) : t('read.confidence', { percent }),
              VAULT_FIELDS.has(f) && !lockedId ? t('read.vaultHint') : null,
            ].filter(Boolean).join(' ');
            return (
              <div key={f} className={cn(low && 'rounded-lg border border-danger bg-danger-soft p-2', typeIt && 'rounded-lg border border-warn bg-warn-soft p-2', f === 'address' && 'sm:col-span-2')} data-low-confidence={low || undefined}>
                <Field label={t(`fields.${f}` as 'fields.name')} htmlFor={id} hint={hint || undefined} error={errors[f]}>
                  {f === 'address'
                    ? <Textarea id={id} name={`f-${f}`} defaultValue={value} disabled={!canEdit} />
                    : <Input id={id} name={`f-${f}`} type={f === 'dob' ? 'date' : 'text'} defaultValue={value} disabled={!canEdit} readOnly={lockedId} autoComplete="off" />}
                </Field>
                {low && canEdit && (
                  <label className="mt-1 flex min-h-11 items-center gap-2 text-sm sm:min-h-9">
                    <input type="checkbox" name={`checked-${f}`} required className="size-4 accent-[var(--color-navy)]" />
                    {t('read.checked')}
                  </label>
                )}
              </div>
            );
          })}
        </div>
        {/* I2: the PAN / account number is on file for other customers: "different person" with a reason, then confirm again. */}
        {duplicates && <DuplicateConfirm idPrefix={`${doc.id}-dup`} duplicates={duplicates} />}
        {(confirm.clientError || confirm.state.status === 'error') && <Alert tone="danger">{confirm.clientError ?? (confirm.state as { message: string }).message}</Alert>}
        {confirm.state.status === 'ok' && !duplicates && confirm.state.message && <Alert tone="ok">{confirm.state.message}</Alert>}
        {canEdit && (
          <Button type="submit" disabled={confirm.pending} aria-busy={confirm.pending}>
            {confirm.pending ? t('read.confirming') : t('read.confirm')}
          </Button>
        )}
      </form>
    </section>
  );
}

/**
 * C1: whether a restricted image is open for this Compliance officer right now (after revealDocumentAction), until the
 * server's end time; Hide or the timer closes it, and the reveal form starts empty again.
 */
function useDocumentReveal() {
  const [until, setUntil] = useState<number | null>(null);
  const [generation, setGeneration] = useState(0);
  const hide = useCallback(() => { setUntil(null); setGeneration((g) => g + 1); }, []);
  useEffect(() => {
    if (until === null) return;
    const timer = setTimeout(hide, Math.max(0, until - Date.now()));
    return () => clearTimeout(timer);
  }, [until, hide]);
  return { open: until !== null, until, generation, onRevealed: setUntil, hide };
}

function RevealDocumentForm({ doc, typeLabel, onRevealed }: { doc: DocView; typeLabel: string; onRevealed: (until: number) => void }) {
  const t = useTranslations('documents.reveal');
  const [formOpen, setFormOpen] = useState(false);
  const { state, pending, onSubmit } = useFormAction(revealDocumentAction, IDLE as ActionState<RevealDocumentResult>);
  const done = state.status === 'ok' && state.data?.documentId === doc.id ? state.data.until : null;
  useEffect(() => { if (done !== null) onRevealed(done); }, [done, onRevealed]);
  const fieldId = `reveal-doc-${doc.id}`;
  const fe = state.status === 'error' ? state.fieldErrors ?? {} : {};
  if (!formOpen) {
    return <Button size="sm" variant="secondary" onClick={() => setFormOpen(true)} aria-label={t('showFor', { type: typeLabel })}>{t('show')}</Button>;
  }
  return (
    <form method="post" onSubmit={onSubmit} className="w-full space-y-2 rounded-lg border border-line p-3 sm:w-80">
      <input type="hidden" name="documentId" value={doc.id} />
      <Field label={t('reason')} htmlFor={fieldId} hint={t('reasonHint')} error={fe.reason}>
        <Textarea id={fieldId} name="reason" required minLength={5} maxLength={300} />
      </Field>
      {state.status === 'error' && !fe.reason && <Alert tone="danger">{state.message}</Alert>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="sm" disabled={pending} aria-busy={pending}>{t('confirm')}</Button>
        <Button size="sm" variant="ghost" onClick={() => setFormOpen(false)}>{t('cancel')}</Button>
      </div>
    </form>
  );
}

/**
 * D1 (decision 30 Nov): a verifier opens a PENDING restricted image from the verify flow without typing a reason; the
 * server records a fixed reason with purpose VERIFY and does not count it toward the daily reveal limit.
 */
function OpenToVerify({ doc, onRevealed }: { doc: DocView; onRevealed: (until: number) => void }) {
  const t = useTranslations('documents.verify');
  const { state, pending, onSubmit } = useFormAction(revealDocumentAction, IDLE as ActionState<RevealDocumentResult>);
  const done = state.status === 'ok' && state.data?.documentId === doc.id ? state.data.until : null;
  useEffect(() => { if (done !== null) onRevealed(done); }, [done, onRevealed]);
  return (
    <form method="post" onSubmit={onSubmit} className="space-y-2">
      <input type="hidden" name="documentId" value={doc.id} />
      <input type="hidden" name="purpose" value="VERIFY" />
      <Button type="submit" size="sm" variant="secondary" disabled={pending} aria-busy={pending} aria-describedby={`${doc.id}-open-verify-hint`}>
        {t('openToVerify')}
      </Button>
      <p id={`${doc.id}-open-verify-hint`} className="text-xs text-muted">{t('openToVerifyHint')}</p>
      {state.status === 'error' && <Alert tone="danger">{state.message}</Alert>}
    </form>
  );
}

/** What stands in for the view/download links of an image this person cannot open (C1). */
function RestrictedTile() {
  const t = useTranslations('documents.list');
  return (
    <div className="rounded-lg border border-line bg-sunken px-3 py-2 text-sm" data-restricted>
      <p className="font-medium text-ink">{t('restricted')}</p>
      <p className="text-xs text-muted">{t('restrictedHint')}</p>
    </div>
  );
}

function VerifyForm({ doc }: { doc: DocView }) {
  const t = useTranslations('documents.verify');
  const { state, pending, onSubmit } = useFormAction(verifyDocumentAction, IDLE as ActionState);
  const id = `${doc.id}-reason`;
  return (
    <form method="post" onSubmit={onSubmit} className="space-y-3" aria-labelledby={`verify-${doc.id}`}>
      <DocHeading offset={2} id={`verify-${doc.id}`} className="font-medium text-ink">{t('title')}</DocHeading>
      <input type="hidden" name="documentId" value={doc.id} />
      <Field label={t('reason')} htmlFor={id} hint={t('reasonHint')} error={state.status === 'error' ? state.fieldErrors?.reason : undefined}>
        <Textarea id={id} name="reason" maxLength={500} />
      </Field>
      {state.status === 'error' && <Alert tone="danger">{state.message}</Alert>}
      {state.status === 'ok' && <Alert tone="ok">{state.message}</Alert>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" name="decision" value="VERIFIED" disabled={pending} aria-busy={pending}>{t('verify')}</Button>
        <ConfirmButton
          label={t('reject')} confirmLabel={t('rejectConfirm')} cancelLabel={t('cancel')} name="decision" value="REJECTED"
          resetKey={doc.id} pending={pending}
        />
      </div>
    </form>
  );
}

function DocumentItem({ doc, perms, aiOn, aadhaarQrVerified, currentStaffId, today, expanded, onToggle }: {
  doc: DocView; perms: DocumentsPermissions; aiOn: boolean; aadhaarQrVerified: boolean; currentStaffId: string; today: string;
  expanded: boolean; onToggle: () => void;
}) {
  const t = useTranslations('documents');
  const d = useDates();
  const reveal = useDocumentReveal();
  const typeLabel = t(`types.${doc.type}`);
  const detailsId = `doc-details-${doc.id}`;
  // C1: a restricted image is linked only while a Compliance officer has it open (the file route enforces the same).
  const canOpen = doc.viewUrl !== null && (!doc.restricted || reveal.open);
  const expiry = doc.expiryDate
    ? doc.expiryDate < today
      ? { tone: 'danger' as const, text: t('list.expired', { date: d.day(doc.expiryDate) }) }
      : doc.expiryDate <= addDays(today, 30)
        ? { tone: 'warn' as const, text: t('list.expiresSoon', { date: d.day(doc.expiryDate) }) }
        : { tone: 'neutral' as const, text: t('list.expires', { date: d.day(doc.expiryDate) }) }
    : null;
  return (
    <li className="px-4 py-4" data-doc-id={doc.id} data-doc-type={doc.type}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <DocHeading offset={1} className="font-medium text-ink">
            {typeLabel} <span className="text-sm font-normal text-muted">· {t('list.version', { version: doc.version })} · {t(`categories.${doc.category}`)}</span>
          </DocHeading>
          <p className="text-sm text-muted">{t('list.uploaded', { name: doc.uploadedByName, when: d.when(doc.uploadedAt) })}</p>
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            <Badge tone={STATUS_TONE[doc.verificationStatus]}>{t(`status.${doc.verificationStatus}`)}</Badge>
            <Badge tone="neutral">{t(`source.${doc.source}`)}</Badge>
            {doc.fieldNames.length > 0 && (
              <Badge tone={doc.fieldsConfirmed ? 'ok' : 'warn'}>{doc.fieldsConfirmed ? t('list.detailsConfirmed') : t('list.detailsNotConfirmed')}</Badge>
            )}
            {expiry && <Badge tone={expiry.tone}>{expiry.text}</Badge>}
          </div>
          {doc.verificationStatus !== 'PENDING' && doc.verifiedByName && doc.verifiedAt && (
            <p className="mt-1 text-xs text-muted">{t('list.verifiedBy', { status: t(`status.${doc.verificationStatus}`), name: doc.verifiedByName, when: d.when(doc.verifiedAt) })}</p>
          )}
          {doc.rejectionReason && <p className="mt-1 text-sm text-danger">{t('list.rejectedBecause', { reason: doc.rejectionReason })}</p>}
          {doc.restricted && reveal.until !== null && (
            <p role="status" className="mt-1 text-xs text-muted">{t('reveal.openUntil', { time: d.time(reveal.until) })}</p>
          )}
        </div>
        <div className="flex flex-wrap items-start gap-2">
          {canOpen ? (
            <>
              <a href={doc.viewUrl!} target="_blank" rel="noopener" aria-label={t('list.viewLabel', { type: typeLabel })} className={buttonClass('secondary', 'sm')}>{t('list.view')}</a>
              <a href={doc.downloadUrl!} aria-label={t('list.downloadLabel', { type: typeLabel })} className={buttonClass('ghost', 'sm')}>{t('list.download')}</a>
              {doc.restricted && <Button size="sm" variant="ghost" onClick={reveal.hide}>{t('reveal.hide')}</Button>}
            </>
          ) : doc.restricted && perms.revealIds ? (
            <RevealDocumentForm key={reveal.generation} doc={doc} typeLabel={typeLabel} onRevealed={reveal.onRevealed} />
          ) : doc.restricted ? <RestrictedTile /> : null}
          <Button size="sm" variant="secondary" aria-expanded={expanded} aria-controls={detailsId} onClick={onToggle}>
            {expanded ? t('list.hideDetails') : t('list.showDetails')}{' '}
            <span className="sr-only">{t('list.detailsOf', { type: typeLabel })}</span>
          </Button>
        </div>
      </div>
      {expanded && (
        <div id={detailsId} className="mt-4 grid gap-6 lg:grid-cols-2">
          <div>
            {!canOpen
              ? (doc.restricted ? <RestrictedTile /> : null)
              : doc.mime.startsWith('image/')
                // A plain <img>: the link is private and short-lived; next/image would proxy and cache it.
                ? <img src={doc.viewUrl!} alt={t('list.previewAlt', { type: typeLabel, version: doc.version })} className="max-h-96 w-auto rounded-lg border border-line" />
                : <p className="text-sm text-muted">{t('list.pdfPreview')}</p>}
          </div>
          <div className="space-y-6">
            <FieldsForm doc={doc} canEdit={perms.upload} canIdNumbers={perms.idNumbers} aiOn={aiOn} aadhaarQrVerified={aadhaarQrVerified} />
            {/* Two-person rule: the uploader gets no verify form for their own upload unless the MD allows it (the server checks too). */}
            {perms.verify && !(LOAN_DOCUMENT_TYPES as readonly string[]).includes(doc.type) && (doc.uploadedById !== currentStaffId || perms.selfVerify) && (
              <>
                {doc.restricted && perms.revealIds && doc.verificationStatus === 'PENDING' && !reveal.open && (
                  <OpenToVerify doc={doc} onRevealed={reveal.onRevealed} />
                )}
                <VerifyForm doc={doc} />
              </>
            )}
          </div>
        </div>
      )}
    </li>
  );
}

function HistoryRow({ doc, canReveal }: { doc: DocView; canReveal: boolean }) {
  const t = useTranslations('documents');
  const d = useDates();
  const reveal = useDocumentReveal();
  const label = `${t(`types.${doc.type}`)} ${t('list.version', { version: doc.version })}`;
  const canOpen = doc.viewUrl !== null && (!doc.restricted || reveal.open);
  return (
    <li className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
      <span>
        <span className="font-medium text-ink">{t(`types.${doc.type}`)}</span>{' '}
        <span className="text-muted">
          · {t('list.version', { version: doc.version })} · {t(`status.${doc.verificationStatus}`)} · {t('list.superseded', { when: d.when(doc.supersededAt!) })}
        </span>
      </span>
      {canOpen ? (
        <span className="flex flex-wrap gap-2">
          <a href={doc.viewUrl!} target="_blank" rel="noopener" className={buttonClass('ghost', 'sm')} aria-label={t('list.viewLabel', { type: label })}>
            {t('list.view')}
          </a>
          {doc.restricted && <Button size="sm" variant="ghost" onClick={reveal.hide}>{t('reveal.hide')}</Button>}
        </span>
      ) : doc.restricted && canReveal ? (
        <RevealDocumentForm key={reveal.generation} doc={doc} typeLabel={label} onRevealed={reveal.onRevealed} />
      ) : doc.restricted ? <span className="text-xs text-muted" data-restricted>{t('list.restricted')}</span> : null}
    </li>
  );
}

export function DocumentsList({ customerId, current, history, perms, aiOn, aadhaarQrVerified = false, currentStaffId, today }: {
  customerId: string; current: DocView[]; history: DocView[]; perms: DocumentsPermissions; aiOn: boolean; aadhaarQrVerified?: boolean;
  currentStaffId: string; today: string;
}) {
  const t = useTranslations('documents');
  const ta = useTranslations('documents.auditPack');
  const [openId, setOpenId] = useState<string | null>(null);
  const [showHistory, setShowHistory] = useState(false);
  const currentTypes = new Set(current.map((c) => c.type));
  return (
    <Card aria-labelledby="documents-list-title">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-4 py-3">
        <DocHeading id="documents-list-title" className="font-serif text-lg text-ink">{t('list.title')}</DocHeading>
        {perms.auditPack && (
          <form method="post" action="/api/documents/audit-pack" className="flex flex-wrap items-end gap-2">
            <input type="hidden" name="customerId" value={customerId} />
            {/* C1: Compliance's pack includes the restricted images, so it needs a reason (one reveal). */}
            {perms.revealIds && (
              <Field label={ta('reason')} htmlFor="audit-pack-reason" hint={ta('reasonHint')}>
                <Input id="audit-pack-reason" name="reason" required minLength={5} maxLength={300} />
              </Field>
            )}
            <button type="submit" className={buttonClass('secondary', 'sm')} aria-describedby="audit-pack-hint">{ta('button')}</button>
            <span id="audit-pack-hint" className="sr-only">{ta('hint')}</span>
          </form>
        )}
      </div>
      {perms.upload && <UploadForm customerId={customerId} currentTypes={currentTypes} onUploaded={(id) => setOpenId(id)} />}
      {current.length === 0 ? (
        <EmptyState title={t('list.empty')} body={t('list.emptyBody')} />
      ) : (
        <ul className="divide-y divide-line border-t border-line">
          {current.map((doc) => (
            <DocumentItem
              key={doc.id} doc={doc} perms={perms} aiOn={aiOn} aadhaarQrVerified={aadhaarQrVerified} currentStaffId={currentStaffId} today={today}
              expanded={openId === doc.id} onToggle={() => setOpenId(openId === doc.id ? null : doc.id)}
            />
          ))}
        </ul>
      )}
      {history.length > 0 && (
        <div className="border-t border-line px-4 py-3">
          <Button variant="ghost" size="sm" aria-expanded={showHistory} aria-controls="documents-history" onClick={() => setShowHistory(!showHistory)}>
            {t('list.history')} ({t('list.historyCount', { count: history.length })})
          </Button>
          {showHistory && (
            <ul id="documents-history" className="mt-2 divide-y divide-line">
              {history.map((h) => <HistoryRow key={h.id} doc={h} canReveal={perms.revealIds} />)}
            </ul>
          )}
        </div>
      )}
    </Card>
  );
}
