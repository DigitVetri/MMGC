'use client';
// Owner: Stage 5 track A. Lender screens' client parts: add a lender, the filterable list, approve, the "do not take
// over from" warning, active / inactive, and payment accounts (record with a proof, verify, retire).
import Link from 'next/link';
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Badge, Field, Input, Select } from '@mmgc/ui';
import { ActionForm, ConfirmForm, LenderAccountProof, useFilter } from '@/components/takeover-forms';
import {
  addLenderAction, approveLenderAction, recordLenderAccountAction, retireLenderAccountAction, setLenderStatusAction, setLenderWarningAction,
  verifyLenderAccountAction,
} from './actions';

export interface LenderListItem { id: string; label: string; kind: string; status: string; warning: boolean; newLender: boolean; source: boolean }

export function LenderList({ rows }: { rows: LenderListItem[] }) {
  const t = useTranslations('lenders');
  const f = useFilter(rows, (r) => r.label);
  return (
    <div className="space-y-3">
      <Field label={t('filter')} htmlFor="ld-filter"><Input id="ld-filter" value={f.q} onChange={(e) => f.setQ(e.target.value)} autoComplete="off" /></Field>
      {f.rows.length === 0 ? <p className="text-sm text-muted">{t('empty')}</p> : (
        <ul className="divide-y divide-line">
          {f.rows.map((r) => (
            <li key={r.id}>
              <Link href={`/lenders/${r.id}`} className="flex min-h-11 flex-wrap items-center justify-between gap-2 py-2 hover:bg-sunken">
                <span>{r.label} <span className="text-sm text-muted">· {t(`kinds.${r.kind}`)}</span></span>
                <span className="flex flex-wrap gap-2">
                  <Badge tone={r.status === 'ACTIVE' ? 'ok' : r.status === 'NEW_UNCHECKED' ? 'warn' : 'neutral'}>{t(`statuses.${r.status}`)}</Badge>
                  {r.newLender && <Badge tone="navy">{t('newLenderRole')}</Badge>}
                  {r.warning && <Badge tone="danger">{t('warningBadge')}</Badge>}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function AddLenderForm({ kinds }: { kinds: string[] }) {
  const t = useTranslations('lenders');
  return (
    <ActionForm action={addLenderAction} submitLabel={t('add')} className="grid gap-3 sm:grid-cols-2">
      {(fe) => (
        <>
          <Field label={t('kind')} htmlFor="ld-kind" error={fe.kind}>
            <Select id="ld-kind" name="kind" required defaultValue="">
              <option value="" disabled>{t('choose')}</option>
              {kinds.map((k) => <option key={k} value={k}>{t(`kinds.${k}`)}</option>)}
            </Select>
          </Field>
          <Field label={t('name')} htmlFor="ld-name" error={fe.name}><Input id="ld-name" name="name" required maxLength={120} /></Field>
          <Field label={t('branchName')} htmlFor="ld-branch" error={fe.branchName}><Input id="ld-branch" name="branchName" maxLength={120} /></Field>
          <Field label={t('town')} htmlFor="ld-town" error={fe.town}><Input id="ld-town" name="town" maxLength={80} /></Field>
          <Field label={t('phone')} htmlFor="ld-phone" hint={t('phoneHint')} error={fe.contactPhone}><Input id="ld-phone" name="contactPhone" inputMode="tel" maxLength={20} /></Field>
          <Field label={t('releaseHours')} htmlFor="ld-hours" hint={t('releaseHoursHint')} error={fe.usualReleaseHours}><Input id="ld-hours" name="usualReleaseHours" inputMode="numeric" /></Field>
          <fieldset className="flex flex-wrap gap-4 text-sm sm:col-span-2">
            <legend className="mb-1 font-medium">{t('roles')}</legend>
            <label className="flex min-h-11 items-center gap-2"><input type="checkbox" name="isSource" defaultChecked /> {t('sourceRole')}</label>
            <label className="flex min-h-11 items-center gap-2"><input type="checkbox" name="isNewLender" /> {t('newLenderRole')}</label>
          </fieldset>
        </>
      )}
    </ActionForm>
  );
}

export function ApproveLender({ lenderId, version }: { lenderId: string; version: number }) {
  const t = useTranslations('lenders');
  return <ConfirmForm action={approveLenderAction} hidden={{ lenderId, version }} variant="primary" label={t('approve')} confirmLabel={t('approveConfirm')} resetKey={version} />;
}

export function LenderWarning({ lenderId, version, on, reason }: { lenderId: string; version: number; on: boolean; reason: string | null }) {
  const t = useTranslations('lenders');
  return (
    <ActionForm action={setLenderWarningAction} hidden={{ lenderId, version, doNotTakeOver: String(!on) }} variant="secondary"
      submitLabel={on ? t('warningOff') : t('warningOn')}>
      {(fe) => (on ? <p className="text-sm">{t('warningIs', { reason: reason ?? '' })}</p> : (
        <Field label={t('warningReason')} htmlFor="ld-warn" error={fe.reason}><Input id="ld-warn" name="reason" minLength={3} maxLength={500} required /></Field>
      ))}
    </ActionForm>
  );
}

export function LenderStatus({ lenderId, version, status }: { lenderId: string; version: number; status: string }) {
  const t = useTranslations('lenders');
  const next = status === 'INACTIVE' ? 'ACTIVE' : 'INACTIVE';
  if (status === 'NEW_UNCHECKED') {
    return <ConfirmForm action={setLenderStatusAction} hidden={{ lenderId, version, status: 'INACTIVE' }} label={t('reject')} confirmLabel={t('rejectConfirm')} resetKey={version} />;
  }
  return <ConfirmForm action={setLenderStatusAction} hidden={{ lenderId, version, status: next }} variant={next === 'ACTIVE' ? 'primary' : 'danger'}
    label={next === 'ACTIVE' ? t('makeActive') : t('makeInactive')} confirmLabel={t('statusConfirm')} resetKey={version} />;
}

export function RecordAccountForm({ lenderId }: { lenderId: string }) {
  const t = useTranslations('lenders.accounts');
  const [kind, setKind] = useState<'BANK' | 'UPI'>('BANK');
  return (
    <ActionForm action={recordLenderAccountAction} hidden={{ lenderId, kind }} submitLabel={t('record')} className="grid gap-3 sm:grid-cols-2">
      {(fe) => (
        <>
          <fieldset className="flex gap-4 text-sm sm:col-span-2">
            <legend className="mb-1 font-medium">{t('kind')}</legend>
            <label className="flex min-h-11 items-center gap-2"><input type="radio" checked={kind === 'BANK'} onChange={() => setKind('BANK')} /> {t('bank')}</label>
            <label className="flex min-h-11 items-center gap-2"><input type="radio" checked={kind === 'UPI'} onChange={() => setKind('UPI')} /> {t('upi')}</label>
          </fieldset>
          <Field label={t('holder')} htmlFor="la-holder" error={fe.holderName}><Input id="la-holder" name="holderName" required maxLength={120} /></Field>
          {kind === 'BANK' ? (
            <>
              <Field label={t('bankName')} htmlFor="la-bank" error={fe.bankName}><Input id="la-bank" name="bankName" required maxLength={80} /></Field>
              <Field label={t('ifsc')} htmlFor="la-ifsc" hint={t('ifscHint')} error={fe.ifsc}><Input id="la-ifsc" name="ifsc" required autoCapitalize="characters" maxLength={11} /></Field>
              <Field label={t('number')} htmlFor="la-number" error={fe.accountNumber}><Input id="la-number" name="accountNumber" required inputMode="numeric" autoComplete="off" maxLength={24} /></Field>
            </>
          ) : (
            <Field label={t('upiId')} htmlFor="la-upi" hint={t('upiHint')} error={fe.upiId}><Input id="la-upi" name="upiId" required autoComplete="off" maxLength={128} /></Field>
          )}
          <div className="sm:col-span-2"><LenderAccountProof lenderId={lenderId} inputId="la-proof" /></div>
        </>
      )}
    </ActionForm>
  );
}

export function VerifyAccount({ lenderId, accountId }: { lenderId: string; accountId: string }) {
  const t = useTranslations('lenders.accounts');
  return <ConfirmForm action={verifyLenderAccountAction} hidden={{ lenderId, accountId }} variant="primary" label={t('verify')} confirmLabel={t('verifyConfirm')} resetKey={accountId} />;
}

export function RetireAccount({ lenderId, accountId }: { lenderId: string; accountId: string }) {
  const t = useTranslations('lenders.accounts');
  return (
    <ConfirmForm action={retireLenderAccountAction} hidden={{ lenderId, accountId }} label={t('retire')} confirmLabel={t('retireConfirm')} resetKey={accountId}>
      <Field label={t('retireReason')} htmlFor={`la-r-${accountId.slice(0, 8)}`}><Input id={`la-r-${accountId.slice(0, 8)}`} name="reason" minLength={3} maxLength={500} required /></Field>
    </ConfirmForm>
  );
}
