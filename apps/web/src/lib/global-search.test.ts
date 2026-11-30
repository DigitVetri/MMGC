import { describe, expect, it } from 'vitest';
import { GLOBAL_SEARCH_KEY, stashGlobalSearch, takeGlobalSearch } from './global-search';

function memory(): Storage {
  const m = new Map<string, string>();
  return {
    get length() { return m.size; }, clear: () => m.clear(), getItem: (k) => m.get(k) ?? null, key: (i) => [...m.keys()][i] ?? null,
    removeItem: (k) => { m.delete(k); }, setItem: (k, v) => { m.set(k, v); },
  };
}

describe('global search hand-over (shell box → /search, never through the URL)', () => {
  it('stashes trimmed text for the search page, which takes it once', () => {
    const s = memory();
    expect(stashGlobalSearch(s, '  9876543210 ')).toBe(true);
    expect(s.getItem(GLOBAL_SEARCH_KEY)).toBe('9876543210');
    expect(takeGlobalSearch(s)).toBe('9876543210');
    expect(takeGlobalSearch(s)).toBeNull();
  });
  it('ignores empty text and over-long text, and survives blocked storage', () => {
    const s = memory();
    expect(stashGlobalSearch(s, '   ')).toBe(false);
    expect(stashGlobalSearch(s, 'x'.repeat(101))).toBe(false);
    expect(s.length).toBe(0);
    expect(stashGlobalSearch(null, 'Kumar')).toBe(false);
    expect(takeGlobalSearch(null)).toBeNull();
  });
});
