// Owner: Stage 4 track D. Every section of the position screen has a heading and a table caption in goldPosition.json —
// a missing key would show the raw key ("goldPosition.sections.loc") and leave the table without its accessible name.
import { describe, expect, it } from 'vitest';
import {
  GOLD_LOT_STATUSES, INSURANCE_CHECK_STATUSES, INSURANCE_CHECK_TRIGGERS, INSURANCE_POLICY_STATUSES, INSURANCE_SCOPES,
  INSURANCE_VALUATION_BASES,
} from '@mmgc/domain';
import { messages as all } from '@/i18n/messages';
import { FIXED_KEYS, fixedMessageKey, partialOf, SECTIONS, sectionMessageKey } from './position-view-model';

const messages = all.goldPosition;

describe('position view model ↔ goldPosition messages', () => {
  it('each section (but the total) has a heading and a caption', () => {
    for (const s of SECTIONS.filter((x) => x !== 'tot')) {
      const k = sectionMessageKey(s);
      expect(messages.sections[k], `sections.${k}`).toBeTruthy();
      expect(messages.captions[k], `captions.${k}`).toBeTruthy();
    }
  });
  it('each fixed line has its words', () => {
    for (const key of FIXED_KEYS) {
      const k = fixedMessageKey(key)!.slice('fixed.'.length);
      expect((messages.fixed as Record<string, string>)[k], key).toBeTruthy();
    }
  });
  it('every value the D screens turn into a message key has its words', () => {
    const has = (tree: unknown, key: string) =>
      key.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), tree) !== undefined;
    const keys = [
      ...GOLD_LOT_STATUSES.map((s) => `goldPosition.statuses.${s}`),
      ...INSURANCE_CHECK_STATUSES.map((s) => `insurance.check.statuses.${s}`),
      ...INSURANCE_CHECK_TRIGGERS.map((s) => `insurance.check.triggers.${s}`),
      ...INSURANCE_POLICY_STATUSES.map((s) => `insurance.policies.statuses.${s}`),
      ...INSURANCE_SCOPES.map((s) => `insurance.policies.scopes.${s}`),
      ...INSURANCE_VALUATION_BASES.map((s) => `insurance.settings.basis.${s}`),
    ];
    for (const k of keys) expect(has(all, k), k).toBe(true);
  });
  it('the words of a partly valued line, the home card and a lot in transit exist (I2, m1)', () => {
    expect(messages.atLeast).toContain('{value}');
    expect(messages.notValuedCount).toContain('{count');
    expect(messages.card.atLeast).toContain('{value}');
    expect(messages.drill.inTransitWith).toContain('{name}');
  });
});

describe('a line with only some lots valued (I2)', () => {
  it('shows the valued part as "at least" with the lots not valued: 6_000_000 paise, 1 lot → ₹60,000.00, 1', () => {
    expect(partialOf({ valuePaise: null, valuedPaise: 6_000_000n, unvaluedCount: 1 })).toEqual({ atLeast: '₹60,000.00', unvalued: 1 });
  });
  it('nothing for a fully valued line, or one where nothing could be valued (the screen says "Not valued")', () => {
    expect(partialOf({ valuePaise: 6_000_000n, valuedPaise: 6_000_000n, unvaluedCount: 0 })).toBeNull();
    expect(partialOf({ valuePaise: null, valuedPaise: 0n, unvaluedCount: 2 })).toBeNull();
  });
});
