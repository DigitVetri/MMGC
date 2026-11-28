import { describe, expect, it } from 'vitest';
import { navFor } from './nav';

const keys = (roles: Parameters<typeof navFor>[0]) => navFor(roles).map((i) => i.key);

describe('navFor', () => {
  it('a collector sees only work items', () => {
    expect(keys(['COLLECTION'])).toEqual(['myActions', 'search']);
  });
  it('an MD sees business settings and gold rates', () => {
    expect(keys(['MD'])).toEqual(['myActions', 'search', 'goldRates', 'staff', 'org', 'schemes', 'settings', 'audit']);
  });
  it('IT Admin manages staff and branches but not business rules', () => {
    expect(keys(['IT_ADMIN'])).toEqual(['myActions', 'search', 'staff', 'org', 'audit']);
  });
});
