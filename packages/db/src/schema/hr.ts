// Stage 9 · A — employees, their vault (PAN, Aadhaar, bank account, UAN, ESI IP) and self-service change requests.
// Employees are never deleted and their status only moves forward; vault rows are never changed except to be superseded
// or verified once (by a second person); change requests are decided once by HR (not the requester).
import { sql } from 'drizzle-orm';
import { bigint, boolean, check, date, doublePrecision, index, integer, jsonb, pgSequence, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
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

// Stage 9 · D — salary structures (HR proposes, an MD approves; versioned by effective date), payroll runs (HR prepares →
// OH reviews → MD approves → Accounts pays with a second person) and one line per person.
export const salaryStructures = pgTable(
  'salary_structures',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    employeeId: uuid('employee_id').notNull().references(() => employees.id),
    effectiveFrom: date('effective_from', { mode: 'string' }).notNull(),
    /** Monthly paise per component code (strings). */
    components: jsonb('components').$type<Record<string, string>>().notNull(),
    status: text('status').notNull().default('PROPOSED'),
    note: text('note').notNull(),
    proposedBy: uuid('proposed_by').notNull().references(() => staff.id),
    decidedBy: uuid('decided_by').references(() => staff.id),
    decidedAt: ts('decided_at'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    check('salary_structures_status', sql`${t.status} IN ('PROPOSED', 'APPROVED', 'REJECTED')`),
    check('salary_structures_decider', sql`${t.decidedBy} IS NULL OR ${t.decidedBy} <> ${t.proposedBy}`),
    uniqueIndex('salary_structures_one_live').on(t.employeeId, t.effectiveFrom).where(sql`${t.status} <> 'REJECTED'`),
  ],
);

export const payrollRuns = pgTable(
  'payroll_runs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    month: text('month').notNull().unique(),
    status: text('status').notNull().default('PREPARED'),
    preparedBy: uuid('prepared_by').notNull().references(() => staff.id),
    reviewedBy: uuid('reviewed_by').references(() => staff.id),
    approvedBy: uuid('approved_by').references(() => staff.id),
    transactionId: uuid('transaction_id'),
    paymentAccountId: uuid('payment_account_id'),
    paymentPreparedBy: uuid('payment_prepared_by').references(() => staff.id),
    paymentCheckedBy: uuid('payment_checked_by').references(() => staff.id),
    paymentRef: text('payment_ref'),
    paymentTransactionId: uuid('payment_transaction_id'),
    createdAt: ts('created_at').notNull().defaultNow(),
    version: integer('version').notNull().default(1),
  },
  (t) => [
    check('payroll_runs_status', sql`${t.status} IN ('PREPARED', 'REVIEWED', 'APPROVED', 'PAID')`),
    check('payroll_runs_people', sql`(${t.reviewedBy} IS NULL OR ${t.reviewedBy} <> ${t.preparedBy}) AND (${t.approvedBy} IS NULL OR (${t.approvedBy} <> ${t.preparedBy} AND ${t.approvedBy} <> ${t.reviewedBy}))`),
    check('payroll_runs_payers', sql`${t.paymentCheckedBy} IS NULL OR ${t.paymentCheckedBy} <> ${t.paymentPreparedBy}`),
    check('payroll_runs_month', sql`${t.month} ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'`),
  ],
);

export const payrollLines = pgTable(
  'payroll_lines',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    runId: uuid('run_id').notNull().references(() => payrollRuns.id),
    employeeId: uuid('employee_id').notNull().references(() => employees.id),
    structureId: uuid('structure_id').notNull().references(() => salaryStructures.id),
    unpaidUnits: integer('unpaid_units').notNull(),
    adjustments: jsonb('adjustments').$type<{ kind: 'EARNING' | 'DEDUCTION' | 'REIMBURSEMENT'; label: string; paise: string }[]>().notNull().default(sql`'[]'::jsonb`),
    /** The full computePayrollLine result (amounts as strings) with its explain lines. */
    result: jsonb('result').$type<Record<string, unknown>>().notNull(),
    grossPaise: bigint('gross_paise', { mode: 'bigint' }).notNull(),
    deductionsPaise: bigint('deductions_paise', { mode: 'bigint' }).notNull(),
    netPaise: bigint('net_paise', { mode: 'bigint' }).notNull(),
  },
  (t) => [
    check('payroll_lines_net', sql`${t.netPaise} >= 0`),
    uniqueIndex('payroll_lines_one').on(t.runId, t.employeeId),
  ],
);

// Stage 9 · E — the month's incentive list: HR prepares from the MD's rules → OH reviews → an MD approves; one line per
// person (with each credit), an amount the reviewer or MD may change with a reason shown to the person.
export const incentiveLists = pgTable(
  'incentive_lists',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    month: text('month').notNull().unique(),
    status: text('status').notNull().default('PREPARED'),
    preparedBy: uuid('prepared_by').notNull().references(() => staff.id),
    reviewedBy: uuid('reviewed_by').references(() => staff.id),
    approvedBy: uuid('approved_by').references(() => staff.id),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    check('incentive_lists_status', sql`${t.status} IN ('PREPARED', 'REVIEWED', 'APPROVED')`),
    check('incentive_lists_people', sql`(${t.reviewedBy} IS NULL OR ${t.reviewedBy} <> ${t.preparedBy}) AND (${t.approvedBy} IS NULL OR (${t.approvedBy} <> ${t.preparedBy} AND ${t.approvedBy} <> ${t.reviewedBy}))`),
    check('incentive_lists_month', sql`${t.month} ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'`),
  ],
);

export const incentiveLines = pgTable(
  'incentive_lines',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    listId: uuid('list_id').notNull().references(() => incentiveLists.id),
    employeeId: uuid('employee_id').notNull().references(() => employees.id),
    /** Each credit: { ref, source, paise } as strings, and the rule's note (BELOW_MINIMUM / CAPPED). */
    credits: jsonb('credits').$type<{ ref: string; source: string; paise: string }[]>().notNull(),
    note: text('note'),
    computedPaise: bigint('computed_paise', { mode: 'bigint' }).notNull(),
    amountPaise: bigint('amount_paise', { mode: 'bigint' }).notNull(),
    changeReason: text('change_reason'),
    changedBy: uuid('changed_by').references(() => staff.id),
  },
  (t) => [
    check('incentive_lines_amount', sql`${t.amountPaise} >= 0`),
    check('incentive_lines_changed', sql`${t.amountPaise} = ${t.computedPaise} OR (${t.changeReason} IS NOT NULL AND ${t.changedBy} IS NOT NULL)`),
    uniqueIndex('incentive_lines_one').on(t.listId, t.employeeId),
  ],
);

// Stage 9 · F — advances (the person asks, an MD approves, Accounts pays with a second person; recovered through payroll),
// expense claims (the person claims, the head approves; paid with payroll), and exits (access removed at once; desks clear;
// HR prepares the final settlement, an MD approves once every desk has cleared, Accounts pays with a second person).
export const staffAdvances = pgTable(
  'staff_advances',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    employeeId: uuid('employee_id').notNull().references(() => employees.id),
    amountPaise: bigint('amount_paise', { mode: 'bigint' }).notNull(),
    months: integer('months').notNull(),
    reason: text('reason').notNull(),
    status: text('status').notNull().default('REQUESTED'),
    requestedBy: uuid('requested_by').notNull().references(() => staff.id),
    decidedBy: uuid('decided_by').references(() => staff.id),
    decidedNote: text('decided_note'),
    payPreparedBy: uuid('pay_prepared_by').references(() => staff.id),
    payCheckedBy: uuid('pay_checked_by').references(() => staff.id),
    paymentAccountId: uuid('payment_account_id'),
    paymentRef: text('payment_ref'),
    transactionId: uuid('transaction_id'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    check('staff_advances_amount', sql`${t.amountPaise} > 0 AND ${t.months} BETWEEN 1 AND 60`),
    check('staff_advances_status', sql`${t.status} IN ('REQUESTED', 'APPROVED', 'REJECTED', 'PAID')`),
    check('staff_advances_decider', sql`${t.decidedBy} IS NULL OR ${t.decidedBy} <> ${t.requestedBy}`),
    check('staff_advances_payers', sql`${t.payCheckedBy} IS NULL OR ${t.payCheckedBy} <> ${t.payPreparedBy}`),
    check('staff_advances_paid', sql`(${t.status} = 'PAID') = (${t.transactionId} IS NOT NULL)`),
  ],
);

export const expenseClaims = pgTable(
  'expense_claims',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    employeeId: uuid('employee_id').notNull().references(() => employees.id),
    category: text('category').notNull(),
    spentOn: date('spent_on', { mode: 'string' }).notNull(),
    amountPaise: bigint('amount_paise', { mode: 'bigint' }).notNull(),
    billNo: text('bill_no'),
    note: text('note').notNull(),
    status: text('status').notNull().default('SUBMITTED'),
    createdBy: uuid('created_by').notNull().references(() => staff.id),
    decidedBy: uuid('decided_by').references(() => staff.id),
    decidedNote: text('decided_note'),
    /** The payroll run that pays it (set when the month is prepared; cleared if the claim leaves a re-prepared run). */
    payrollRunId: uuid('payroll_run_id').references(() => payrollRuns.id),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    check('expense_claims_amount', sql`${t.amountPaise} > 0`),
    check('expense_claims_status', sql`${t.status} IN ('SUBMITTED', 'APPROVED', 'REJECTED')`),
    check('expense_claims_decider', sql`${t.decidedBy} IS NULL OR ${t.decidedBy} <> ${t.createdBy}`),
    uniqueIndex('expense_claims_one_bill').on(t.employeeId, t.billNo, t.spentOn).where(sql`${t.billNo} IS NOT NULL AND ${t.status} <> 'REJECTED'`),
  ],
);

export const employeeExits = pgTable(
  'employee_exits',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    employeeId: uuid('employee_id').notNull().unique().references(() => employees.id),
    kind: text('kind').notNull(),
    lastDay: date('last_day', { mode: 'string' }).notNull(),
    reason: text('reason').notNull(),
    markedBy: uuid('marked_by').notNull().references(() => staff.id),
    accessRemovedAt: ts('access_removed_at'),
    status: text('status').notNull().default('CLEARING'),
    /** [{ kind: 'EARN' | 'DEDUCT', label, paise }] (strings), HR's settlement. */
    settlementItems: jsonb('settlement_items').$type<{ kind: 'EARN' | 'DEDUCT'; label: string; paise: string }[]>(),
    settlementNetPaise: bigint('settlement_net_paise', { mode: 'bigint' }),
    preparedBy: uuid('prepared_by').references(() => staff.id),
    approvedBy: uuid('approved_by').references(() => staff.id),
    payPreparedBy: uuid('pay_prepared_by').references(() => staff.id),
    payCheckedBy: uuid('pay_checked_by').references(() => staff.id),
    paymentAccountId: uuid('payment_account_id'),
    paymentRef: text('payment_ref'),
    transactionId: uuid('transaction_id'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    check('employee_exits_kind', sql`${t.kind} IN ('RESIGNATION', 'TERMINATION', 'ABSCONDING', 'RETIREMENT', 'DEATH')`),
    check('employee_exits_status', sql`${t.status} IN ('CLEARING', 'PREPARED', 'APPROVED', 'PAID')`),
    check('employee_exits_approver', sql`${t.approvedBy} IS NULL OR ${t.approvedBy} <> ${t.preparedBy}`),
    check('employee_exits_payers', sql`${t.payCheckedBy} IS NULL OR ${t.payCheckedBy} <> ${t.payPreparedBy}`),
    check('employee_exits_net', sql`${t.settlementNetPaise} IS NULL OR ${t.settlementNetPaise} >= 0`),
  ],
);

export const exitClearances = pgTable(
  'exit_clearances',
  {
    exitId: uuid('exit_id').notNull().references(() => employeeExits.id),
    desk: text('desk').notNull(),
    doneBy: uuid('done_by').references(() => staff.id),
    doneAt: ts('done_at'),
    note: text('note'),
  },
  (t) => [
    primaryKey({ columns: [t.exitId, t.desk] }),
    check('exit_clearances_desk', sql`${t.desk} IN ('HEAD', 'LOCKER', 'ACCOUNTS', 'IT', 'HR')`),
    check('exit_clearances_done', sql`(${t.doneBy} IS NULL) = (${t.doneAt} IS NULL)`),
  ],
);
