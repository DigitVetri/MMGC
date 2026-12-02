'use client';
// Owner: 3b track E. Vehicle status change (note required; where it is kept when not with the customer) and the details edit.
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { VEHICLE_STATUSES, type VehicleStatus } from '@mmgc/domain';
import { Alert, Field, Input, Select, Textarea } from '@mmgc/ui';
import { SubmitButton } from '@/components/submit-button';
import { useFormAction } from '@/components/use-form-action';
import { IDLE, type ActionState } from '@/lib/action-state';
import { dayText } from '../new/emi/emi-format';
import { VehicleFields, vehicleInput, type InsuranceDocOption, type VehicleFormState } from '../new/emi/vehicle-fields';
import { saveVehicleAction, setVehicleStatusAction } from './emi-actions';

export function VehicleStatusForm({ loanId, vehicleId, version, status, location }: {
  loanId: string; vehicleId: string; version: number; status: VehicleStatus; location: string | null;
}) {
  const t = useTranslations('vehicles');
  const [next, setNext] = useState<VehicleStatus>(status);
  const [where, setWhere] = useState(location ?? '');
  const [note, setNote] = useState('');
  const { state, pending, onSubmit } = useFormAction(setVehicleStatusAction, IDLE as ActionState, {
    prepare: (fd) => fd.set('input', JSON.stringify({ vehicleId, expectedVersion: version, status: next, location: where.trim() || null, note })),
  });
  const fe = state.status === 'error' ? state.fieldErrors ?? {} : {};
  return (
    <form method="post" onSubmit={onSubmit} className="space-y-3" aria-label={t('status.title')}>
      <input type="hidden" name="loanId" value={loanId} />
      <h3 className="text-sm font-semibold">{t('status.title')}</h3>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t('status.status')} htmlFor="veh-status" error={fe.status}>
          <Select id="veh-status" value={next} onChange={(e) => setNext(e.target.value as VehicleStatus)}>
            {VEHICLE_STATUSES.map((s) => <option key={s} value={s}>{t(`statuses.${s}`)}</option>)}
          </Select>
        </Field>
        <Field label={t('status.location')} htmlFor="veh-where" hint={t('status.locationHint')} error={fe.location}>
          <Input id="veh-where" value={where} onChange={(e) => setWhere(e.target.value)} />
        </Field>
      </div>
      <Field label={t('status.note')} htmlFor="veh-note" error={fe.note}>
        <Textarea id="veh-note" rows={2} value={note} onChange={(e) => setNote(e.target.value)} />
      </Field>
      {state.status === 'error' && <Alert tone="danger">{state.message}</Alert>}
      {state.status === 'ok' && state.message && <Alert tone="ok">{state.message}</Alert>}
      <SubmitButton variant="secondary" pending={pending}>{t('status.save')}</SubmitButton>
    </form>
  );
}

export function VehicleEdit({ loanId, vehicle, docs }: {
  loanId: string;
  vehicle: { id: string; version: number; regNo: string; make: string; model: string; year: number; chassisNo: string; engineNo: string; hypothecationNoted: boolean; insuranceExpiry: string | null; location: string | null };
  docs: InsuranceDocOption[];
}) {
  const t = useTranslations('vehicles');
  const current = docs.find((d) => d.expiryDate !== null && d.expiryDate === vehicle.insuranceExpiry);
  const [v, setV] = useState<VehicleFormState>({
    regNo: vehicle.regNo, make: vehicle.make, model: vehicle.model, year: String(vehicle.year), chassisNo: vehicle.chassisNo, engineNo: vehicle.engineNo,
    hypothecationNoted: vehicle.hypothecationNoted, insuranceDocumentId: current?.id ?? '', location: vehicle.location ?? '',
  });
  const { state, pending, onSubmit } = useFormAction(saveVehicleAction, IDLE as ActionState, {
    prepare: (fd) => fd.set('input', JSON.stringify({ vehicleId: vehicle.id, expectedVersion: vehicle.version, ...vehicleInput(v, docs) })),
  });
  const fe = state.status === 'error' ? state.fieldErrors ?? {} : {};
  return (
    <details className="rounded-lg border border-line p-3">
      <summary className="min-h-11 cursor-pointer py-2 text-sm font-semibold">{t('edit.title')}</summary>
      <form method="post" onSubmit={onSubmit} className="mt-3 space-y-3">
        <input type="hidden" name="loanId" value={loanId} />
        <VehicleFields value={v} onChange={setV} docs={docs} errors={fe} idPrefix="veh-edit" formatDate={dayText} />
        {state.status === 'error' && <Alert tone="danger">{state.message}</Alert>}
        {state.status === 'ok' && state.message && <Alert tone="ok">{state.message}</Alert>}
        <SubmitButton variant="secondary" pending={pending}>{t('edit.save')}</SubmitButton>
      </form>
    </details>
  );
}
