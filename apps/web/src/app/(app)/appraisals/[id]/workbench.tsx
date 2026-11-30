'use client';
// Owner: 3a track B. Workbench forms: big inputs and camera photos for phones and tablets.
import { useEffect, useRef, useState, useTransition, type ChangeEvent } from 'react';
import { useTranslations } from 'next-intl';
import { PURITY_TEST_METHODS } from '@mmgc/domain';
import type { JewelRow } from '@mmgc/lending';
import { Alert, Button, Field, Input, Select, Textarea, cn } from '@mmgc/ui';
import { ConfirmButton } from '@/components/confirm-button';
import { SubmitButton } from '@/components/submit-button';
import { useFormAction } from '@/components/use-form-action';
import { IDLE, type ActionState } from '@/lib/action-state';
import { IDEMPOTENCY_FIELD, newIdempotencyKey } from '@/lib/idempotency';
import {
  addJewelAction, addPhotoAction, cancelAppraisalAction, completeAppraisalAction, removeJewelAction, reopenAppraisalAction,
  updateJewelAction, withdrawRequestAction,
} from '../actions';

type Purity = { ppt: number; label: string };
type Category = { code: string; label: string };

/** 12345 mg → "12.345" — exactly what parseGramsStrict reads back (no grouping commas). */
export const gramsText = (mg: number) => `${Math.trunc(mg / 1000)}.${String(mg % 1000).padStart(3, '0')}`;

const BIG = 'h-12 text-base sm:h-12';

/** Add (no `jewel`) or edit a jewel. Weights are typed in grams with up to 3 decimals. */
export function JewelForm({ appraisalId, purities, categories, jewel, onDone }: {
  appraisalId: string; purities: Purity[]; categories: Category[]; jewel?: JewelRow; onDone?: () => void;
}) {
  const t = useTranslations('appraisal.jewels');
  const { state, pending, onSubmit } = useFormAction(jewel ? updateJewelAction : addJewelAction, IDLE as ActionState);
  const formRef = useRef<HTMLFormElement>(null);
  const fe = state.status === 'error' ? state.fieldErrors ?? {} : {};
  const p = jewel ? `j-${jewel.id}` : 'j-new';
  useEffect(() => {
    if (state.status !== 'ok') return;
    if (jewel) onDone?.();
    else formRef.current?.reset();
  }, [state, jewel, onDone]);
  return (
    <form ref={formRef} method="post" onSubmit={onSubmit} className="space-y-4" aria-label={jewel ? t('editTitle', { n: jewel.lineNo }) : t('add')}>
      <input type="hidden" name="appraisalId" value={appraisalId} />
      {jewel && <input type="hidden" name="jewelId" value={jewel.id} />}
      {jewel && <input type="hidden" name="expectedVersion" value={jewel.version} />}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t('description')} htmlFor={`${p}-desc`} error={fe.description}>
          <Input id={`${p}-desc`} name="description" defaultValue={jewel?.description} required maxLength={200} className={BIG} />
        </Field>
        <Field label={t('category')} htmlFor={`${p}-cat`} error={fe.category}>
          <Select id={`${p}-cat`} name="category" defaultValue={jewel?.category ?? ''} required className={BIG}>
            <option value="" disabled>{t('pickCategory')}</option>
            {categories.map((c) => <option key={c.code} value={c.code}>{c.label}</option>)}
          </Select>
        </Field>
        <Field label={t('gross')} htmlFor={`${p}-gross`} hint={t('weightHint')} error={fe.grossMg}>
          <Input id={`${p}-gross`} name="gross" inputMode="decimal" autoComplete="off" defaultValue={jewel ? gramsText(jewel.grossMg) : undefined} required className={cn(BIG, 'tabular-nums')} />
        </Field>
        <Field label={t('stone')} htmlFor={`${p}-stone`} hint={t('weightHint')} error={fe.stoneMg}>
          <Input id={`${p}-stone`} name="stone" inputMode="decimal" autoComplete="off" defaultValue={jewel ? gramsText(jewel.stoneMg) : '0.000'} className={cn(BIG, 'tabular-nums')} />
        </Field>
        <Field label={t('declared')} htmlFor={`${p}-declared`} error={fe.declaredPurityPpt}>
          <Select id={`${p}-declared`} name="declared" defaultValue={jewel?.declaredPurityPpt ?? ''} className={BIG}>
            <option value="">{t('notDeclared')}</option>
            {purities.map((x) => <option key={x.ppt} value={x.ppt}>{x.label}</option>)}
          </Select>
        </Field>
        <Field label={t('testMethod')} htmlFor={`${p}-method`} error={fe.testMethod}>
          <Select id={`${p}-method`} name="testMethod" defaultValue={jewel?.testMethod ?? ''} required className={BIG}>
            <option value="" disabled>{t('pickMethod')}</option>
            {PURITY_TEST_METHODS.map((m) => <option key={m} value={m}>{t(`testMethods.${m}`)}</option>)}
          </Select>
        </Field>
        <Field label={t('tested')} htmlFor={`${p}-tested`} hint={t('testedHint')} error={fe.testedPurityPpt}>
          <Input id={`${p}-tested`} name="tested" inputMode="numeric" autoComplete="off" maxLength={3} defaultValue={jewel?.testedPurityPpt} required className={cn(BIG, 'tabular-nums')} />
        </Field>
        <Field label={t('valuedAt')} htmlFor={`${p}-valued`} error={fe.purityPpt}>
          <Select id={`${p}-valued`} name="valuedAt" defaultValue={jewel?.purityPpt ?? ''} required className={BIG}>
            <option value="" disabled>{t('pickPurity')}</option>
            {purities.map((x) => <option key={x.ppt} value={x.ppt}>{x.label}</option>)}
          </Select>
        </Field>
      </div>
      <Field label={t('overrideReason')} htmlFor={`${p}-override`} hint={t('overrideHint')} error={fe.purityOverrideReason}>
        <Textarea id={`${p}-override`} name="overrideReason" defaultValue={jewel?.purityOverrideReason ?? ''} maxLength={300} className="min-h-16 text-base" />
      </Field>
      <Field label={t('huid')} htmlFor={`${p}-huid`} hint={t('huidHint')} error={fe.huid}>
        <Input id={`${p}-huid`} name="huid" autoComplete="off" autoCapitalize="characters" maxLength={8} defaultValue={jewel?.huid ?? ''} className={cn(BIG, 'max-w-xs uppercase')} />
      </Field>
      {state.status === 'error' && <Alert tone="danger">{state.message}</Alert>}
      {state.status === 'ok' && !jewel && <Alert tone="ok">{state.message}</Alert>}
      <div className="flex flex-wrap gap-2">
        <SubmitButton pending={pending} className="min-h-12">{jewel ? t('saveEdit') : t('addSubmit')}</SubmitButton>
        {jewel && <Button variant="ghost" onClick={onDone}>{t('cancelEdit')}</Button>}
      </div>
    </form>
  );
}

/** Edit (inline form) and remove (two-step) for one jewel. */
export function JewelActions({ appraisalId, jewel, purities, categories }: { appraisalId: string; jewel: JewelRow; purities: Purity[]; categories: Category[] }) {
  const t = useTranslations('appraisal.jewels');
  const tc = useTranslations('common');
  const [editing, setEditing] = useState(false);
  const remove = useFormAction(removeJewelAction, IDLE as ActionState);
  if (editing) {
    return <JewelForm appraisalId={appraisalId} purities={purities} categories={categories} jewel={jewel} onDone={() => setEditing(false)} />;
  }
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" onClick={() => setEditing(true)} aria-label={t('editTitle', { n: jewel.lineNo })}>{t('edit')}</Button>
        <form method="post" onSubmit={remove.onSubmit} className="contents">
          <input type="hidden" name="appraisalId" value={appraisalId} />
          <input type="hidden" name="jewelId" value={jewel.id} />
          <ConfirmButton
            label={t('remove')} confirmLabel={t('removeConfirm', { n: jewel.lineNo })} cancelLabel={tc('cancel')}
            ariaLabel={t('removeLabel', { n: jewel.lineNo })} resetKey={jewel.id} pending={remove.pending}
          />
        </form>
      </div>
      {remove.state.status === 'error' && <Alert tone="danger">{remove.state.message}</Alert>}
    </div>
  );
}

/** Upload limit of a server action body (1 MB) less the form overhead: larger photos are shrunk on the device first. */
const MAX_UPLOAD = 900 * 1024;
const OK_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

async function shrink(file: File): Promise<Blob> {
  if (file.size <= MAX_UPLOAD && OK_TYPES.includes(file.type)) return file;
  const bmp = await createImageBitmap(file);
  for (const [side, quality] of [[1600, 0.82], [1280, 0.7], [1024, 0.6]] as const) {
    const scale = Math.min(1, side / Math.max(bmp.width, bmp.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bmp.width * scale);
    canvas.height = Math.round(bmp.height * scale);
    canvas.getContext('2d')!.drawImage(bmp, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', quality));
    if (blob && blob.size <= MAX_UPLOAD) return blob;
  }
  throw new RangeError('too big');
}

/** Opens the back camera on phones (any photo file on a computer); shrinks big photos before sending. */
export function PhotoUploader({ appraisalId, jewelId, lineNo }: { appraisalId: string; jewelId: string; lineNo: number }) {
  const t = useTranslations('appraisal.jewels');
  const [pending, startTransition] = useTransition();
  const [state, setState] = useState<ActionState<{ duplicates: number }>>(IDLE);
  const id = `photo-${jewelId}`;
  const onChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    let blob: Blob;
    try {
      blob = await shrink(file);
    } catch (err) {
      setState({ status: 'error', message: err instanceof RangeError ? t('photoTooBig') : t('photoRead') });
      return;
    }
    const fd = new FormData();
    fd.set('appraisalId', appraisalId);
    fd.set('jewelId', jewelId);
    fd.set('photo', new File([blob], blob === file ? file.name : 'photo.jpg', { type: blob.type || file.type }));
    fd.set(IDEMPOTENCY_FIELD, newIdempotencyKey());
    startTransition(async () => {
      const r = await addPhotoAction(IDLE, fd);
      startTransition(() => { setState(r); });
    });
  };
  const dups = state.status === 'ok' ? state.data?.duplicates ?? 0 : 0;
  return (
    <div className="space-y-2">
      <label
        htmlFor={id}
        className={cn(
          'inline-flex min-h-12 cursor-pointer items-center justify-center rounded-lg border border-line bg-surface px-4 text-sm font-medium text-ink hover:bg-sunken',
          'focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-accent',
          pending && 'pointer-events-none opacity-60',
        )}
      >
        {pending ? t('uploading') : t('addPhoto', { n: lineNo })}
        <input id={id} type="file" accept="image/jpeg,image/png,image/webp" capture="environment" className="sr-only" onChange={onChange} disabled={pending} />
      </label>
      <div aria-live="polite">
        {state.status === 'error' && <Alert tone="danger">{state.message}</Alert>}
        {state.status === 'ok' && <Alert tone="ok">{state.message}</Alert>}
        {dups > 0 && <Alert tone="warn">{t('duplicate', { count: dups })}</Alert>}
      </div>
    </div>
  );
}

function OneButtonForm({ action, appraisalId, version, label, confirmLabel, variant = 'primary', disabled = false }: {
  action: typeof completeAppraisalAction; appraisalId: string; version: number; label: string; confirmLabel: string;
  variant?: 'primary' | 'secondary' | 'danger'; disabled?: boolean;
}) {
  const tc = useTranslations('common');
  const { state, pending, onSubmit } = useFormAction(action, IDLE as ActionState);
  return (
    <form method="post" onSubmit={onSubmit} className="space-y-3">
      <input type="hidden" name="appraisalId" value={appraisalId} />
      <input type="hidden" name="expectedVersion" value={version} />
      {disabled ? (
        <Button disabled>{label}</Button>
      ) : (
        <ConfirmButton label={label} confirmLabel={confirmLabel} cancelLabel={tc('cancel')} variant={variant} pending={pending} resetKey={version} />
      )}
      {state.status === 'error' && <Alert tone="danger">{state.message}</Alert>}
      {state.status === 'ok' && <Alert tone="ok">{state.message}</Alert>}
    </form>
  );
}

export function CompleteForm({ appraisalId, version, disabled }: { appraisalId: string; version: number; disabled: boolean }) {
  const t = useTranslations('appraisal.complete');
  return <OneButtonForm action={completeAppraisalAction} appraisalId={appraisalId} version={version} label={t('submit')} confirmLabel={t('confirm')} disabled={disabled} />;
}

export function ReopenForm({ appraisalId, version }: { appraisalId: string; version: number }) {
  const t = useTranslations('appraisal.complete');
  return <OneButtonForm action={reopenAppraisalAction} appraisalId={appraisalId} version={version} label={t('reopen')} confirmLabel={t('reopenConfirm')} variant="secondary" />;
}

export function CancelForm({ appraisalId }: { appraisalId: string }) {
  const t = useTranslations('appraisal.cancel');
  const tc = useTranslations('common');
  const { state, pending, onSubmit } = useFormAction(cancelAppraisalAction, IDLE as ActionState);
  const fe = state.status === 'error' ? state.fieldErrors ?? {} : {};
  return (
    <form method="post" onSubmit={onSubmit} className="space-y-3">
      <input type="hidden" name="appraisalId" value={appraisalId} />
      <Field label={t('reason')} htmlFor="ap-cancel-reason" error={fe.reason}>
        <Input id="ap-cancel-reason" name="reason" maxLength={300} className={BIG} />
      </Field>
      <ConfirmButton label={t('submit')} confirmLabel={t('confirm')} cancelLabel={tc('cancel')} pending={pending} />
      {state.status === 'error' && <Alert tone="danger">{state.message}</Alert>}
      {state.status === 'ok' && <Alert tone="ok">{state.message}</Alert>}
    </form>
  );
}

/** Operations withdraws its own request while nobody has taken it. */
export function WithdrawForm({ appraisalId }: { appraisalId: string }) {
  const t = useTranslations('appraisal.withdraw');
  const tc = useTranslations('common');
  const { state, pending, onSubmit } = useFormAction(withdrawRequestAction, IDLE as ActionState);
  const fe = state.status === 'error' ? state.fieldErrors ?? {} : {};
  return (
    <form method="post" onSubmit={onSubmit} className="space-y-3">
      <input type="hidden" name="appraisalId" value={appraisalId} />
      <Field label={t('reason')} htmlFor="ap-withdraw-reason" error={fe.reason}>
        <Input id="ap-withdraw-reason" name="reason" maxLength={300} className={BIG} />
      </Field>
      <ConfirmButton label={t('submit')} confirmLabel={t('confirm')} cancelLabel={tc('cancel')} pending={pending} />
      {state.status === 'error' && <Alert tone="danger">{state.message}</Alert>}
      {state.status === 'ok' && <Alert tone="ok">{state.message}</Alert>}
    </form>
  );
}
