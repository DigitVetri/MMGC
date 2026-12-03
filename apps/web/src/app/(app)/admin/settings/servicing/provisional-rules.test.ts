// The Settings page's read-only list of the provisional servicing rules (set on 1 Dec 2026 from the product owner's
// answers 1.2–1.6, waiting for MMGC's confirmation): every rule has its plain-words message, the date reads "1 Dec 2026",
// the wording never says MMGC decided them, and none of them is a setting an MD could edit.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PROVISIONAL_SERVICING_RULES } from '@mmgc/domain';
import { SETTINGS } from '@mmgc/platform';
import settings from '../../../../../../messages/en/settings.json';
import { setOnText } from './provisional-rules-model';

describe('provisional servicing rules on the Settings page', () => {
  it('lists answers 1.2–1.6, each with a message and the date it was set, marked as waiting for MMGC', () => {
    expect(PROVISIONAL_SERVICING_RULES.map((r) => r.answer)).toEqual(['1.2', '1.3', '1.4', '1.5', '1.6']);
    const rules = settings.provisional.rules as Record<string, string>;
    for (const r of PROVISIONAL_SERVICING_RULES) expect(rules[r.key], r.key).toMatch(/\S{3}/);
    expect(Object.keys(rules).sort()).toEqual(PROVISIONAL_SERVICING_RULES.map((r) => r.key).sort());
    expect(setOnText('2026-12-01')).toBe('1 Dec 2026');
    expect(settings.provisional.title).toBe('Provisional servicing rules');
    expect(settings.provisional.on).toBe("Set provisionally on {date} — waiting for MMGC's confirmation.");
    // They are not MMGC's decisions (2 Dec 2026): no wording may say so.
    expect(JSON.stringify(settings.provisional)).not.toMatch(/decided/i);
  });
  it('none of the provisional rules is an editable setting', () => {
    for (const r of PROVISIONAL_SERVICING_RULES) for (const k of r.replaces) expect(Object.keys(SETTINGS), k).not.toContain(k);
  });
});

describe('no message presents the 1 Dec answers as MMGC\'s (AM-16)', () => {
  it('nothing in messages/en says MMGC decided something, or calls the provisional answers MMGC\'s choices', () => {
    const dir = join(__dirname, '../../../../../../messages/en');
    for (const f of readdirSync(dir).filter((x) => x.endsWith('.json'))) {
      const text = readFileSync(join(dir, f), 'utf8');
      expect(text, f).not.toMatch(/decided by MMGC|MMGC decided|MMGC['’]s (standard|decided|answers?|choices?)|MMGC standard/i);
    }
  });
});
