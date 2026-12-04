// Stage 9 · A — employees, their vault (PAN, Aadhaar, bank account, UAN, ESI IP) and self-service change requests.
// Employees are never deleted and their status only moves forward; vault rows are never changed except to be superseded
// or verified once (by a second person); change requests are decided once by HR (not the requester).
import { sql } from 'drizzle-orm';
import { boolean, check, date, doublePrecision, index, integer, pgSequence, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { branches, staff } from './org';

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

export const employeeCodeSeq = pgSequence('employee_code_seq', { startWith: 1 });

export const employees = pgTable(
  'employees',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    code: text('code').notNull().unique(),
    fullName: text('full_name').notNull(),
    mobile: text('mobile').notNull(),
    branchId: uuid('branch_id').notNull().references(() => branches.id),
    department: text('department').notNull(),
    designation: text('designation').notNull(),
    reportingHeadId: uuid('reporting_head_id'),
    joinDate: date('join_date', { mode: 'string' }).notNull(),
    status: text('status').notNull().default('ACTIVE'),
    /** The login (Admin → Users), linked by an MD; one login per employee. */
    staffId: uuid('staff_id').unique().references(() => staff.id),
    presentAddress: text('present_address'),
    emergencyContactName: text('emergency_contact_name'),
    emergencyContactPhone: text('emergency_contact_phone'),
    doNotRehire: boolean('do_not_rehire').notNull().default(false),
    createdBy: uuid('created_by').notNull().references(() => staff.id),
    createdAt: ts('created_at').notNull().defaultNow(),
    version: integer('version').notNull().default(1),
  },
  (t) => [
    check('employees_status', sql`${t.status} IN ('ACTIVE', 'ON_NOTICE', 'EXITED')`),
    check('employees_mobile', sql`${t.mobile} ~ '^[6-9][0-9]{9}$'`),
    check('employees_name', sql`length(trim(${t.fullName})) >= 2`),
    index('employees_branch_idx').on(t.branchId),
  ],
);

export const employeeSecrets = pgTable(
  'employee_secrets',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    employeeId: uuid('employee_id').notNull().references(() => employees.id),
    kind: text('kind').notNull(),
    ciphertext: text('ciphertext').notNull(),
    last4: text('last4').notNull(),
    lookupHash: text('lookup_hash'),
    ifsc: text('ifsc'),
    addedBy: uuid('added_by').notNull().references(() => staff.id),
    /** BANK_ACCOUNT: checked against the passbook / cheque by a second person before any salary goes to it. */
    verifiedBy: uuid('verified_by').references(() => staff.id),
    verifiedAt: ts('verified_at'),
    supersededAt: ts('superseded_at'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    check('employee_secrets_kind', sql`${t.kind} IN ('PAN', 'AADHAAR', 'BANK_ACCOUNT', 'UAN', 'ESI_IP')`),
    check('employee_secrets_verifier', sql`${t.verifiedBy} IS NULL OR ${t.verifiedBy} <> ${t.addedBy}`),
    uniqueIndex('employee_secrets_current').on(t.employeeId, t.kind).where(sql`${t.supersededAt} IS NULL`),
    index('employee_secrets_lookup_idx').on(t.lookupHash),
  ],
);

export const employeeChangeRequests = pgTable(
  'employee_change_requests',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    employeeId: uuid('employee_id').notNull().references(() => employees.id),
    field: text('field').notNull(),
    newValue: text('new_value').notNull(),
    requestedBy: uuid('requested_by').notNull().references(() => staff.id),
    status: text('status').notNull().default('PENDING'),
    decidedBy: uuid('decided_by').references(() => staff.id),
    decidedAt: ts('decided_at'),
    reason: text('reason'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    check('employee_change_requests_field', sql`${t.field} IN ('mobile', 'presentAddress', 'emergencyContactName', 'emergencyContactPhone')`),
    check('employee_change_requests_status', sql`${t.status} IN ('PENDING', 'APPROVED', 'REJECTED')`),
    check('employee_change_requests_decider', sql`${t.decidedBy} IS NULL OR ${t.decidedBy} <> ${t.requestedBy}`),
    uniqueIndex('employee_change_requests_one_pending').on(t.employeeId, t.field).where(sql`${t.status} = 'PENDING'`),
  ],
);

// Stage 9 · B — attendance punches (append-only; an outside-area punch is decided once by the head) and month locks.
export const attendanceEvents = pgTable(
  'attendance_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    employeeId: uuid('employee_id').notNull().references(() => employees.id),
    kind: text('kind').notNull(),
    /** The phone's time of the punch (offline punches arrive later; receivedAt shows when). */
    at: ts('at').notNull(),
    receivedAt: ts('received_at').notNull().defaultNow(),
    source: text('source').notNull().default('PHONE'),
    latitude: doublePrecision('latitude'),
    longitude: doublePrecision('longitude'),
    accuracyM: integer('accuracy_m'),
    distanceM: integer('distance_m'),
    photoKey: text('photo_key').notNull(),
    flags: text('flags').array().notNull().default(sql`'{}'::text[]`),
    outsideReason: text('outside_reason'),
    clientEventId: text('client_event_id').notNull(),
    decision: text('decision'),
    decidedBy: uuid('decided_by').references(() => staff.id),
    decidedAt: ts('decided_at'),
    createdBy: uuid('created_by').notNull().references(() => staff.id),
  },
  (t) => [
    check('attendance_events_kind', sql`${t.kind} IN ('IN', 'OUT')`),
    check('attendance_events_source', sql`${t.source} IN ('PHONE', 'OFFICE')`),
    check('attendance_events_decision', sql`${t.decision} IS NULL OR (${t.decision} IN ('APPROVED', 'REJECTED') AND ${t.decidedBy} IS NOT NULL AND ${t.decidedBy} <> ${t.createdBy})`),
    check('attendance_events_outside', sql`NOT ('OUTSIDE_AREA' = ANY(${t.flags})) OR length(trim(coalesce(${t.outsideReason}, ''))) >= 3`),
    uniqueIndex('attendance_events_client').on(t.employeeId, t.clientEventId),
    index('attendance_events_employee_at_idx').on(t.employeeId, t.at),
  ],
);

export const attendanceMonthLocks = pgTable('attendance_month_locks', {
  month: text('month').primaryKey(),
  lockedBy: uuid('locked_by').notNull().references(() => staff.id),
  lockedAt: ts('locked_at').notNull().defaultNow(),
});

// Stage 9 · C — leave: requests (one active request per day per person — DB) and the append-only ledger (half days).
export const leaveRequests = pgTable(
  'leave_requests',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    employeeId: uuid('employee_id').notNull().references(() => employees.id),
    typeCode: text('type_code').notNull(),
    fromDate: date('from_date', { mode: 'string' }).notNull(),
    toDate: date('to_date', { mode: 'string' }).notNull(),
    halfDay: boolean('half_day').notNull().default(false),
    units: integer('units').notNull(),
    reason: text('reason').notNull(),
    status: text('status').notNull().default('PENDING'),
    /** Who decides: the reporting head's login, else anyone with approverRole (OH; an MD for an OH's own leave). */
    approverStaffId: uuid('approver_staff_id').references(() => staff.id),
    approverRole: text('approver_role'),
    decidedBy: uuid('decided_by').references(() => staff.id),
    decidedAt: ts('decided_at'),
    decisionNote: text('decision_note'),
    createdBy: uuid('created_by').notNull().references(() => staff.id),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    check('leave_requests_status', sql`${t.status} IN ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED')`),
    check('leave_requests_dates', sql`${t.toDate} >= ${t.fromDate} AND (NOT ${t.halfDay} OR ${t.toDate} = ${t.fromDate})`),
    check('leave_requests_units', sql`${t.units} > 0`),
    check('leave_requests_reason', sql`length(trim(${t.reason})) >= 3`),
    check('leave_requests_decider', sql`${t.decidedBy} IS NULL OR ${t.decidedBy} <> ${t.createdBy} OR ${t.status} = 'CANCELLED'`),
    index('leave_requests_employee_idx').on(t.employeeId, t.fromDate),
  ],
);

export const leaveLedger = pgTable(
  'leave_ledger',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    employeeId: uuid('employee_id').notNull().references(() => employees.id),
    typeCode: text('type_code').notNull(),
    kind: text('kind').notNull(),
    /** Half-day units: + credit / opening / return, − use. */
    units: integer('units').notNull(),
    /** What this row comes from: `year:2026`, a request id, `opening`, … — one row per (employee, type, kind, ref). */
    ref: text('ref').notNull(),
    note: text('note'),
    createdBy: uuid('created_by').notNull().references(() => staff.id),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    check('leave_ledger_kind', sql`${t.kind} IN ('CREDIT', 'OPENING', 'USE', 'RETURN', 'ADJUST')`),
    check('leave_ledger_units', sql`${t.units} <> 0`),
    uniqueIndex('leave_ledger_once').on(t.employeeId, t.typeCode, t.kind, t.ref),
  ],
);
