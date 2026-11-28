import { describe, expect, it } from 'vitest';
import { navFor } from './nav';

const keys = (roles: Parameters<typeof navFor>[0]) => navFor(roles).map((i) => i.key);

describe('navFor', () => {
  it('a collector sees only work items, including customers', () => {
    expect(keys(['COLLECTION'])).toEqual(['myActions', 'search', 'customers']);
  });
  it('operations see customers and complaints; compliance also sees the audit log', () => {
    expect(keys(['OPERATIONS'])).toEqual(['myActions', 'search', 'customers', 'complaints']);
    expect(keys(['COMPLIANCE'])).toEqual(['myActions', 'search', 'customers', 'complaints', 'audit']);
  });
  it('marketing manages referral partners only', () => {
    expect(keys(['MARKETING'])).toEqual(['myActions', 'search', 'referrals']);
  });
  it('an MD sees business settings and gold rates', () => {
    expect(keys(['MD'])).toEqual([
      'myActions', 'search', 'customers', 'complaints', 'goldRates', 'referrals', 'staff', 'org', 'schemes', 'settings', 'import', 'audit',
    ]);
  });
  it('IT Admin manages staff and branches but not business rules', () => {
    expect(keys(['IT_ADMIN'])).toEqual(['myActions', 'search', 'staff', 'org', 'import', 'audit']);
  });
});
