// Owner: Stage 4 track D. Turns the insurance check's figures into what the screen shows, in insurance.json's words:
// - the coverage name from its parts (review m1; rows stored before the parts existed keep their stored label);
// - the gold held: its value, or "at least ₹X · N lots not valued" when only some lots could be valued (review I2);
// - why lots have no value, counted by reason (review m7);
// - a day as the IST day (a withdrawal at 00:30 IST is that day, not the UTC day before — review m2).
import type { CoverageLabelParts } from '@mmgc/custody';
import { formatINR, todayIST } from '@mmgc/domain';
import { dayLabel } from '@mmgc/lending';

/** next-intl's translator for the `insurance.check` namespace (only what is used here). */
export type CheckT = (key: string, values?: Record<string, string | number>) => string;

export const rupees = (p: bigint) => formatINR(p, { paise: 'auto' });

/** The reasons a lot can have no value (insurance.check.unvalued.<reason>). */
export const UNVALUED_REASONS = [
  'NO_APPROVED_RATE', 'REFERENCE_CORRECTED', 'NO_BOOKING_RATE', 'NO_OPEN_LOAN', 'BALANCE_UNREADABLE', 'SETTING_NOT_SET', 'UNKNOWN',
] as const;

export function coverageLabel(parts: CoverageLabelParts | null, fallback: string, t: CheckT): string {
  if (!parts) return fallback;
  if (parts.kind === 'TRANSIT_ALL') return t('coverages.transitAll');
  if (parts.kind === 'TRANSIT_BRANCH') return parts.branch ? t('coverages.transitBranch', { branch: parts.branch }) : t('coverages.transitSomeBranch');
  return parts.names.map((n) => n ?? t('coverages.removedLocker')).join(t('coverages.joiner'));
}

/**
 * The value of the gold held: its value; when some lots have none, the valued part as a lower bound with the count not
 * valued (never shown as the total); null when nothing could be valued.
 */
export function heldValueText(r: { heldValuePaise: bigint | null; valuedPaise: bigint | null; unvaluedLots: number }, t: CheckT): string | null {
  if (r.heldValuePaise !== null) return rupees(r.heldValuePaise);
  if (r.valuedPaise === null || r.valuedPaise === 0n || r.unvaluedLots === 0) return null;
  return t('atLeast', { value: rupees(r.valuedPaise), count: r.unvaluedLots });
}

/** "2 lots: no approved gold rate · 1 lot: weight corrected" — the reasons in a fixed order. */
export function unvaluedReasonsText(unvalued: Record<string, number>, t: CheckT): string | null {
  const known = new Set<string>(UNVALUED_REASONS);
  const parts = Object.entries(unvalued)
    .filter(([, n]) => Number.isSafeInteger(n) && n > 0)
    .map(([k, n]) => [known.has(k) ? k : 'UNKNOWN', n] as const)
    .sort(([a], [b]) => UNVALUED_REASONS.indexOf(a as never) - UNVALUED_REASONS.indexOf(b as never))
    .map(([k, n]) => t(`unvalued.${k}`, { count: n }));
  return parts.length ? parts.join(' · ') : null;
}

/** The IST day of a moment, as "1 Dec 2026". */
export const istDayLabel = (at: Date): string => dayLabel(todayIST(at));
