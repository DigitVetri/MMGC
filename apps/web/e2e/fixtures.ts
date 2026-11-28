import type { Role } from '@mmgc/domain';

export interface E2EUser {
  name: string;
  mobile: string;
  pin: string;
  roles: Role[];
  totpSecret?: string;
  starter?: boolean;
  /** Branch code (default HO). B2 is a second branch for branch-scope (D1) journeys. */
  branch?: 'HO' | 'B2';
}

/** Test-only accounts seeded into the throwaway mmgc_e2e database. */
export const E2E = {
  md1: { name: 'Meena MD', mobile: '9000000001', pin: '482915', roles: ['MD'], totpSecret: 'JBSWY3DPEHPK3PXP' },
  md2: { name: 'Karthik MD', mobile: '9000000002', pin: '482915', roles: ['MD'], totpSecret: 'KRSXG5CTMVRXEZLU' },
  it: { name: 'Imran IT', mobile: '9000000003', pin: '482915', roles: ['IT_ADMIN'], totpSecret: 'IFBEGRCFIZDUQSKK' },
  collector: { name: 'Dheepak Collector', mobile: '9000000004', pin: '731846', roles: ['COLLECTION'], starter: true },
  /** Dedicated users so retries and the viewport matrix never depend on another spec's state. */
  pkMd: { name: 'Pooja Passkey MD', mobile: '9000000006', pin: '482915', roles: ['MD'], totpSecret: 'MFRGGZDFMZTWQ2LK' },
  viewMd: { name: 'Vimal Viewer MD', mobile: '9000000007', pin: '482915', roles: ['MD'], totpSecret: 'ONSWG4TFOQYTEMZU' },
  newMd: { name: 'Nila MD', mobile: '9000000005', pin: '482915', roles: ['MD'] },
  /**
   * Accessibility-only users, each parked on one sign-in step. They only ever sign in with their PIN
   * (never finish the step), so no spec changes their state and every viewport sees the same page.
   */
  pendingMd: { name: 'Priya Pending MD', mobile: '9000000008', pin: '482915', roles: ['MD'], totpSecret: 'GEZDGNBVGY3TQOJQ' }, // -> /login/2fa
  starterA11y: { name: 'Selvi Starter', mobile: '9000000009', pin: '639174', roles: ['COLLECTION'], starter: true }, // -> /account/pin
  setupMd: { name: 'Sundar Setup MD', mobile: '9000000010', pin: '482915', roles: ['MD'] }, // -> /account/2fa
  /** Stage 2 users (T0). Not used by Stage 1 specs; Stage 2 journeys use them. Compliance needs 2-step. */
  compliance: { name: 'Kavya Compliance', mobile: '9000000011', pin: '482915', roles: ['COMPLIANCE'], totpSecret: 'GM2DGNZXGQ3TQOBR' },
  operations: { name: 'Arun Operations', mobile: '9000000012', pin: '482915', roles: ['OPERATIONS'] },
  operationsB2: { name: 'Bala Operations B2', mobile: '9000000013', pin: '482915', roles: ['OPERATIONS'], branch: 'B2' },
} satisfies Record<string, E2EUser>;
