// Owner: Stage 4 track D. The insurance screen's words for the check (review I2, m1, m2, m7), rendered with the real
// insurance.json messages through a minimal ICU stand-in for the plural forms used here.
import { describe, expect, it } from 'vitest';
import { messages } from '@/i18n/messages';
import { UNVALUED_REASONS, coverageLabel, heldValueText, istDayLabel, unvaluedReasonsText, type CheckT } from './insurance-view-model';

const check = messages.insurance.check as unknown as Record<string, unknown>;
const lookup = (key: string) => key.split('.').reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], check);
/** insurance.check.<key> with {name} and "{count, plural, one {# x} other {# xs}}" filled in. */
const t: CheckT = (key, values = {}) => {
  const msg = lookup(key);
  if (typeof msg !== 'string') throw new Error(`missing insurance.check.${key}`);
  return msg
    .replace(/\{(\w+), plural, one \{([^}]*)\} other \{([^}]*)\}\}/g, (_, k: string, one: string, other: string) =>
      (Number(values[k]) === 1 ? one : other).replace('#', String(values[k])))
    .replace(/\{(\w+)\}/g, (_, k: string) => String(values[k]));
};

describe('coverage names come from the parts, in insurance.json words (m1)', () => {
  it('transit for all branches, one branch, a branch gone; counters / lockers by name, one gone', () => {
    expect(coverageLabel({ kind: 'TRANSIT_ALL' }, 'x', t)).toBe('Gold in transit (all branches)');
    expect(coverageLabel({ kind: 'TRANSIT_BRANCH', branch: 'Madurai' }, 'x', t)).toBe('Gold in transit · Madurai');
    expect(coverageLabel({ kind: 'TRANSIT_BRANCH', branch: null }, 'x', t)).toBe('Gold in transit · a branch no longer listed');
    expect(coverageLabel({ kind: 'LOCATIONS', names: ['Locker 1 (L1)', null] }, 'x', t)).toBe('Locker 1 (L1) + a locker no longer listed');
  });
  it('a row stored before the parts existed keeps its stored label', () => {
    expect(coverageLabel(null, 'Gold in transit (all branches)', t)).toBe('Gold in transit (all branches)');
  });
});

describe('the gold held when only some lots have a value (I2)', () => {
  it('a full value is shown as it is', () => {
    expect(heldValueText({ heldValuePaise: 6_000_000n, valuedPaise: 6_000_000n, unvaluedLots: 0 }, t)).toBe('₹60,000');
  });
  it('a partial value is a lower bound with the lots not valued: 6_000_000 paise valued, 1 lot not → "At least ₹60,000 · 1 lot not valued"', () => {
    expect(heldValueText({ heldValuePaise: null, valuedPaise: 6_000_000n, unvaluedLots: 1 }, t)).toBe('At least ₹60,000 · 1 lot not valued');
    expect(heldValueText({ heldValuePaise: null, valuedPaise: 150n, unvaluedLots: 3 }, t)).toBe('At least ₹1.50 · 3 lots not valued');
  });
  it('nothing valued, the setting unset, or an old row without the valued part → no figure (the screen says "Not valued")', () => {
    expect(heldValueText({ heldValuePaise: null, valuedPaise: 0n, unvaluedLots: 2 }, t)).toBeNull();
    expect(heldValueText({ heldValuePaise: null, valuedPaise: null, unvaluedLots: 2 }, t)).toBeNull();
  });
});

describe('why lots have no value, by reason (m7)', () => {
  it('counted per reason in a fixed order; an unknown reason is named as such', () => {
    expect(unvaluedReasonsText({ REFERENCE_CORRECTED: 1, NO_APPROVED_RATE: 2 }, t))
      .toBe('2 lots: no approved gold rate for its purity · 1 lot: weight corrected after a check (not split by purity until re-appraised)');
    expect(unvaluedReasonsText({ SOMETHING_NEW: 1 }, t)).toBe('1 lot: no value (reason not recorded)');
    expect(unvaluedReasonsText({}, t)).toBeNull();
  });
  it('every reason has its words', () => {
    for (const r of UNVALUED_REASONS) expect(t(`unvalued.${r}`, { count: 1 }), r).toMatch(/^1 lot: /);
  });
});

describe('a withdrawal is dated by its IST day (m2)', () => {
  it('00:30 IST on 2 Dec (19:00 UTC on 1 Dec) is 2 Dec 2026; 23:59 IST on 1 Dec is 1 Dec 2026', () => {
    expect(istDayLabel(new Date('2026-12-01T19:00:00Z'))).toBe('2 Dec 2026');
    expect(istDayLabel(new Date('2026-12-01T18:29:00Z'))).toBe('1 Dec 2026');
  });
});
