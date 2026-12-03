'use client';
// Owner: Stage 5 track E. Opening takeover forms: Accounts record (up to three lender lines), the OH confirms or rejects.
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { PhotoCapture } from '../../custody/_components/photo-capture';
import { Field, Input, Select } from '@mmgc/ui';
import { ActionForm, ConfirmForm } from '@/components/takeover-forms';
import { confirmOpeningAction, recordOpeningAction, rejectOpeningAction } from './actions';

export interface Opt { value: string; label: string }

export function RecordOpening({ concerns, lenders, today }: { concerns: Opt[]; lenders: Opt[]; today: string }) {
  const t = useTranslations('takeoverReports.form');
  return (
    <ActionForm action={recordOpeningAction} submitLabel={t('record')} className="space-y-4">
      {(fe) => (
        <>
          <div className="grid gap-3 sm:grid-cols-4">
            <Field label={t('cid')} htmlFor="o-cid" error={fe.cid ?? fe.customerId}><Input id="o-cid" name="cid" required autoComplete="off" /></Field>
            <Field label={t('concern')} htmlFor="o-con" error={fe.concernId}>
              <Select id="o-con" name="concernId" required defaultValue=""><option value="" disabled>{t('choose')}</option>{concerns.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}</Select>
            </Field>
            <Field label={t('paidOn')} htmlFor="o-on" error={fe.paidOn}><Input id="o-on" name="paidOn" type="date" max={today} required /></Field>
            <Field label={t('goldPlace')} htmlFor="o-gp" error={fe.goldPlace}>
              <Select id="o-gp" name="goldPlace" defaultValue="AT_LENDER"><option value="AT_LENDER">{t('atLender')}</option><option value="WITH_MMGC">{t('withMmgc')}</option></Select>
            </Field>
          </div>
          {[1, 2, 3].map((n) => (
            <fieldset key={n} className="grid gap-3 sm:grid-cols-4">
              <legend className="mb-1 text-sm font-medium">{t('line', { n })}</legend>
              <Field label={t('lender')} htmlFor={`o-l${n}`} error={fe.lines}>
                <Select id={`o-l${n}`} name={`lender${n}`} required={n === 1} defaultValue=""><option value="">{n === 1 ? t('choose') : t('noLine')}</option>{lenders.map((l) => <option key={l.value} value={l.value}>{l.label}</option>)}</Select>
              </Field>
              <Field label={t('loanNo')} htmlFor={`o-n${n}`}><Input id={`o-n${n}`} name={`loanNo${n}`} maxLength={40} /></Field>
              <Field label={t('paid')} htmlFor={`o-p${n}`} error={fe[`paid${n}`]}><Input id={`o-p${n}`} name={`paid${n}`} inputMode="decimal" /></Field>
              <Field label={t('grams')} htmlFor={`o-g${n}`}><Input id={`o-g${n}`} name={`grams${n}`} inputMode="decimal" /></Field>
            </fieldset>
          ))}
        </>
      )}
    </ActionForm>
  );
}

export function DecideOpening({ openingId, version, withMmgc = false, places = [] }: { openingId: string; version: number; withMmgc?: boolean; places?: Opt[] }) {
  const t = useTranslations('takeoverReports.form');
  // Gold already with MMGC: the confirming OH says where it is kept and photographs it (its takeover lot is registered).
  const [plannedLotId] = useState(() => crypto.randomUUID());
  return (
    <div className="flex flex-wrap gap-3">
      <ConfirmForm action={confirmOpeningAction} hidden={{ openingId, version: String(version) }} variant="primary" label={t('confirm')} confirmLabel={t('confirmYes')} resetKey={version}>
        {withMmgc && (
          <>
            <Field label={t('keptAt')} htmlFor={`o-k-${openingId}`}>
              <Select id={`o-k-${openingId}`} name="locationId" required defaultValue=""><option value="" disabled>{t('choose')}</option>{places.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}</Select>
            </Field>
            <PhotoCapture lotId={plannedLotId} scopeId={openingId} label={t('photos')} hint={t('photosHint')} />
          </>
        )}
      </ConfirmForm>
      <ConfirmForm action={rejectOpeningAction} hidden={{ openingId, version: String(version) }} label={t('reject')} confirmLabel={t('rejectYes')} resetKey={version}>
        <Field label={t('reason')} htmlFor={`o-r-${openingId}`}><Input id={`o-r-${openingId}`} name="reason" required minLength={3} /></Field>
      </ConfirmForm>
    </div>
  );
}
