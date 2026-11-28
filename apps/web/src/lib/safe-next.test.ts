import { describe, expect, it } from 'vitest';
import { safeNext } from './safe-next';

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
