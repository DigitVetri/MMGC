'use client';
// Owner: Stage 4 track C. The runner starts a delivery of a lot they carry to a locker of any branch (the runner's own
// step: it can be recorded without a signal — Q9 (a)); any Locker person there receives it on their own phone (Q15).
// Handing gold to another runner is a hand-over between two people: confirmed online on the hand-over screens.
import { useId, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { formatGrams } from '@mmgc/domain';
import { Alert, buttonClass } from '@mmgc/ui';
import { ConfirmButton } from '@/components/confirm-button';
import type { CarriedView, FieldSnapshot } from '../_lib/snapshot';
import { LocationStep, type LocationValue } from './location-step';

export function DeliverForm({ lot, lockers, rules, online, busy, onSubmit }: {
  lot: CarriedView;
  lockers: FieldSnapshot['lockers'];
  rules: FieldSnapshot['rules'];
  online: boolean;
  busy: boolean;
  onSubmit: (payload: Record<string, unknown>, lockerLabel: string) => void;
}) {
  const t = useTranslations('field.deliver');
  const tf = useTranslations('field');
  const id = useId();
  const [lockerId, setLockerId] = useState('');
  const [location, setLocation] = useState<LocationValue>({ ok: false, message: null });
  const [error, setError] = useState<string | null>(null);

  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const locker = lockers.find((l) => l.id === lockerId);
    if (!locker) return setError(t('errors.locker'));
    if (!location.ok) return setError(location.message ?? tf('location.finding'));
    setError(null);
    onSubmit({
      lotId: lot.lotId, purpose: 'TRANSFER', to: { kind: 'LOCATION', locationId: locker.id, staffId: null, role: 'LOCKER' }, giverPhotoKeys: [],
      geo: location.geo,
    }, `${locker.name} (${locker.code})`);
  };

  return (
    <form method="post" onSubmit={submit} className="space-y-5" noValidate>
      <p className="text-sm tabular-nums text-muted">{tf('carried.reference', { gross: formatGrams(lot.referenceGrossMg), net: formatGrams(lot.referenceNetMg) })}</p>
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium text-ink">{t('where')}</legend>
        {lockers.length === 0 && <Alert tone="warn">{t('noLockers')}</Alert>}
        {lockers.map((l) => (
          <label key={l.id} className="flex min-h-12 items-center gap-3 rounded-lg border border-line px-3 text-sm has-[:checked]:border-navy has-[:checked]:bg-navy-soft">
            <input type="radio" name={`${id}-locker`} value={l.id} checked={lockerId === l.id} onChange={() => setLockerId(l.id)} className="size-5 accent-[var(--color-navy)]" />
            <span>{t('locker', { name: l.name, code: l.code, branch: l.branchName })}</span>
          </label>
        ))}
      </fieldset>
      <div className="space-y-2 rounded-lg border border-dashed border-line p-3">
        <p className="text-sm font-medium text-ink">{t('toRunner')}</p>
        <p className="text-sm text-muted">{t('toRunnerHelp')}</p>
        {online
          ? <Link href="/custody/handovers/new" className={buttonClass('secondary')}>{t('toRunnerOpen')}</Link>
          : <p className="text-sm text-warn-ink">{tf('status.offline')}</p>}
      </div>
      <LocationStep mode="LEG" rule={rules.runnerLocation} onChange={setLocation} />
      {error && <Alert tone="danger">{error}</Alert>}
      <div className="sticky bottom-0 -mx-4 border-t border-line bg-surface px-4 py-3">
        <ConfirmButton label={t('confirm')} confirmLabel={t('confirmAgain')} cancelLabel={tf('cancel')} variant="primary" pending={busy} resetKey={lot.lotId} />
      </div>
    </form>
  );
}
