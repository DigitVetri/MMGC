import { describe, expect, it } from 'vitest';
import { normalizeMobile } from './mobile';

describe('normalizeMobile', () => {
  it.each([
    ['9876543210', '9876543210'],
    ['+91 98765 43210', '9876543210'],
    ['09876543210', '9876543210'],
    ['91-98765-43210', '9876543210'],
  ])('normalises %s', (i, e) => expect(normalizeMobile(i)).toBe(e));
  it.each(['12345', '5123456789', '98765432101', '', 'abcdefghij'])('rejects %j', (i) => {
    expect(normalizeMobile(i)).toBeNull();
  });
});
