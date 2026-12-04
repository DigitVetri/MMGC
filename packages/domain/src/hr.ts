// Stage 9 · A — employees (PDF §14 "Employee records": personal details, role, department, branch, reporting line,
// documents, bank details — all masked and access-controlled; §17 every reveal recorded).
import { z } from 'zod';

export const EMPLOYEE_STATUSES = ['ACTIVE', 'ON_NOTICE', 'EXITED'] as const;
export type EmployeeStatus = (typeof EMPLOYEE_STATUSES)[number];
/** Forward only: ACTIVE → ON_NOTICE → EXITED (or ACTIVE → EXITED). */
export const employeeStatusMayMove = (from: EmployeeStatus, to: EmployeeStatus) => EMPLOYEE_STATUSES.indexOf(to) > EMPLOYEE_STATUSES.indexOf(from);

export const EMPLOYEE_SECRET_KINDS = ['PAN', 'AADHAAR', 'BANK_ACCOUNT', 'UAN', 'ESI_IP'] as const;
export type EmployeeSecretKind = (typeof EMPLOYEE_SECRET_KINDS)[number];

/** What a staff member may change themselves (HR approves); bank account and nominee only through HR (DV 9.023). */
export const SELF_SERVICE_FIELDS = ['mobile', 'presentAddress', 'emergencyContactName', 'emergencyContactPhone'] as const;
export type SelfServiceField = (typeof SELF_SERVICE_FIELDS)[number];

/** DV 9.011: running employee code. */
export const formatEmployeeCode = (n: number) => `EMP-${String(n).padStart(4, '0')}`;

/**
 * staff.asBorrowers (REQUIRED, MMGC's rule): a loan to a staff member or a declared relative is
 *   REFUSE        — refused;
 *   OTHERS_HANDLE — allowed, but that staff member may not handle any step of it;
 *   STAFF_TERMS   — allowed on staff terms (rate and limit entered on the loan).
 */
export const staffAsBorrowersSchema = z.object({ mode: z.enum(['REFUSE', 'OTHERS_HANDLE', 'STAFF_TERMS']) }).strict();
export type StaffAsBorrowers = z.infer<typeof staffAsBorrowersSchema>;

/** hr.revealLimit (DigitalVetri default 20 a day, DV 9.022). */
export const hrRevealLimitSchema = z.object({ perDay: z.number().int().min(1).max(500) }).strict();
