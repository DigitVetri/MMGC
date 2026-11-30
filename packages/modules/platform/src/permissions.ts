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
  // Stage 2
  'customers.view',
  'customers.create',
  'customers.edit',
  'kyc.reveal',
  'customers.review',
  'documents.upload',
  'documents.verify',
  'documents.auditPack',
  'complaints.manage',
  'referrals.manage',
  'import.run',
  'import.commit',
  'loans.view',
  // Stage 3a
  'appraisal.create',
  'requests.view',
  'requests.raise',
  'requests.check',
  'requests.approve.oh',
  'requests.approve.md',
  'requests.close',
  'payout.prepare',
  'payout.check',
  'loans.book',
  'ledger.view',
  // D-2 (integration): dedicated ledger permissions.
  'ledger.reverse.request',
  'ledger.reverse.approve',
  'ledger.accounts.manage',
  'ledger.openingBalances.post',
  'workflow.manage',
  'templates.manage',
] as const;
export type Permission = (typeof PERMISSIONS)[number];

const CUSTOMER_READERS: readonly Role[] = ['MD', 'OH', 'OPERATIONS', 'APPRAISER', 'LOCKER', 'ACCOUNTS', 'COMPLIANCE', 'COLLECTION'];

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
  /** See customers (list, 360, timeline, notes). Read services filter to the actor's branch unless all-branch. */
  'customers.view': CUSTOMER_READERS,
  'customers.create': ['MD', 'OH', 'OPERATIONS'],
  /** Edit details, phones, nominee, checklist links; add notes needs only customers.view. */
  'customers.edit': ['MD', 'OH', 'OPERATIONS', 'COMPLIANCE'],
  /** Show a full Aadhaar / PAN / account number from the vault (reason required, audited). */
  'kyc.reveal': ['COMPLIANCE'],
  /** Compliance review of a customer record: clear IMPORTED_UNCHECKED after checking an imported customer (reason required). */
  'customers.review': ['COMPLIANCE'],
  /** Upload documents and mark the checklist. */
  'documents.upload': ['MD', 'OH', 'OPERATIONS', 'APPRAISER', 'COMPLIANCE'],
  'documents.verify': ['COMPLIANCE'],
  'documents.auditPack': ['MD', 'COMPLIANCE'],
  'complaints.manage': ['MD', 'OH', 'OPERATIONS', 'COMPLIANCE'],
  'referrals.manage': ['MD', 'OH', 'MARKETING'],
  /** Upload, map, check and see the report of an import. */
  'import.run': ['MD', 'IT_ADMIN'],
  /** Accept the report and commit the import. */
  'import.commit': ['MD'],
  'loans.view': CUSTOMER_READERS,
  // Stage 3a (spec §2.8). Two-person rules are enforced on top: the raiser never decides a step (DB CHECK on approvals),
  // the payout checker differs from the preparer (DB CHECK on payouts).
  /** Add jewels, weigh, test and value gold. */
  'appraisal.create': ['OH', 'APPRAISER'],
  /** See requests and their history (Approvals page). Branch-scoped for branch roles. */
  'requests.view': ['MD', 'OH', 'OPERATIONS', 'APPRAISER', 'ACCOUNTS', 'COMPLIANCE'],
  /** Start a request ("What does the customer want?") and resubmit it after a return. */
  'requests.raise': ['OH', 'OPERATIONS'],
  /** The appraiser check step of a chain. */
  'requests.check': ['OH', 'APPRAISER'],
  /** OH approval step (up to approval.limits.ohMaxPaise); an MD may also take it. Also reassigns requests. */
  'requests.approve.oh': ['MD', 'OH'],
  'requests.approve.md': ['MD'],
  /**
   * Product owner, 30 Nov (Q1): close a request that has an approved step but is not paid out (the customer walked
   * away, the gold rate expired, a BLOCK flag appeared, the concern was switched off) — never one's own request.
   */
  'requests.close': ['MD', 'OH'],
  'payout.prepare': ['ACCOUNTS'],
  /** Second person on a payout; checking books the loan. */
  'payout.check': ['OH', 'ACCOUNTS'],
  /** Booking happens inside checkPayout, so it needs the same people as payout.check. */
  'loans.book': ['OH', 'ACCOUNTS'],
  'ledger.view': ['MD', 'OH', 'ACCOUNTS', 'COMPLIANCE'],
  /** D-2: ask for a posting to be reversed (with a reason). */
  'ledger.reverse.request': ['ACCOUNTS'],
  /** D-2: approve or reject a reversal request — never one's own (TwoPersonViolation). */
  'ledger.reverse.approve': ['MD'],
  /** D-2: add bank accounts to the chart. */
  'ledger.accounts.manage': ['MD'],
  /** D-2: post imported loans' opening balances to the ledger. */
  'ledger.openingBalances.post': ['MD'],
  /** Edit approval chains (new version, audited). */
  'workflow.manage': ['MD'],
  /** Edit agreement / slip / receipt templates (new version, audited). */
  'templates.manage': ['MD'],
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

/** Roles that work across every branch (D1). Everyone else is limited to their own branch. */
export const ALL_BRANCH_ROLES: ReadonlySet<Role> = new Set<Role>(['MD', 'OH', 'COMPLIANCE', 'ACCOUNTS', 'IT_ADMIN']);

export const rolesWith = (p: Permission): readonly Role[] => MATRIX[p];

export interface CanOptions {
  /** The branch of the record being touched. Null/undefined = no branch check. Only checked when an Actor is passed. */
  branchId?: string | null;
}

/**
 * Whether the actor (or a bare role list) has permission `p`. With an Actor and `branchId`, the permission must come
 * from a role that is all-branch, or the record must be in the actor's own branch.
 */
export function can(subject: Actor | readonly Role[], p: Permission, opts: CanOptions = {}): boolean {
  const allowed = MATRIX[p];
  const isRoles = Array.isArray(subject);
  const roles: readonly Role[] = isRoles ? (subject as readonly Role[]) : (subject as Actor).roles;
  const granting = roles.filter((r) => allowed.includes(r));
  if (granting.length === 0) return false;
  if (isRoles || opts.branchId == null) return true;
  return granting.some((r) => ALL_BRANCH_ROLES.has(r)) || (subject as Actor).branchId === opts.branchId;
}

export function assertCan(actor: Actor, p: Permission, opts: CanOptions = {}): void {
  if (!can(actor, p, opts)) throw new ForbiddenError();
}

/**
 * Branch filter for read services: null = every branch, otherwise the actor's branch id.
 * Only roles that grant `p` count (an IT Admin who is also Operations sees customers of one branch), so `p` is required.
 */
export function branchScope(actor: Actor, p: Permission): string | null {
  const allowed = MATRIX[p];
  if (!allowed) throw new Error('branchScope needs the permission being used');
  return actor.roles.some((r) => allowed.includes(r) && ALL_BRANCH_ROLES.has(r)) ? null : actor.branchId;
}

/** APPRAISER added 28 Nov 2026 (product decision): the Appraiser decides the approval chain's check step. */
export const MFA_REQUIRED_ROLES: ReadonlySet<Role> = new Set<Role>(['MD', 'OH', 'APPRAISER', 'ACCOUNTS', 'COMPLIANCE', 'IT_ADMIN', 'HR_ADMIN']);
export const requiresMfa = (roles: readonly Role[]) => roles.some((r) => MFA_REQUIRED_ROLES.has(r));

/**
 * Roles that only an MD may grant, change or reset: every role that needs 2-step verification (MD, OH, Appraiser,
 * Accounts, Compliance, IT Admin, HR Admin), so IT/HR cannot reset the 2-step of, or hand out, a role that guards money or compliance.
 */
export const PRIVILEGED_ROLES: ReadonlySet<Role> = new Set<Role>(MFA_REQUIRED_ROLES);

/** Plain-English refusal when a non-MD tries to grant or touch a privileged role. */
export const PRIVILEGED_ROLES_MESSAGE = 'Only an MD can give or change the MD, OH, Appraiser, Accounts, Compliance, IT Admin or HR Admin roles.';

export function canAssignRoles(actorRoles: readonly Role[], roles: readonly Role[]): boolean {
  if (actorRoles.includes('MD')) return true;
  return roles.every((r) => !PRIVILEGED_ROLES.has(r));
}

/** Two-person rule. `first` is null/undefined only when the system did the first step; any string (even '') is a person. */
export function assertDifferentPeople(first: string | null | undefined, second: string, what: string): void {
  if (first == null) return;
  if (first === second) throw new TwoPersonViolation(what);
}
