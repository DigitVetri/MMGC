'use client';
// Owner: Stage 5 track C. Client forms: send the runner, the runner's collection (weight + photo of the whole lot, from
// the phone), start the re-appraisal, prepare the conversion (scheme), confirm it.
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button, Field, Input, Select } from '@mmgc/ui';
import { ActionForm, ConfirmForm } from '@/components/takeover-forms';
import { IDEMPOTENCY_FIELD, newIdempotencyKey } from '@/lib/idempotency';
import {
  acceptDifferenceAction, applyApprovalAction, backOutAction, backOutRepaymentAction, handBackGoldAction, confirmConversionAction, convertToLoanAction, convertToSaleAction, requestLossAction, shortfallAction, startCollectionAction,
  startReappraisalAction,
} from './actions';

export interface Opt { value: string; label: string }

export function SendRunner({ takeoverId, runners }: { takeoverId: string; runners: Opt[] }) {
  const t = useTranslations('takeoverConversion.send');
  return (
    <ActionForm action={startCollectionAction} hidden={{ takeoverId }} submitLabel={t('submit')} className="grid gap-3 sm:grid-cols-2">
      {(fe) => (
        <>
          <Field label={t('runner')} htmlFor="c-runner" error={fe.runnerStaffId}>
            <Select id="c-runner" name="runnerStaffId" required defaultValue=""><option value="" disabled>{t('choose')}</option>{runners.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}</Select>
          </Field>
          <Field label={t('second')} htmlFor="c-second" hint={t('secondHint')} error={fe.secondStaffId}>
            <Select id="c-second" name="secondStaffId" defaultValue=""><option value="">{t('none')}</option>{runners.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}</Select>
          </Field>
        </>
      )}
    </ActionForm>
  );
}

/** The runner at the lender: weight on the scale and one photo of the whole lot, sent together (one key). */
export function CollectForm({ takeoverId }: { takeoverId: string }) {
  const t = useTranslations('takeoverConversion.collect');
  const router = useRouter();
  const [lotId] = useState(() => crypto.randomUUID());
  const [key] = useState(() => newIdempotencyKey());
  const [state, setState] = useState<{ busy: boolean; error: string | null; frozen: boolean | null }>({ busy: false, error: null, frozen: null });
  const onSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const body = new FormData(e.currentTarget);
    body.set('takeoverId', takeoverId); body.set('lotId', lotId); body.set(IDEMPOTENCY_FIELD, key);
    setState({ busy: true, error: null, frozen: null });
    const pos = await new Promise<GeolocationPosition | null>((res) => {
      if (!navigator.geolocation) return res(null);
      navigator.geolocation.getCurrentPosition(res, () => res(null), { timeout: 8000 });
    });
    if (pos) { body.set('lat', String(pos.coords.latitude)); body.set('lng', String(pos.coords.longitude)); body.set('accuracyM', String(pos.coords.accuracy)); }
    try {
      const res = await fetch('/takeovers/receipts?purpose=collection', { method: 'POST', body, credentials: 'same-origin' });
      const j = (await res.json().catch(() => null)) as { ok?: boolean; message?: string; frozen?: boolean } | null;
      if (res.ok && j?.ok) { setState({ busy: false, error: null, frozen: !!j.frozen }); router.refresh(); } else setState({ busy: false, error: j?.message ?? t('failed'), frozen: null });
    } catch { setState({ busy: false, error: t('failed'), frozen: null }); }
  };
  return (
    <form onSubmit={onSubmit} className="space-y-3" aria-label={t('title')}>
      <Field label={t('weight')} htmlFor="c-weight" hint={t('weightHint')}><Input id="c-weight" name="weightGrams" inputMode="decimal" required pattern="\d+(\.\d{1,3})?" className="tabular-nums" /></Field>
      <Field label={t('photo')} htmlFor="c-photo" hint={t('photoHint')}><input id="c-photo" name="file" type="file" accept="image/jpeg,image/png,image/webp" capture="environment" required className="block min-h-11 text-sm" /></Field>
      <label className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" name="weighedOutside" value="true" /> {t('outside')}</label>
      {state.error && <p role="alert" className="text-sm text-danger">{state.error}</p>}
      {state.frozen === true && <p role="status" className="text-sm text-danger">{t('frozen')}</p>}
      {state.frozen === false && <p role="status" className="text-sm">{t('saved')}</p>}
      <Button type="submit" disabled={state.busy} aria-busy={state.busy}>{t('submit')}</Button>
    </form>
  );
}

export function StartReappraisal({ takeoverId, appraisers }: { takeoverId: string; appraisers: Opt[] }) {
  const t = useTranslations('takeoverConversion.reappraise');
  return (
    <ActionForm action={startReappraisalAction} hidden={{ takeoverId }} submitLabel={t('submit')}>
      {(fe) => (
        <Field label={t('appraiser')} htmlFor="c-appraiser" error={fe.appraiserStaffId}>
          <Select id="c-appraiser" name="appraiserStaffId" required defaultValue=""><option value="" disabled>{t('choose')}</option>{appraisers.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}</Select>
        </Field>
      )}
    </ActionForm>
  );
}

export function ConvertToLoan({ takeoverId, appraisalId, jewels, schemes, left }: {
  takeoverId: string; appraisalId: string; jewels: { id: string; label: string }[]; schemes: Opt[]; left: string;
}) {
  const t = useTranslations('takeoverConversion.convert');
  return (
    <ActionForm action={convertToLoanAction} hidden={{ takeoverId, appraisalId }} submitLabel={t('submit')} className="space-y-3">
      {(fe) => (
        <>
          <fieldset className="space-y-1" aria-describedby="c-jewels-hint">
            <legend className="text-sm font-medium">{t('jewels')}</legend>
            <p id="c-jewels-hint" className="text-xs text-muted">{t('jewelsHint')}</p>
            {jewels.map((j) => (
              <label key={j.id} className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" name="jewelIds" value={j.id} defaultChecked /> {j.label}</label>
            ))}
            {fe.jewelIds && <p role="alert" className="text-sm text-danger">{fe.jewelIds}</p>}
          </fieldset>
          <Field label={t('part')} htmlFor="c-part" hint={t('partHint', { left })} error={fe.receivableRupees ?? fe.receivablePaise}>
            <Input id="c-part" name="receivableRupees" inputMode="decimal" className="tabular-nums" />
          </Field>
          <Field label={t('scheme')} htmlFor="c-scheme" hint={t('schemeHint')} error={fe.schemeId}>
            <Select id="c-scheme" name="scheme" required defaultValue=""><option value="" disabled>{t('choose')}</option>{schemes.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}</Select>
          </Field>
        </>
      )}
    </ActionForm>
  );
}

export function ConvertToSale({ takeoverId, appraisalId, jewelIds }: { takeoverId: string; appraisalId: string; jewelIds: string[] }) {
  const t = useTranslations('takeoverConversion.sale');
  return (
    <ConfirmForm action={convertToSaleAction} hidden={{ takeoverId, appraisalId, jewelIds: jewelIds.join(',') }} label={t('submit')} confirmLabel={t('yes')} resetKey={appraisalId}>
      <p className="text-sm text-muted">{t('hint')}</p>
    </ConfirmForm>
  );
}

export function ConfirmConversion({ takeoverId, draftId }: { takeoverId: string; draftId: string }) {
  const t = useTranslations('takeoverConversion.confirm');
  return <ConfirmForm action={confirmConversionAction} hidden={{ takeoverId, draftId }} variant="primary" label={t('submit')} confirmLabel={t('yes')} resetKey={draftId} />;
}

/** The backed-out customer repays: cash at the branch (below the legal cash limit) or a bank transfer (bank, UTR, proof). */
export function BackOutRepayment({ takeoverId, totalPaise, label, banks, proofs }: { takeoverId: string; totalPaise: string; label: string; banks: Opt[]; proofs: Opt[] }) {
  const t = useTranslations('takeoverConversion.backOut');
  const [mode, setMode] = useState<'CASH' | 'BANK'>('CASH');
  return (
    <ActionForm action={backOutRepaymentAction} hidden={{ takeoverId, expectedTotalPaise: totalPaise }} submitLabel={t(mode === 'CASH' ? 'repay' : 'repayBank', { total: label })} className="grid gap-3 sm:grid-cols-2">
      {(fe) => (
        <>
          <Field label={t('mode')} htmlFor="bo-mode" error={fe.mode}>
            <Select id="bo-mode" name="mode" value={mode} onChange={(e) => setMode(e.target.value === 'BANK' ? 'BANK' : 'CASH')}>
              <option value="CASH">{t('cash')}</option><option value="BANK">{t('bank')}</option>
            </Select>
          </Field>
          {mode === 'BANK' && (
            <>
              <Field label={t('intoBank')} htmlFor="bo-bank" error={fe.bankAccountId}>
                <Select id="bo-bank" name="bankAccountId" required defaultValue=""><option value="" disabled>{t('choose')}</option>{banks.map((b) => <option key={b.value} value={b.value}>{b.label}</option>)}</Select>
              </Field>
              <Field label="UTR" htmlFor="bo-utr" error={fe.reference}><Input id="bo-utr" name="reference" required minLength={6} maxLength={64} /></Field>
              <Field label={t('proof')} htmlFor="bo-proof" hint={t('proofHint')} error={fe.proofDocumentId}>
                <Select id="bo-proof" name="proofDocumentId" required defaultValue=""><option value="" disabled>{t('choose')}</option>{proofs.map((d) => <option key={d.value} value={d.value}>{d.label}</option>)}</Select>
              </Field>
            </>
          )}
        </>
      )}
    </ActionForm>
  );
}

export function HandBackGold({ takeoverId, witnesses }: { takeoverId: string; witnesses: { id: string; name: string }[] }) {
  const t = useTranslations('takeoverConversion.backOut');
  return (
    <ConfirmForm action={handBackGoldAction} hidden={{ takeoverId }} label={t('handBack')} confirmLabel={t('handBackYes')} resetKey={takeoverId}>
      <Field label={t('witness')} htmlFor="c-wit" hint={t('witnessHint')}>
        <Select id="c-wit" name="witnessStaffId" required defaultValue=""><option value="" disabled>{t('choose')}</option>{witnesses.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</Select>
      </Field>
    </ConfirmForm>
  );
}

function Reason({ id }: { id: string }) {
  const t = useTranslations('takeoverConversion');
  return <Field label={t('reason')} htmlFor={id}><Input id={id} name="reason" minLength={3} maxLength={500} required /></Field>;
}

export function BackOut({ takeoverId }: { takeoverId: string }) {
  const t = useTranslations('takeoverConversion.backOut');
  return <ConfirmForm action={backOutAction} hidden={{ takeoverId }} label={t('submit')} confirmLabel={t('yes')} resetKey={takeoverId}><Reason id="c-bo" /></ConfirmForm>;
}

export function RecordLoss({ takeoverId }: { takeoverId: string }) {
  const t = useTranslations('takeoverConversion.loss');
  return (
    <ConfirmForm action={requestLossAction} hidden={{ takeoverId }} label={t('submit')} confirmLabel={t('yes')} resetKey={takeoverId}>
      <Field label={t('cause')} htmlFor="c-cause">
        <Select id="c-cause" name="cause" required defaultValue="">
          <option value="" disabled>{t('choose')}</option>
          {(['FAKE_GOLD', 'AUCTIONED_BY_LENDER', 'CUSTOMER_ABSCONDED', 'OTHER'] as const).map((c) => <option key={c} value={c}>{t(`causes.${c}`)}</option>)}
        </Select>
      </Field>
      <Reason id="c-loss" />
    </ConfirmForm>
  );
}

export function AcceptDifference({ takeoverId }: { takeoverId: string }) {
  const t = useTranslations('takeoverConversion.difference');
  return <ConfirmForm action={acceptDifferenceAction} hidden={{ takeoverId }} variant="primary" label={t('submit')} confirmLabel={t('yes')} resetKey={takeoverId}><Reason id="c-diff" /></ConfirmForm>;
}

export function AskShortfall({ takeoverId }: { takeoverId: string }) {
  const t = useTranslations('takeoverConversion.shortfall');
  return (
    <ActionForm action={shortfallAction} hidden={{ takeoverId }} submitLabel={t('submit')} variant="secondary" className="grid gap-3 sm:grid-cols-2">
      {(fe) => (
        <>
          <Field label={t('amount')} htmlFor="c-sf" hint={t('hint')} error={fe.amountRupees ?? fe.shortfallPaise}><Input id="c-sf" name="amountRupees" inputMode="decimal" required className="tabular-nums" /></Field>
          <Reason id="c-sfr" />
        </>
      )}
    </ActionForm>
  );
}

export function ApplyApproval({ takeoverId, requestId, type }: { takeoverId: string; requestId: string; type: string }) {
  const t = useTranslations('takeoverConversion');
  return <ConfirmForm action={applyApprovalAction} hidden={{ takeoverId, requestId, type }} variant="primary" label={t('apply')} confirmLabel={t('applyYes')} resetKey={requestId} />;
}
