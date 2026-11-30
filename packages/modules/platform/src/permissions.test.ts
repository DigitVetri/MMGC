import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  ForbiddenError, MFA_REQUIRED_ROLES, PRIVILEGED_ROLES, TwoPersonViolation, ValidationError, assertCan, assertDifferentPeople, can,
  canAssignRoles, parseInput, requiresMfa,
} from './index';

describe('permissions', () => {
  it('lets only MDs approve gold rates and change business settings', () => {
    expect(can(['MD'], 'goldRate.approve')).toBe(true);
    expect(can(['OH'], 'goldRate.approve')).toBe(false);
    expect(can(['MD'], 'settings.manage')).toBe(true);
    expect(can(['IT_ADMIN'], 'settings.manage')).toBe(false);
  });
  it('lets IT Admin manage staff but not business settings', () => {
    expect(can(['IT_ADMIN'], 'admin.staff.manage')).toBe(true);
    expect(can(['COLLECTION'], 'admin.staff.manage')).toBe(false);
  });
  it('combines several roles', () => {
    expect(can(['COLLECTION', 'OH'], 'audit.view')).toBe(true);
  });
  it('assertCan throws ForbiddenError', () => {
    expect(() => assertCan({ staffId: 'a', roles: ['COLLECTION'], branchId: 'b', ip: null }, 'audit.view')).toThrow(ForbiddenError);
  });
  it('requires 2FA for MD, OH, Appraiser, Accounts, Compliance, IT Admin and HR Admin only', () => {
    expect(requiresMfa(['MD'])).toBe(true);
    // Product decision 28 Nov 2026: the Appraiser decides the chain's check step, so 2-step is required.
    expect(requiresMfa(['APPRAISER'])).toBe(true);
    expect(requiresMfa(['ACCOUNTS'])).toBe(true);
    expect(requiresMfa(['COMPLIANCE', 'COLLECTION'])).toBe(true);
    expect(requiresMfa(['IT_ADMIN'])).toBe(true);
    expect(requiresMfa(['HR_ADMIN'])).toBe(true);
    expect([...MFA_REQUIRED_ROLES].sort()).toEqual(['ACCOUNTS', 'APPRAISER', 'COMPLIANCE', 'HR_ADMIN', 'IT_ADMIN', 'MD', 'OH']);
    expect(requiresMfa(['COLLECTION', 'FIELD_RUNNER'])).toBe(false);
  });
  it('only an MD can give the MD, OH, Appraiser, Accounts, Compliance, IT Admin or HR Admin role', () => {
    expect(canAssignRoles(['IT_ADMIN'], ['COLLECTION'])).toBe(true);
    expect(canAssignRoles(['IT_ADMIN'], ['MD'])).toBe(false);
    expect(canAssignRoles(['HR_ADMIN'], ['IT_ADMIN'])).toBe(false);
    expect(canAssignRoles(['IT_ADMIN'], ['HR_ADMIN'])).toBe(false);
    expect(canAssignRoles(['HR_ADMIN'], ['HR_ADMIN'])).toBe(false);
    expect(canAssignRoles(['MD'], ['HR_ADMIN'])).toBe(true);
    for (const r of ['ACCOUNTS', 'APPRAISER', 'COMPLIANCE', 'OH'] as const) {
      expect(canAssignRoles(['IT_ADMIN'], [r])).toBe(false);
      expect(canAssignRoles(['HR_ADMIN'], ['COLLECTION', r])).toBe(false);
    }
    expect(canAssignRoles(['MD'], ['MD', 'OH', 'IT_ADMIN', 'ACCOUNTS', 'COMPLIANCE'])).toBe(true);
  });
  it('every role that needs 2-step is privileged (MD-only to grant or reset)', () => {
    for (const r of MFA_REQUIRED_ROLES) expect(PRIVILEGED_ROLES.has(r)).toBe(true);
    expect(PRIVILEGED_ROLES.has('IT_ADMIN')).toBe(true);
    expect(PRIVILEGED_ROLES.has('HR_ADMIN')).toBe(true);
    expect(PRIVILEGED_ROLES.has('COLLECTION')).toBe(false);
  });
});

describe('two-person rule', () => {
  it('throws when the same person does both steps', () => {
    expect(() => assertDifferentPeople('s1', 's1', 'propose and approve a gold rate')).toThrow(TwoPersonViolation);
    expect(() => assertDifferentPeople('s1', 's1', 'x')).toThrow(/same person/);
  });
  it('passes for different people or a system-created first step', () => {
    expect(() => assertDifferentPeople('s1', 's2', 'x')).not.toThrow();
    expect(() => assertDifferentPeople(null, 's2', 'x')).not.toThrow();
    expect(() => assertDifferentPeople(undefined, 's2', 'x')).not.toThrow();
  });
  it('treats only null/undefined as the system: an empty id is still a person', () => {
    expect(() => assertDifferentPeople('', '', 'x')).toThrow(TwoPersonViolation);
  });
});

describe('parseInput', () => {
  it('returns parsed data or a ValidationError with field errors', () => {
    const s = z.object({ name: z.string().min(2, 'Name is too short'), age: z.number() });
    expect(parseInput(s, { name: 'Ravi', age: 3 })).toEqual({ name: 'Ravi', age: 3 });
    try {
      parseInput(s, { name: 'R', age: 'x' });
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(ValidationError);
      expect((e as ValidationError).fieldErrors.name).toBe('Name is too short');
      expect((e as ValidationError).fieldErrors.age).toBeDefined();
    }
  });
});
