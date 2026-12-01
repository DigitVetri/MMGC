// The Settings page's read-only list of the rules MMGC decided (product owner, 1 Dec 2026): every rule has its plain-words
// message, the date reads "1 Dec 2026", and none of them is a setting an MD could edit.
import { describe, expect, it } from 'vitest';
import { MMGC_DECIDED_RULES } from '@mmgc/domain';
import { SETTINGS } from '@mmgc/platform';
import settings from '../../../../../../messages/en/settings.json';
import { decidedOnText } from './decided-rules-model';

describe('decided rules on the Settings page', () => {
  it('lists MMGC answers 1.2–1.6, each with a message and the decision date', () => {
    expect(MMGC_DECIDED_RULES.map((r) => r.answer)).toEqual(['1.2', '1.3', '1.4', '1.5', '1.6']);
    const rules = settings.decided.rules as Record<string, string>;
    for (const r of MMGC_DECIDED_RULES) expect(rules[r.key], r.key).toMatch(/\S{3}/);
    expect(Object.keys(rules).sort()).toEqual(MMGC_DECIDED_RULES.map((r) => r.key).sort());
    expect(decidedOnText('2026-12-01')).toBe('1 Dec 2026');
    expect(settings.decided.on).toContain('{date}');
  });
  it('none of the decided rules is an editable setting', () => {
    for (const r of MMGC_DECIDED_RULES) for (const k of r.replaces) expect(Object.keys(SETTINGS), k).not.toContain(k);
  });
});
