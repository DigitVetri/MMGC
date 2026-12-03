// Owner: 3b track E. The vehicle record of a bike / car loan (details, RC hypothecation, insurance expiry, where it is),
// with status changes and edits for staff who manage vehicles. Contract slot (mounted by the loan page): keep the export
// and props.
import { getTranslations } from 'next-intl/server';
import { can, type Actor } from '@mmgc/platform';
import { getVehicle, getVehicleForEdit, insuranceDocumentsOf, type LoanPageData } from '@mmgc/lending';
import { Badge } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { dayText } from '../new/emi/emi-format';
import { VehicleEdit, VehicleStatusForm } from './vehicle-forms';

export async function VehicleSection({ actor, page }: { actor: Actor; page: LoanPageData }) {
  if (page.loan.type !== 'BIKE' && page.loan.type !== 'CAR') return null;
  const t = await getTranslations('vehicles');
  const db = getDb();
  const v = await getVehicle(db, actor, { loanId: page.loan.id });
  if (!v) {
    return (
      <section aria-labelledby="vehicle-h" className="rounded-xl border border-line bg-surface p-4">
        <h2 id="vehicle-h" className="font-semibold">{t('section.title')}</h2>
        <p className="text-sm text-muted">{page.loan.source === 'IMPORT' ? t('section.imported') : t('section.none')}</p>
      </section>
    );
  }
  const manage = can(actor, 'vehicle.manage') && page.loan.status !== 'CLOSED';
  const [edit, docs] = manage
    ? await Promise.all([getVehicleForEdit(db, actor, v.id), insuranceDocumentsOf(db, actor, page.loan.customerId)])
    : [null, []];
  const items: [string, string][] = [
    [t('form.regNo'), v.regNo], [t('form.make'), v.make], [t('form.model'), v.model], [t('form.year'), String(v.year)],
    [t('section.hypothecation'), v.hypothecationNoted ? t('section.noted') : t('section.notNoted')],
    [t('section.insurance'), v.insuranceExpiry ? dayText(v.insuranceExpiry) : t('section.noInsurance')],
    [t('section.location'), v.location ?? '—'],
  ];
  return (
    <section aria-labelledby="vehicle-h" className="space-y-4 rounded-xl border border-line bg-surface p-4" data-testid="vehicle-section">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="vehicle-h" className="font-semibold">{t('section.title')}</h2>
        <Badge tone={v.status === 'WITH_CUSTOMER' ? 'ok' : 'warn'}>{t(`statuses.${v.status}`)}</Badge>
      </div>
      <dl className="grid gap-3 text-sm sm:grid-cols-3">
        {items.map(([k, val]) => <div key={k}><dt className="text-muted">{k}</dt><dd className="tabular-nums">{val}</dd></div>)}
      </dl>
      {!v.hypothecationNoted && <p className="text-xs text-muted">{t('section.hypothecationHint')}</p>}
      {manage && edit && (
        <div className="space-y-4 border-t border-line pt-4">
          <VehicleStatusForm loanId={page.loan.id} vehicleId={v.id} version={edit.version} status={v.status} location={v.location} />
          <VehicleEdit loanId={page.loan.id} vehicle={edit} docs={docs.map((d) => ({ id: d.id, expiryDate: d.expiryDate }))} />
        </div>
      )}
    </section>
  );
}
