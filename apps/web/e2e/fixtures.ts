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
  /**
   * Stage 3a users (contracts). The gold-loan journey: operations raises → appraiser checks → OH approves → accounts1
   * prepares the payout → accounts2 checks (two different Accounts people). OH, Appraiser and Accounts need 2-step.
   */
  appraiser: { name: 'Anand Appraiser', mobile: '9000000014', pin: '482915', roles: ['APPRAISER'], totpSecret: 'MFZHAZLSONQXEZLS' },
  accounts1: { name: 'Lakshmi Accounts', mobile: '9000000015', pin: '482915', roles: ['ACCOUNTS'], totpSecret: 'MNUGC2DBNZQXGZLT' },
  accounts2: { name: 'Ravi Accounts', mobile: '9000000016', pin: '482915', roles: ['ACCOUNTS'], totpSecret: 'OJQXM2LBMNRW65LO' },
  oh: { name: 'Gopal OH', mobile: '9000000017', pin: '482915', roles: ['OH'], totpSecret: 'M5XXAYLMN5UGQ33I' },
  /** Stage 3a accessibility-only viewers (stage3a-auth.setup.ts saves their sessions; no functional spec touches them). */
  viewOps: { name: 'Vasanth Viewer Operations', mobile: '9000000018', pin: '482915', roles: ['OPERATIONS'] },
  viewAppraiser: { name: 'Vani Viewer Appraiser', mobile: '9000000019', pin: '482915', roles: ['APPRAISER'], totpSecret: 'OZQW42LBOBYHEYLJ' },
  viewAccounts: { name: 'Varun Viewer Accounts', mobile: '9000000020', pin: '482915', roles: ['ACCOUNTS'], totpSecret: 'ORUWK53BMNRW65LO' },
  /**
   * Stage 4 users (contracts): two Locker people in different branches (HO, B2 — the branch-to-branch runner leg) and a
   * field runner. PIN only (Q17 — 2-step for Locker staff — is open). Each signs in on its own browser context: its own
   * mmgc_device cookie, so "another person on another device" holds. The existing OH, MD, appraiser and Compliance
   * users complete the cast.
   */
  locker1: { name: 'Latha Locker', mobile: '9000000021', pin: '482915', roles: ['LOCKER'] },
  locker2: { name: 'Lokesh Locker B2', mobile: '9000000022', pin: '482915', roles: ['LOCKER'], branch: 'B2' },
  runner: { name: 'Raju Runner', mobile: '9000000023', pin: '482915', roles: ['FIELD_RUNNER'] },
  /**
   * Stage 3b users (contracts): a further MD for two-person MD steps (imported-scheme confirmation, a second MD pausing a
   * policy, purchase approval when md1 raised something) and an Operations witness for the hand-back (a second person on
   * their own device; locker1 also witnesses).
   */
  md3: { name: 'Mohan MD', mobile: '9000000024', pin: '482915', roles: ['MD'], totpSecret: 'NBSWY3DPO5XXE3DE' },
  witness: { name: 'Wilson Operations', mobile: '9000000025', pin: '482915', roles: ['OPERATIONS'] },
  /**
   * Stage 5 users (contracts): a second appraiser for the re-appraisal by a different appraiser (DV 5.117). The rest of
   * the takeover cast exists: operations (raise), oh (approve, lender approval, opening confirm), md1 / md3 (MD steps,
   * loss), accounts1 / accounts2 (lender payouts, accounts, repayments, opening record), compliance, runner, locker1.
   */
  appraiser2: { name: 'Aruna Appraiser', mobile: '9000000026', pin: '482915', roles: ['APPRAISER'], totpSecret: 'MFZHAZLSONQXEZLT' },
} satisfies Record<string, E2EUser>;
