'use client';
// Owner: 3b track E. The vehicle details (booking form and the loan page's edit form). The insurance expiry is the
// insurance document's (AM-12): staff choose the document; its expiry date is shown, never typed twice.
import { useTranslations } from 'next-intl';
import { Field, Input, Select } from '@mmgc/ui';

export interface VehicleFormState {
  regNo: string;
  make: string;
  model: string;
  year: string;
  chassisNo: string;
  engineNo: string;
  hypothecationNoted: boolean;
  insuranceDocumentId: string;
  location: string;
}

export const EMPTY_VEHICLE: VehicleFormState = {
  regNo: '', make: '', model: '', year: '', chassisNo: '', engineNo: '', hypothecationNoted: false, insuranceDocumentId: '', location: '',
};

export interface InsuranceDocOption { id: string; expiryDate: string | null }

/** The service's vehicle input (vehicleInputSchema) of the form state. */
export function vehicleInput(v: VehicleFormState, docs: readonly InsuranceDocOption[]) {
  const doc = docs.find((d) => d.id === v.insuranceDocumentId) ?? null;
  return {
    details: {
      regNo: v.regNo, make: v.make, model: v.model, year: Number(v.year) || 0, chassisNo: v.chassisNo, engineNo: v.engineNo,
      hypothecationNoted: v.hypothecationNoted, insuranceExpiry: doc?.expiryDate ?? null, location: v.location.trim() || null,
    },
    insuranceDocumentId: doc?.id ?? null,
  };
}

export function VehicleFields({
  value: v, onChange, docs, errors, idPrefix = 'veh', formatDate,
}: {
  value: VehicleFormState;
  onChange: (v: VehicleFormState) => void;
  docs: readonly InsuranceDocOption[];
  errors: Record<string, string | undefined>;
  idPrefix?: string;
  formatDate: (iso: string) => string;
}) {
  const t = useTranslations('vehicles.form');
  const set = <K extends keyof VehicleFormState>(k: K, x: VehicleFormState[K]) => onChange({ ...v, [k]: x });
  const text = (k: 'regNo' | 'make' | 'model' | 'year' | 'chassisNo' | 'engineNo' | 'location', mode?: 'numeric') => (
    <Field label={t(k)} htmlFor={`${idPrefix}-${k}`} hint={k === 'regNo' ? t('regNoHint') : undefined} error={errors[`details.${k}`]}>
      <Input id={`${idPrefix}-${k}`} value={v[k]} inputMode={mode} autoComplete="off" onChange={(e) => set(k, e.target.value)} />
    </Field>
  );
  return (
    <fieldset className="space-y-4">
      <legend className="text-sm font-semibold">{t('legend')}</legend>
      <div className="grid gap-4 sm:grid-cols-2">
        {text('regNo')}{text('year', 'numeric')}{text('make')}{text('model')}{text('chassisNo')}{text('engineNo')}
      </div>
      <Field label={t('insuranceDoc')} htmlFor={`${idPrefix}-ins`} hint={docs.length === 0 ? t('noInsuranceDocs') : t('insuranceDocHint')}
        error={errors.insuranceDocumentId ?? errors['details.insuranceExpiry']}>
        <Select id={`${idPrefix}-ins`} value={v.insuranceDocumentId} onChange={(e) => set('insuranceDocumentId', e.target.value)}>
          <option value="">{t('noInsurance')}</option>
          {docs.map((d) => <option key={d.id} value={d.id}>{d.expiryDate ? t('insuranceUntil', { date: formatDate(d.expiryDate) }) : t('insuranceNoDate')}</option>)}
        </Select>
      </Field>
      {/* Final review P-M13: the whole row (label) is the 44 px tap target. */}
      <label htmlFor={`${idPrefix}-hyp`} className="flex min-h-11 cursor-pointer items-center gap-3 text-sm">
        <input id={`${idPrefix}-hyp`} type="checkbox" className="h-5 w-5 accent-accent" checked={v.hypothecationNoted} onChange={(e) => set('hypothecationNoted', e.target.checked)} />
        {t('hypothecationNoted')}
      </label>
      {text('location')}
    </fieldset>
  );
}
