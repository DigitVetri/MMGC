/** The 14 roles — see docs/roles-and-modules.md. */
export const ROLES = [
  'MD', 'OH', 'OPERATIONS', 'APPRAISER', 'LOCKER', 'BANKER', 'ACCOUNTS',
  'COMPLIANCE', 'COLLECTION', 'INVESTMENT', 'MARKETING', 'HR_ADMIN', 'IT_ADMIN', 'FIELD_RUNNER',
] as const;
export type Role = (typeof ROLES)[number];

export const DEPARTMENTS = [
  'LEADERSHIP', 'ACCOUNTS', 'OPERATIONS', 'IT', 'BANKER', 'COMPLIANCE',
  'COLLECTION', 'HR_ADMIN', 'LOCKER', 'INVESTMENT', 'MARKETING', 'APPRAISAL',
] as const;
export type Department = (typeof DEPARTMENTS)[number];

export const LOAN_TYPES = ['GOLD', 'UNSECURED', 'BIKE', 'CAR'] as const;
export type LoanType = (typeof LOAN_TYPES)[number];
