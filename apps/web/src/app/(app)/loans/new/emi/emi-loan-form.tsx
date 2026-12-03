'use client';
// Owner: 3b track E. "What does the customer want? → Unsecured / Bike / Car loan": scheme, amount, tenure, the EMI
// schedule it gives (as if paid out today — the engine's buildEmiSchedule, the same the booking uses), the vehicle for a
// bike / car, the documents checklist of the loan type; submit raises EMI_LOAN.
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { EmiScheduleError, MoneyParseError, buildEmiSchedule, formatINR, parseRupees, type DocumentType, type EmiSchemeConfig } from '@mmgc/domain';
import { Alert, Field, Input, Select, buttonClass } from '@mmgc/ui';
import { SubmitButton } from '@/components/submit-button';
import { useFormAction } from '@/components/use-form-action';
import { IDLE, type ActionState } from '@/lib/action-state';
import { submitEmiLoanAction } from './actions';
import { dayText } from './emi-format';
import { EmiRepaymentNote } from './repayment-note';
import { EMPTY_VEHICLE, VehicleFields, vehicleInput, type InsuranceDocOption, type VehicleFormState } from './vehicle-fields';

type EmiType = 'UNSECURED' | 'BIKE' | 'CAR';
export interface EmiFormScheme { id: string; code: string; name: string; concernCode: string; loanType: EmiType; version: number; config: EmiSchemeConfig }
interface ChecklistTpl { label: string; items: { code: string; label: string; documentType: DocumentType | null; required: boolean }[] }

export function EmiLoanForm({
  customerId, customerCid, schemes, today, insuranceDocs, checklists, documentsOnFile,
}: {
  customerId: string;
  customerCid: string;
  schemes: EmiFormScheme[];
  today: string;
  insuranceDocs: InsuranceDocOption[];
  checklists: Record<EmiType, ChecklistTpl | null>;
  documentsOnFile: DocumentType[];
}) {
  const t = useTranslations('emi.book');
  const tl = useTranslations('emi.loanTypeNames');
  const [loanType, setLoanType] = useState<EmiType | ''>('');
  const [schemeId, setSchemeId] = useState('');
  const [amount, setAmount] = useState('');
  const [tenure, setTenure] = useState('');
  const [vehicle, setVehicle] = useState<VehicleFormState>(EMPTY_VEHICLE);
  const [marks, setMarks] = useState<Record<string, 'WITH_US' | 'WITH_CUSTOMER' | 'NOT_MARKED'>>({});
  const offered = schemes.filter((s) => s.loanType === loanType);
  const scheme = offered.find((s) => s.id === schemeId) ?? null;
  const checklist = loanType ? checklists[loanType] : null;
  const needsVehicle = loanType === 'BIKE' || loanType === 'CAR';

  const preview = useMemo(() => {
    if (!scheme || amount.trim() === '' || tenure.trim() === '') return null;
    try {
      const p = parseRupees(amount);
      return { schedule: buildEmiSchedule({ principalPaise: p, disbursedOn: today, tenureMonths: Number(tenure), config: scheme.config }), error: null };
    } catch (e) {
      // Final review P-M16: the schedule engine's plain sentence, or a worded message — never a raw error.
      return { schedule: null, error: e instanceof EmiScheduleError ? e.message : e instanceof MoneyParseError ? e.message : t('previewFailed') };
    }
  }, [scheme, amount, tenure, today, t]);

  const { state, pending, clientError, onSubmit } = useFormAction(submitEmiLoanAction, IDLE as ActionState<{ requestId: string; ref: string }>, {
    prepare: (fd) => {
      if (!loanType) throw new Error(t('chooseType'));
      if (!scheme) throw new Error(t('chooseScheme'));
      let paise: bigint;
      try { paise = parseRupees(amount); } catch { throw new Error(t('enterAmount')); }
      if (!/^\d+$/.test(tenure.trim())) throw new Error(t('enterTenure'));
      fd.set('input', JSON.stringify({
        customerId, loanType, schemeId: scheme.id, schemeVersion: scheme.version, amountPaise: paise.toString(), tenureMonths: Number(tenure),
        vehicle: needsVehicle ? vehicleInput(vehicle, insuranceDocs) : null,
        checklist: (checklist?.items ?? []).filter((i) => marks[i.code] && marks[i.code] !== 'NOT_MARKED').map((i) => ({ itemCode: i.code, status: marks[i.code], note: null })),
      }));
    },
  });
  const fe = state.status === 'error' ? state.fieldErrors ?? {} : {};

  if (state.status === 'ok' && state.data) {
    return (
      <div className="space-y-3">
        <Alert tone="ok">{state.message}</Alert>
        <div className="flex flex-wrap gap-3">
          <Link className={buttonClass()} href={`/approvals?open=${state.data.requestId}`}>{t('openRequest')}</Link>
          <a className={buttonClass('secondary')} href={`/loans/new/emi?customer=${encodeURIComponent(customerId)}`}>{t('another')}</a>
        </div>
      </div>
    );
  }

  return (
    <form method="post" onSubmit={onSubmit} className="space-y-5" noValidate>
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">{t('loanType')}</legend>
        <div className="grid gap-2 sm:grid-cols-3">
          {(['UNSECURED', 'BIKE', 'CAR'] as const).map((lt) => (
            <label key={lt} className={`flex min-h-11 cursor-pointer items-center gap-3 rounded-lg border px-3 ${loanType === lt ? 'border-accent bg-accent/5' : 'border-line'}`}>
              <input type="radio" name="loanType" value={lt} checked={loanType === lt} className="h-4 w-4 accent-accent"
                onChange={() => { setLoanType(lt); setSchemeId(''); setMarks({}); }} />
              <span className="text-sm">{tl(lt)}</span>
            </label>
          ))}
        </div>
      </fieldset>
      {loanType && (
        <>
          {offered.length === 0 ? <Alert tone="warn">{t('noSchemes')}</Alert> : (
            <Field label={t('scheme')} htmlFor="emi-scheme" error={fe.schemeId}>
              <Select id="emi-scheme" value={schemeId} onChange={(e) => setSchemeId(e.target.value)}>
                <option value="">{t('choose')}</option>
                {offered.map((s) => <option key={s.id} value={s.id}>{`${s.code} · ${s.name} (${s.concernCode})`}</option>)}
              </Select>
            </Field>
          )}
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t('amount')} htmlFor="emi-amount" hint={scheme ? limitsText(scheme.config, t) : undefined} error={fe.amountPaise}>
              <Input id="emi-amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
            </Field>
            <Field label={t('tenure')} htmlFor="emi-tenure" hint={scheme ? t('tenureHint', { min: scheme.config.tenureMonths.min, max: scheme.config.tenureMonths.max }) : undefined} error={fe.tenureMonths}>
              <Input id="emi-tenure" inputMode="numeric" value={tenure} onChange={(e) => setTenure(e.target.value)} />
            </Field>
          </div>
          <section aria-live="polite" aria-label={t('previewTitle')} className="rounded-lg border border-line bg-sunken p-3 text-sm">
            <h3 className="font-medium">{t('previewTitle')}</h3>
            {!preview ? <p className="text-muted">{t('previewEmpty')}</p> : preview.error ? <p className="text-danger">{preview.error}</p> : (
              <div className="space-y-1">
                <p className="tabular-nums">{t('previewSummary', {
                  emi: formatINR(preview.schedule!.emiPaise), first: dayText(preview.schedule!.instalments[0]!.dueDate),
                  interest: formatINR(preview.schedule!.totalInterestPaise), payout: formatINR(preview.schedule!.netDisbursalPaise),
                })}</p>
                <ul className="list-disc pl-5 text-xs text-muted">{preview.schedule!.lines.map((l) => <li key={l}>{l}</li>)}</ul>
                <p className="text-xs text-muted">{t('previewNote')}</p>
              </div>
            )}
          </section>
          <EmiRepaymentNote />
          {needsVehicle && (
            <div className="space-y-2">
              <VehicleFields value={vehicle} onChange={setVehicle} docs={insuranceDocs} errors={fe} formatDate={dayText} />
              <p className="text-xs text-muted">{t('vehicleDocsHint')} <Link className="inline-flex min-h-11 items-center underline" href={`/customers/${encodeURIComponent(customerCid)}`}>{t('customerDocs')}</Link></p>
            </div>
          )}
          {checklist && checklist.items.length > 0 && (
            <fieldset className="space-y-2">
              <legend className="text-sm font-medium">{checklist.label}</legend>
              {checklist.items.map((i) => {
                const onFile = i.documentType !== null && documentsOnFile.includes(i.documentType);
                return (
                  <div key={i.code} className="flex flex-wrap items-center gap-3 rounded-lg border border-line px-3 py-2" data-field={`checklist.${i.code}`}>
                    <span className="min-w-40 flex-1 text-sm">{i.label}{i.required ? ` · ${t('required')}` : ''}{onFile ? ` · ${t('onFile')}` : ''}</span>
                    <Select aria-label={i.label} value={marks[i.code] ?? 'NOT_MARKED'} onChange={(e) => setMarks({ ...marks, [i.code]: e.target.value as 'WITH_US' })}
                      aria-invalid={Boolean(fe[`checklist.${i.code}`])} aria-describedby={fe[`checklist.${i.code}`] ? `emi-check-${i.code}-error` : undefined}>
                      <option value="NOT_MARKED">{t('notMarked')}</option>
                      <option value="WITH_US">{t('withUs')}</option>
                      <option value="WITH_CUSTOMER">{t('withCustomer')}</option>
                    </Select>
                    {fe[`checklist.${i.code}`] && <p id={`emi-check-${i.code}-error`} role="alert" className="w-full text-xs text-danger">{fe[`checklist.${i.code}`]}</p>}
                  </div>
                );
              })}
            </fieldset>
          )}
        </>
      )}
      {(clientError || state.status === 'error') && <Alert tone="danger">{clientError ?? (state.status === 'error' ? state.message : '')}</Alert>}
      <SubmitButton pending={pending}>{t('submit')}</SubmitButton>
    </form>
  );
}

function limitsText(c: EmiSchemeConfig, t: (k: string, v?: Record<string, string>) => string): string | undefined {
  if (c.minAmountPaise === null && c.maxAmountPaise === null) return undefined;
  return t('amountHint', { min: c.minAmountPaise ? formatINR(BigInt(c.minAmountPaise)) : '—', max: c.maxAmountPaise ? formatINR(BigInt(c.maxAmountPaise)) : '—' });
}
