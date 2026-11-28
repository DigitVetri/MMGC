'use client';
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import type { AadhaarQrStatus, CustomerLanguage, Gender } from '@mmgc/domain';
import { Alert, Badge, Button, Field, Input, Select, Textarea } from '@mmgc/ui';
import { SubmitButton } from '@/components/submit-button';
import { useFormAction } from '@/components/use-form-action';
import { IDLE, type ActionState } from '@/lib/action-state';
import type { DuplicateNotice } from '../new/register-input';
import { saveCustomerPhoneAction, updateCustomerDetailsAction, type EditResult } from './actions';

/** Fields the 360 lets staff edit (identity numbers go through the vault / documents, not this form). */
export interface EditableCustomer {
  id: string;
  version: number;
  fullName: string;
  nickname: string | null;
  careOf: string | null;
  dob: string | null;
  gender: Gender | null;
  address: string;
  pincode: string | null;
  preferredLanguage: CustomerLanguage;
  aadhaarQrStatus: AadhaarQrStatus;
}

export interface EditablePhone {
  id: string;
  phone: string;
  label: string | null;
  isPrimary: boolean;
  whatsapp: boolean;
}

const MAX_PHONES = 5;
const GENDERS: Gender[] = ['MALE', 'FEMALE', 'OTHER'];
const LANGUAGES: CustomerLanguage[] = ['ta', 'en'];

/**
 * The save found customers who may be the same person (T2 DuplicateCustomerError): list them and ask for the
 * "different person" confirmation + reason. The candidate ids go back with the form; the service checks they cover
 * every match it finds at save time.
 */
function DuplicateConfirm({ idPrefix, duplicates }: { idPrefix: string; duplicates: DuplicateNotice[] }) {
  const t = useTranslations('registration.dup');
  const [confirmed, setConfirmed] = useState(false);
  return (
    <div className="space-y-3 rounded-lg border border-line p-3">
      <Alert tone="warn">{t('found', { count: duplicates.length })}</Alert>
      <ul className="space-y-1 text-sm">
        {duplicates.map((d) => (
          <li key={d.customerId} className="flex flex-wrap items-center gap-2">
            <span className="font-medium tabular-nums">{d.cid}</span>
            <span>{d.initials}</span>
            {d.reasons.map((r) => <Badge key={r} tone="warn">{t(`reasons.${r}`)}</Badge>)}
          </li>
        ))}
      </ul>
      <input type="hidden" name="candidateIds" value={JSON.stringify(duplicates.map((d) => d.customerId))} />
      <label className="flex min-h-11 items-center gap-2 text-sm">
        <input type="checkbox" name="overrideConfirmed" className="size-4" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
        {t('confirm')}
      </label>
      {confirmed && (
        <Field label={t('reason')} htmlFor={`${idPrefix}-overrideReason`} hint={t('reasonHint')}>
          <Textarea id={`${idPrefix}-overrideReason`} name="overrideReason" maxLength={300} required minLength={5} />
        </Field>
      )}
    </div>
  );
}

function useEditForm(action: typeof updateCustomerDetailsAction) {
  return useFormAction<ActionState<EditResult>>(action, IDLE as ActionState<EditResult>);
}

function Outcome({ state }: { state: ActionState<EditResult> }) {
  if (state.status === 'error') return <Alert tone="danger">{state.message}</Alert>;
  if (state.status === 'ok' && !state.data?.duplicates && state.message) return <Alert tone="ok">{state.message}</Alert>;
  return null;
}

/** "Edit details" in the Customer 360 overview (customers.edit). Audited before/after by the service. */
export function CustomerDetailsEditor({ customer: c }: { customer: EditableCustomer }) {
  const t = useTranslations('customers.edit');
  const tr = useTranslations('registration');
  const tc = useTranslations('customers');
  const [open, setOpen] = useState(false);
  const { state, pending, onSubmit } = useEditForm(updateCustomerDetailsAction);
  const duplicates = state.status === 'ok' ? state.data?.duplicates : undefined;
  const saved = state.status === 'ok' && !duplicates;
  const fe = state.status === 'error' ? state.fieldErrors ?? {} : {};
  const id = (k: string) => `edit-${c.id}-${k}`;
  return (
    <div className="space-y-3">
      <Button variant="secondary" aria-expanded={open} aria-controls={id('form')} onClick={() => setOpen((o) => !o)}>
        {open ? t('close') : t('editDetails')}
      </Button>
      {!open && saved && <Outcome state={state} />}
      {open && (
        // Keyed on the version: after a save the page reloads the customer and the form starts from the new values.
        <form key={c.version} id={id('form')} method="post" onSubmit={onSubmit} className="space-y-4" aria-label={t('editDetails')}>
          <input type="hidden" name="customerId" value={c.id} />
          <input type="hidden" name="version" value={c.version} />
          {c.aadhaarQrStatus === 'VERIFIED' && <Alert tone="info">{t('verifiedWarning')}</Alert>}
          <Field label={tr('fields.fullName')} htmlFor={id('fullName')} error={fe.fullName}>
            <Input id={id('fullName')} name="fullName" defaultValue={c.fullName} required maxLength={120} autoComplete="off" />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={tr('fields.nickname')} htmlFor={id('nickname')} error={fe.nickname}>
              <Input id={id('nickname')} name="nickname" defaultValue={c.nickname ?? ''} maxLength={60} autoComplete="off" />
            </Field>
            <Field label={tr('fields.careOf')} htmlFor={id('careOf')} error={fe.careOf}>
              <Input id={id('careOf')} name="careOf" defaultValue={c.careOf ?? ''} maxLength={120} autoComplete="off" />
            </Field>
            <Field label={tr('fields.dob')} htmlFor={id('dob')} error={fe.dob}>
              <Input id={id('dob')} name="dob" type="date" defaultValue={c.dob ?? ''} />
            </Field>
            <Field label={tr('fields.gender')} htmlFor={id('gender')} error={fe.gender}>
              <Select id={id('gender')} name="gender" defaultValue={c.gender ?? ''}>
                <option value="">{tr('fields.genderNone')}</option>
                {GENDERS.map((g) => <option key={g} value={g}>{tc(`genders.${g}`)}</option>)}
              </Select>
            </Field>
          </div>
          <Field label={tr('fields.address')} htmlFor={id('address')} error={fe.address}>
            <Textarea id={id('address')} name="address" defaultValue={c.address} required maxLength={500} />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={tr('fields.pincode')} htmlFor={id('pincode')} error={fe.pincode}>
              <Input id={id('pincode')} name="pincode" inputMode="numeric" defaultValue={c.pincode ?? ''} maxLength={6} autoComplete="off" />
            </Field>
            <Field label={tr('fields.language')} htmlFor={id('preferredLanguage')} hint={tr('fields.languageHint')} error={fe.preferredLanguage}>
              <Select id={id('preferredLanguage')} name="preferredLanguage" defaultValue={c.preferredLanguage}>
                {LANGUAGES.map((l) => <option key={l} value={l}>{tc(`languages.${l}`)}</option>)}
              </Select>
            </Field>
          </div>
          {duplicates && <DuplicateConfirm idPrefix={id('dup')} duplicates={duplicates} />}
          <Outcome state={state} />
          <SubmitButton pending={pending}>{t('saveDetails')}</SubmitButton>
        </form>
      )}
    </div>
  );
}

function PhoneForm({ customerId, version, phone, onDone }: {
  customerId: string; version: number; phone: EditablePhone | null; onDone?: () => void;
}) {
  const t = useTranslations('customers.edit');
  const { state, pending, onSubmit } = useEditForm(saveCustomerPhoneAction);
  const duplicates = state.status === 'ok' ? state.data?.duplicates : undefined;
  const fe = state.status === 'error' ? state.fieldErrors ?? {} : {};
  const id = (k: string) => `phone-${phone?.id ?? 'new'}-${k}`;
  return (
    <form method="post" onSubmit={onSubmit} className="space-y-3 rounded-lg border border-line p-3">
      <input type="hidden" name="customerId" value={customerId} />
      <input type="hidden" name="version" value={version} />
      <input type="hidden" name="phoneId" value={phone?.id ?? ''} />
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={phone ? t('phone') : t('newPhone')} htmlFor={id('phone')} error={fe.phone}>
          <Input id={id('phone')} name="phone" inputMode="tel" defaultValue={phone?.phone ?? ''} required maxLength={20} autoComplete="off" />
        </Field>
        <Field label={t('label')} htmlFor={id('label')} error={fe.label}>
          <Input id={id('label')} name="label" defaultValue={phone?.label ?? ''} maxLength={40} autoComplete="off" />
        </Field>
      </div>
      <div className="flex flex-wrap gap-x-6">
        <label className="flex min-h-11 items-center gap-2 text-sm">
          <input type="checkbox" name="whatsapp" className="size-4" defaultChecked={phone?.whatsapp ?? false} />
          {t('whatsapp')}
        </label>
        {phone?.isPrimary ? (
          // The primary mark moves only by making another number primary.
          <><input type="hidden" name="isPrimary" value="on" /><p className="flex min-h-11 items-center text-sm text-muted">{t('isPrimary')}</p></>
        ) : (
          <label className="flex min-h-11 items-center gap-2 text-sm">
            <input type="checkbox" name="isPrimary" className="size-4" />
            {t('makePrimary')}
          </label>
        )}
      </div>
      {duplicates && <DuplicateConfirm idPrefix={id('dup')} duplicates={duplicates} />}
      <Outcome state={state} />
      <div className="flex flex-wrap gap-2">
        <SubmitButton pending={pending}>{phone ? t('savePhone') : t('addPhoneSubmit')}</SubmitButton>
        {onDone && <Button variant="ghost" onClick={onDone}>{t('close')}</Button>}
      </div>
    </form>
  );
}

/** Mobile numbers: change a number, its label, WhatsApp and the primary mark, or add one (at most 5). */
export function PhonesEditor({ customerId, version, phones }: { customerId: string; version: number; phones: EditablePhone[] }) {
  const t = useTranslations('customers.edit');
  const [editing, setEditing] = useState<string | null>(null);
  return (
    <div className="space-y-3">
      <ul className="space-y-2">
        {phones.map((p) => (
          <li key={p.id} className="space-y-2">
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span className="font-medium tabular-nums">{p.phone}</span>
              {p.label && <span className="text-muted">{p.label}</span>}
              <Button variant="ghost" size="sm" aria-expanded={editing === p.id} onClick={() => setEditing(editing === p.id ? null : p.id)}>
                <span className="sr-only">{t('editPhone', { phone: p.phone })}</span>
                <span aria-hidden>{t('edit')}</span>
              </Button>
            </div>
            {editing === p.id && <PhoneForm key={`${p.id}:${version}`} customerId={customerId} version={version} phone={p} onDone={() => setEditing(null)} />}
          </li>
        ))}
      </ul>
      {phones.length < MAX_PHONES ? (
        <>
          <Button variant="secondary" aria-expanded={editing === 'new'} onClick={() => setEditing(editing === 'new' ? null : 'new')}>{t('addPhone')}</Button>
          {editing === 'new' && <PhoneForm key={`new:${version}`} customerId={customerId} version={version} phone={null} onDone={() => setEditing(null)} />}
        </>
      ) : <p className="text-sm text-muted">{t('maxPhones', { max: MAX_PHONES })}</p>}
    </div>
  );
}
