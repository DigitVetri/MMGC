import { ROLES, type Role } from '@mmgc/domain';
import { ForbiddenError, TwoPersonViolation } from './errors';

export { ROLES, type Role };

export const PERMISSIONS = [
  'admin.staff.manage',
  'admin.org.manage',
  'settings.manage',
  'schemes.manage',
  'goldRate.propose',
  'goldRate.approve',
  'audit.view',
  'dashboard.view',
  'search.staff',
] as const;
export type Permission = (typeof PERMISSIONS)[number];

const MATRIX: Record<Permission, readonly Role[]> = {
  'admin.staff.manage': ['MD', 'IT_ADMIN', 'HR_ADMIN'],
  'admin.org.manage': ['MD', 'IT_ADMIN'],
  'settings.manage': ['MD'],
  'schemes.manage': ['MD'],
  'goldRate.propose': ['MD', 'OH', 'ACCOUNTS'],
  'goldRate.approve': ['MD'],
  'audit.view': ['MD', 'OH', 'COMPLIANCE', 'IT_ADMIN'],
  'dashboard.view': ['MD', 'OH'],
  'search.staff': ['MD', 'OH', 'IT_ADMIN', 'HR_ADMIN'],
};

export interface Actor {
  staffId: string;
  roles: readonly Role[];
  branchId: string;
  /** Client IP of the request (null when unknown, e.g. no trusted proxy). Recorded on every audit row the actor writes. */
  ip: string | null;
  /** Hashed id of the session the actor is using, when there is one. */
  sessionId?: string;
}

export function can(roles: readonly Role[], p: Permission): boolean {
  const allowed = MATRIX[p];
  return roles.some((r) => allowed.includes(r));
}

export function assertCan(actor: Actor, p: Permission): void {
  if (!can(actor.roles, p)) throw new ForbiddenError();
}

export const MFA_REQUIRED_ROLES: ReadonlySet<Role> = new Set<Role>(['MD', 'OH', 'ACCOUNTS', 'COMPLIANCE', 'IT_ADMIN', 'HR_ADMIN']);
export const requiresMfa = (roles: readonly Role[]) => roles.some((r) => MFA_REQUIRED_ROLES.has(r));

/**
 * Roles that only an MD may grant, change or reset: every role that needs 2-step verification (MD, OH, Accounts,
 * Compliance, IT Admin, HR Admin), so IT/HR cannot reset the 2-step of, or hand out, a role that guards money or compliance.
 */
export const PRIVILEGED_ROLES: ReadonlySet<Role> = new Set<Role>(MFA_REQUIRED_ROLES);

/** Plain-English refusal when a non-MD tries to grant or touch a privileged role. */
export const PRIVILEGED_ROLES_MESSAGE = 'Only an MD can give or change the MD, OH, Accounts, Compliance, IT Admin or HR Admin roles.';

export function canAssignRoles(actorRoles: readonly Role[], roles: readonly Role[]): boolean {
  if (actorRoles.includes('MD')) return true;
  return roles.every((r) => !PRIVILEGED_ROLES.has(r));
}

/** Two-person rule. `first` is null/undefined only when the system did the first step; any string (even '') is a person. */
export function assertDifferentPeople(first: string | null | undefined, second: string, what: string): void {
  if (first == null) return;
  if (first === second) throw new TwoPersonViolation(what);
}
