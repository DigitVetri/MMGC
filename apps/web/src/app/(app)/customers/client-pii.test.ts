import { describe, expect, it } from 'vitest';
import { GLOBAL_SEARCH_KEY as SHELL_KEY } from '@/lib/global-search';
import { CLIENT_PII_OWNER_KEY, GLOBAL_SEARCH_KEY, clearClientPii, ensureClientPiiOwner } from './client-pii';

class MemoryStorage {
  map = new Map<string, string>();
  get length() { return this.map.size; }
  key(i: number) { return [...this.map.keys()][i] ?? null; }
  getItem(k: string) { return this.map.get(k) ?? null; }
  setItem(k: string, v: string) { this.map.set(k, v); }
  removeItem(k: string) { this.map.delete(k); }
}

describe('client PII clean-up', () => {
  it('clears registration drafts and the customers search, and nothing else', () => {
    const local = new MemoryStorage();
    const session = new MemoryStorage();
    local.setItem('mmgc.registration.draft.v1:staff-a', '{}');
    local.setItem('mmgc.registration.draft.v1:staff-b', '{}');
    local.setItem('theme', 'dark');
    session.setItem('mmgc.customers.search', '9876543210');
    session.setItem('mmgc.search.global', '9876543210');
    session.setItem('other', 'x');
    clearClientPii(local, session);
    expect([...local.map.keys()]).toEqual(['theme']);
    expect([...session.map.keys()]).toEqual(['other']);
    expect(() => clearClientPii(null, null)).not.toThrow();
    const blocked = { get length(): number { throw new Error('blocked'); }, key: () => null, getItem: () => null, setItem() {}, removeItem() {} };
    expect(() => clearClientPii(blocked, blocked)).not.toThrow();
  });

  it('clears everything when a different staff member uses the device, then records the new owner', () => {
    const local = new MemoryStorage();
    const session = new MemoryStorage();
    ensureClientPiiOwner(local, session, 'staff-a');
    local.setItem('mmgc.registration.draft.v1:staff-a', '{}');
    session.setItem('mmgc.customers.search', 'Kumar');
    ensureClientPiiOwner(local, session, 'staff-a');
    expect(local.getItem('mmgc.registration.draft.v1:staff-a')).toBe('{}');
    ensureClientPiiOwner(local, session, 'staff-b');
    expect(local.getItem('mmgc.registration.draft.v1:staff-a')).toBeNull();
    expect(session.getItem('mmgc.customers.search')).toBeNull();
    expect(local.getItem(CLIENT_PII_OWNER_KEY)).toBe('staff-b');
  });
});

it('uses the same key as the shell search hand-over', () => { expect(GLOBAL_SEARCH_KEY).toBe(SHELL_KEY); });
