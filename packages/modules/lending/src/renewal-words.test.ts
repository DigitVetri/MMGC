// Final review P-I7: every code a renewal option can carry (engine refusals + 3a eligibility reasons) has a plain sentence;
// no raw code (with its underscores) reaches staff.
import { describe, expect, it } from 'vitest';
import { INELIGIBLE_REASONS, RENEWAL_REFUSALS } from '@mmgc/domain';
import { RENEWAL_REFUSAL_TEXT, renewalRefusalWords } from './renewal';

describe('renewal refusal words', () => {
  it.each([...RENEWAL_REFUSALS, ...INELIGIBLE_REASONS])('%s has a sentence with no underscore', (code) => {
    const words = renewalRefusalWords([code]);
    expect(words).toBe(RENEWAL_REFUSAL_TEXT[code]);
    expect(words).toMatch(/^[A-Z].*\.$/);
    expect(words).not.toMatch(/_/);
  });
  it('an unknown code gives a general sentence, never the code', () => {
    expect(renewalRefusalWords(['SOMETHING_NEW'])).toBe('This scheme cannot be used for this gold.');
  });
});
