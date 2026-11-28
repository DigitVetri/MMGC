import { describe, expect, it } from 'vitest';
import { formatSort, parseSort } from './sort';

describe('sort param', () => {
  it('round-trips', () => {
    expect(parseSort('ltv.desc')).toEqual([{ id: 'ltv', desc: true }]);
    expect(parseSort('name.asc')).toEqual([{ id: 'name', desc: false }]);
    expect(formatSort([{ id: 'ltv', desc: true }])).toBe('ltv.desc');
    expect(formatSort([])).toBeNull();
  });
  it('ignores junk', () => {
    expect(parseSort(null)).toEqual([]);
    expect(parseSort('bad')).toEqual([]);
    expect(parseSort('x.sideways')).toEqual([]);
  });
});
