import type { Role } from '@mmgc/domain';

export interface E2EUser {
  name: string;
  mobile: string;
  pin: string;
  roles: Role[];
  totpSecret?: string;
  starter?: boolean;
}

/** Test-only accounts seeded into the throwaway mmgc_e2e database. */
export const E2E = {
  md1: { name: 'Meena MD', mobile: '9000000001', pin: '482915', roles: ['MD'], totpSecret: 'JBSWY3DPEHPK3PXP' },
  md2: { name: 'Karthik MD', mobile: '9000000002', pin: '482915', roles: ['MD'], totpSecret: 'KRSXG5CTMVRXEZLU' },
  it: { name: 'Imran IT', mobile: '9000000003', pin: '482915', roles: ['IT_ADMIN'] },
  collector: { name: 'Dheepak Collector', mobile: '9000000004', pin: '731846', roles: ['COLLECTION'], starter: true },
  /** Dedicated users so retries and the viewport matrix never depend on another spec's state. */
  pkMd: { name: 'Pooja Passkey MD', mobile: '9000000006', pin: '482915', roles: ['MD'], totpSecret: 'MFRGGZDFMZTWQ2LK' },
  viewMd: { name: 'Vimal Viewer MD', mobile: '9000000007', pin: '482915', roles: ['MD'], totpSecret: 'ONSWG4TFOQYTEMZU' },
  newMd: { name: 'Nila MD', mobile: '9000000005', pin: '482915', roles: ['MD'] },
} satisfies Record<string, E2EUser>;
