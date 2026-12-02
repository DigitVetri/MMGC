// Owner: 3b track E. The Approvals panel's one-screen summary of an EMI_LOAN (PDF §7.1): who, what loan, the EMI it gives
// (as if paid out today), the vehicle and the documents checklist. Contract slot: keep the export and props.
import { getTranslations } from 'next-intl/server';
import { DomainError, type Actor } from '@mmgc/platform';
import { emiSchemeVersion, getVehicle, scheduleFor } from '@mmgc/lending';
import { emiLoanRequestDataSchema, formatINR, todayIST } from '@mmgc/domain';
import { Alert } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { dayText } from '../../loans/new/emi/emi-format';

export async function EmiLoanSummary({ requestId, type, data, actor }: { requestId: string; type: string; data: unknown; actor: Actor }) {
  if (type !== 'EMI_LOAN') return null;
  const t = await getTranslations('emi.summary');
  const tl = await getTranslations('emi.loanTypeNames');
  const d = emiLoanRequestDataSchema.safeParse(data);
  if (!d.success) return <Alert tone="danger">{t('unreadable')}</Alert>;
  const db = getDb();
  let emiText: string;
  let schemeText: string;
  try {
    const s = await emiSchemeVersion(db, d.data.schemeId, d.data.schemeVersion, d.data.loanType);
    schemeText = `${s.code} · ${s.name} (v${d.data.schemeVersion})`;
    const sched = scheduleFor({ principalPaise: BigInt(d.data.amountPaise), disbursedOn: todayIST(), tenureMonths: d.data.tenureMonths, config: s.config });
    emiText = t('emi', { emi: formatINR(sched.emiPaise), first: dayText(sched.instalments[0]!.dueDate), interest: formatINR(sched.totalInterestPaise), payout: formatINR(sched.netDisbursalPaise) });
  } catch (e) {
    if (!(e instanceof DomainError)) throw e;
    schemeText = t('schemeVersion', { version: d.data.schemeVersion });
    emiText = e.message;
  }
  const vehicle = d.data.vehicleId ? await getVehicle(db, actor, { requestId }).catch(() => null) : null;
  const marked = d.data.checklist.filter((c) => c.status === 'WITH_US').length;
  const rows: [string, string][] = [
    [t('loanType'), tl(d.data.loanType)], [t('scheme'), schemeText], [t('amount'), formatINR(BigInt(d.data.amountPaise))],
    [t('tenure'), t('months', { n: d.data.tenureMonths })], [t('method'), t('reducing')], [t('emiLabel'), emiText],
    ...(vehicle ? [[t('vehicle'), `${vehicle.regNo} · ${vehicle.make} ${vehicle.model} (${vehicle.year})${vehicle.insuranceExpiry ? ` · ${t('insuredTill', { date: dayText(vehicle.insuranceExpiry) })}` : ''}`] as [string, string]] : []),
    [t('checklist'), t('checklistCount', { withUs: marked, total: d.data.checklist.length })],
  ];
  return (
    <section aria-label={t('title')} className="space-y-2" data-testid="emi-loan-summary">
      <h3 className="font-semibold">{t('title')}</h3>
      <dl className="grid gap-2 text-sm sm:grid-cols-2">
        {rows.map(([k, v]) => <div key={k}><dt className="text-muted">{k}</dt><dd className="tabular-nums">{v}</dd></div>)}
      </dl>
    </section>
  );
}
