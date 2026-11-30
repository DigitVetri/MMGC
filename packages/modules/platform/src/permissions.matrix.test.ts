import { describe, expect, it } from 'vitest';
import { ROLES, STEP_PERMISSIONS, type Role } from '@mmgc/domain';
import { ALL_BRANCH_ROLES, ForbiddenError, PERMISSIONS, assertCan, branchScope, can, type Actor, type Permission } from './index';

/** The whole matrix, written out. Any change to who can do what must change this table. */
const EXPECTED: Record<Permission, readonly Role[]> = {
  'admin.staff.manage': ['MD', 'IT_ADMIN', 'HR_ADMIN'],
  'admin.org.manage': ['MD', 'IT_ADMIN'],
  'settings.manage': ['MD'],
  'schemes.manage': ['MD'],
  'goldRate.propose': ['MD', 'OH', 'ACCOUNTS'],
  'goldRate.approve': ['MD'],
  'audit.view': ['MD', 'OH', 'COMPLIANCE', 'IT_ADMIN'],
  'dashboard.view': ['MD', 'OH'],
  'search.staff': ['MD', 'OH', 'IT_ADMIN', 'HR_ADMIN'],
  'customers.view': ['MD', 'OH', 'OPERATIONS', 'APPRAISER', 'LOCKER', 'ACCOUNTS', 'COMPLIANCE', 'COLLECTION'],
  'customers.create': ['MD', 'OH', 'OPERATIONS'],
  'customers.edit': ['MD', 'OH', 'OPERATIONS', 'COMPLIANCE'],
  'kyc.reveal': ['COMPLIANCE'],
  'customers.review': ['COMPLIANCE'],
  'documents.upload': ['MD', 'OH', 'OPERATIONS', 'APPRAISER', 'COMPLIANCE'],
  'documents.verify': ['COMPLIANCE'],
  'documents.auditPack': ['MD', 'COMPLIANCE'],
  'complaints.manage': ['MD', 'OH', 'OPERATIONS', 'COMPLIANCE'],
  'referrals.manage': ['MD', 'OH', 'MARKETING'],
  'import.run': ['MD', 'IT_ADMIN'],
  'import.commit': ['MD'],
  'loans.view': ['MD', 'OH', 'OPERATIONS', 'APPRAISER', 'LOCKER', 'ACCOUNTS', 'COMPLIANCE', 'COLLECTION'],
  // Stage 3a
  'appraisal.create': ['OH', 'APPRAISER'],
  'requests.view': ['MD', 'OH', 'OPERATIONS', 'APPRAISER', 'ACCOUNTS', 'COMPLIANCE'],
  'requests.raise': ['OH', 'OPERATIONS'],
  'requests.check': ['OH', 'APPRAISER'],
  'requests.approve.oh': ['MD', 'OH'],
  'requests.approve.md': ['MD'],
  // Product owner, 30 Nov (Q1): an OH or MD (not the raiser) closes an approved request before its payout.
  'requests.close': ['MD', 'OH'],
  'payout.prepare': ['ACCOUNTS'],
  'payout.check': ['OH', 'ACCOUNTS'],
  'loans.book': ['OH', 'ACCOUNTS'],
  'ledger.view': ['MD', 'OH', 'ACCOUNTS', 'COMPLIANCE'],
  // D-2 (controller decision, integration): dedicated ledger permissions instead of the stand-ins.
  'ledger.reverse.request': ['ACCOUNTS'],
  'ledger.reverse.approve': ['MD'],
  'ledger.accounts.manage': ['MD'],
  'ledger.openingBalances.post': ['MD'],
  'workflow.manage': ['MD'],
  'templates.manage': ['MD'],
};

describe('permission matrix', () => {
  it('every permission a chain step can require exists', () => {
    for (const p of STEP_PERMISSIONS) expect(PERMISSIONS).toContain(p);
  });
  it('booking needs exactly the people who check payouts (the system books on check)', () => {
    expect([...EXPECTED['loans.book']].sort()).toEqual([...EXPECTED['payout.check']].sort());
  });
  it('lists every permission exactly once', () => {
    expect([...PERMISSIONS].sort()).toEqual(Object.keys(EXPECTED).sort());
  });
  it('there are 14 roles', () => expect(ROLES).toHaveLength(14));
  for (const p of PERMISSIONS) {
    for (const r of ROLES) {
      const allowed = EXPECTED[p].includes(r);
      it(`${r} ${allowed ? 'can' : 'cannot'} ${p}`, () => expect(can([r], p)).toBe(allowed));
    }
  }
});

const actor = (roles: Role[], branchId = 'B1'): Actor => ({ staffId: 's', roles, branchId, ip: null });

describe('branch scope (D1)', () => {
  it('all-branch roles are MD, OH, Compliance, Accounts and IT Admin', () => {
    expect([...ALL_BRANCH_ROLES].sort()).toEqual(['ACCOUNTS', 'COMPLIANCE', 'IT_ADMIN', 'MD', 'OH']);
  });
  it('a branch role can act only on its own branch', () => {
    const ops = actor(['OPERATIONS']);
    expect(can(ops, 'customers.view')).toBe(true);
    expect(can(ops, 'customers.view', { branchId: 'B1' })).toBe(true);
    expect(can(ops, 'customers.view', { branchId: 'B2' })).toBe(false);
    expect(branchScope(ops, 'customers.view')).toBe('B1');
  });
  it('an all-branch role sees every branch', () => {
    expect(can(actor(['COMPLIANCE']), 'customers.view', { branchId: 'B2' })).toBe(true);
    expect(branchScope(actor(['MD']), 'customers.view')).toBeNull();
  });
  it('the branch freedom must come from a role that has the permission', () => {
    // IT Admin is all-branch but cannot view customers; Operations can, only in B1.
    const both = actor(['IT_ADMIN', 'OPERATIONS']);
    expect(can(both, 'customers.view', { branchId: 'B2' })).toBe(false);
    expect(branchScope(both, 'customers.view')).toBe('B1');
    expect(branchScope(both, 'audit.view')).toBeNull();
    // @ts-expect-error the permission is required (a missing one would count IT Admin's all-branch freedom)
    expect(() => branchScope(both)).toThrow();
  });
  it('null/undefined branchId means no branch check; role arrays still work', () => {
    expect(can(actor(['OPERATIONS']), 'customers.view', { branchId: null })).toBe(true);
    expect(can(['OPERATIONS'], 'customers.view')).toBe(true);
  });
  it('assertCan honours the branch', () => {
    expect(() => assertCan(actor(['OPERATIONS']), 'customers.view', { branchId: 'B2' })).toThrow(ForbiddenError);
    expect(() => assertCan(actor(['OPERATIONS']), 'customers.view', { branchId: 'B1' })).not.toThrow();
  });
});
