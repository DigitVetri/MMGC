import { describe, expect, it } from 'vitest';
import { ValidationError } from '@mmgc/platform';
import { parseExpectedSplit } from './expected-split';

describe('parseExpectedSplit (final review P-M6)', () => {
  it('reads the JSON split', () => {
    expect(parseExpectedSplit('{"interestPaise":"100"}', 'x')).toEqual({ interestPaise: '100' });
  });
  it('a broken or empty value is a plain ValidationError with the message, not a crash', () => {
    for (const raw of ['', '{', 'undefined']) {
      expect(() => parseExpectedSplit(raw, 'Show the split first.')).toThrow(ValidationError);
      expect(() => parseExpectedSplit(raw, 'Show the split first.')).toThrow('Show the split first.');
    }
  });
});
