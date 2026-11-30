import { describe, expect, it } from 'vitest';
import { nextWithCustomer, safeNext } from './safe-next';

describe('safeNext', () => {
  it('keeps same-site paths with query', () => {
    expect(safeNext('/admin/staff?x=1')).toBe('/admin/staff?x=1');
  });
  it.each([
    '//evil.com', '/\\evil.com', '/\tevil.com', '/%5Cevil.com', '/\\\\evil.com', '/\nevil.com', '/ evil.com',
    'https://evil.com', 'javascript:alert(1)', '/login?next=/x', '/login', '',
  ])('rejects %j', (n) => {
    expect(safeNext(n)).toBe('/');
  });
});

describe('nextWithCustomer (registration → back to the gold-loan journey, F + T2)', () => {
  it('adds customer=<id> to a same-site next, and nothing for an unsafe or missing one', () => {
    expect(nextWithCustomer('/loans/new?service=gold', 'c-1')).toBe('/loans/new?service=gold&customer=c-1');
    expect(nextWithCustomer('/loans/new', 'c-1')).toBe('/loans/new?customer=c-1');
    expect(nextWithCustomer('/loans/new?service=gold&customer=old', 'c-1')).toBe('/loans/new?service=gold&customer=c-1');
    for (const bad of ['//evil.com', 'https://evil.com', '', '/', undefined]) expect(nextWithCustomer(bad, 'c-1')).toBeNull();
  });
});
