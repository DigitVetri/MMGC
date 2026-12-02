// Owner: Stage 4 track A. Hand-over and lot cards (phone-first lists: one card per row at every width, ≥ 44 px targets).
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import type { HandoverRow, LotRow } from '@mmgc/custody';
import { Badge, buttonClass } from '@mmgc/ui';
import { ageMessage, grams } from './format';

type T = ReturnType<typeof useTranslations<'custody'>>;

/** Where a lot is, in words: "Locker 1", "With Latha Locker", "Counter". */
export function lotPlace(t: T, l: Pick<LotRow, 'location' | 'locationName' | 'holderName'>): string {
  if (l.location === 'STAFF') return t('place.withPerson', { name: l.holderName ?? '' });
  return l.locationName ?? t(`place.${l.location}`);
}

/** One side of a hand-over in words. */
export function handoverSide(t: T, s: HandoverRow['from'] | HandoverRow['to']): string {
  const role = 'role' in s ? s.role : null;
  if (s.kind === 'LOCATION') {
    const place = s.locationName ?? t('place.COUNTER');
    if (s.staffName) return t('place.atPlaceWith', { place, name: s.staffName });
    if (role) return t('place.roleAt', { place, role: t(`roles.${role}` as 'roles.OH') });
    return place;
  }
  if (s.kind === 'STAFF') return t('place.withPerson', { name: s.staffName ?? '' });
  return t(`place.${s.kind}` as 'place.CUSTOMER');
}

export function ageText(t: T, minutes: number): string {
  const [k, v] = ageMessage(minutes);
  return t(`age.${k}`, v as never);
}

export function HandoverCard({ h, action }: { h: HandoverRow; action: 'receive' | 'open' }) {
  const t = useTranslations('custody');
  return (
    <li className="rounded-xl border border-line bg-surface p-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium tabular-nums">{h.lotNo}</span>
        <span className="text-xs tabular-nums text-muted">{h.ref}</span>
        {h.purpose !== 'TRANSFER' && <Badge tone="warn">{t(`purpose.${h.purpose}`)}</Badge>}
        <Badge tone={h.ageMinutes >= 60 ? 'warn' : 'neutral'}>{t('home.waitingFor', { age: ageText(t, h.ageMinutes) })}</Badge>
      </div>
      <p className="mt-1 text-sm text-muted">{handoverSide(t, h.from)} → {handoverSide(t, h.to)}</p>
      <p className="text-sm tabular-nums text-muted">{t('receive.reference', { gross: grams(h.referenceGrossMg), net: grams(h.referenceNetMg) })}</p>
      <Link href={`/custody/handovers/${h.id}`} className={buttonClass(action === 'receive' ? 'primary' : 'secondary', 'md', 'mt-2 w-full sm:w-auto')}
        aria-label={`${action === 'receive' ? t('home.receive') : t('home.open')} ${h.ref}`}>
        {action === 'receive' ? t('home.receive') : t('home.open')}
      </Link>
    </li>
  );
}

export function LotCard({ l, canGive, extra }: { l: LotRow; canGive: boolean; extra?: React.ReactNode }) {
  const t = useTranslations('custody');
  return (
    <li className="rounded-xl border border-line bg-surface p-3">
      <div className="flex flex-wrap items-center gap-2">
        <Link href={`/custody/lots/${l.id}`} className="min-h-11 content-center font-medium tabular-nums underline-offset-2 hover:underline">{l.lotNo}</Link>
        {l.frozen && <Badge tone="danger">{t('status.frozen')}</Badge>}
        {l.loanSubHead && <span className="text-xs tabular-nums text-muted">{l.loanSubHead}</span>}
        {extra}
      </div>
      <p className="text-sm text-muted">{lotPlace(t, l)} · <span className="tabular-nums">{grams(l.referenceGrossMg)}</span></p>
      {canGive && !l.frozen && (
        <Link href={`/custody/handovers/new?lot=${l.id}`} className={buttonClass('secondary', 'md', 'mt-2 w-full sm:w-auto')} aria-label={`${t('home.handOver')} ${l.lotNo}`}>
          {t('home.handOver')}
        </Link>
      )}
    </li>
  );
}
