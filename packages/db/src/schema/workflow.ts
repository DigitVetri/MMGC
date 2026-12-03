import { sql } from 'drizzle-orm';
import {
  bigint, boolean, check, foreignKey, index, integer, jsonb, pgEnum, pgTable, primaryKey, text, timestamp, unique, uniqueIndex, uuid,
} from 'drizzle-orm/pg-core';
import { REQUEST_ACTIONS, REQUEST_STATUSES, REQUEST_SUBJECT_TYPES, STEP_DECISIONS, STEP_KINDS } from '@mmgc/domain';
import { customers } from './customers';
import { appraisals } from './gold';
import { loans } from './loans';
import { branches, roleEnum, staff } from './org';

export const requestStatusEnum = pgEnum('request_status', REQUEST_STATUSES);
export const requestSubjectTypeEnum = pgEnum('request_subject_type', REQUEST_SUBJECT_TYPES);
export const requestActionEnum = pgEnum('request_action', REQUEST_ACTIONS);
export const stepKindEnum = pgEnum('step_kind', STEP_KINDS);
export const stepDecisionEnum = pgEnum('step_decision', STEP_DECISIONS);

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

/** Request types (GOLD_LOAN seeded by the 3a migration; 3b adds servicing types). Labels: i18n `workflow.requestTypes.<code>`. */
export const requestTypes = pgTable(
  'request_types',
  {
    code: text('code').primaryKey(),
    active: boolean('active').notNull().default(true),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [check('request_types_code', sql`${t.code} ~ '^[A-Z][A-Z0-9_]{1,39}$'`)],
);

/**
 * Approval chain per request type, versioned and append-only (MD edits = a new version, audited). definition =
 * chainDefinitionSchema. The highest version is current; a request pins the version it was raised under.
 * (GOLD_LOAN, 1) = DEFAULT_GOLD_LOAN_CHAIN, seeded by the migration.
 */
export const approvalChainVersions = pgTable(
  'approval_chain_versions',
  {
    requestType: text('request_type').notNull().references(() => requestTypes.code),
    version: integer('version').notNull(),
    definition: jsonb('definition').notNull(),
    note: text('note'),
    createdBy: uuid('created_by').references(() => staff.id),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.requestType, t.version] }), check('approval_chain_versions_version', sql`${t.version} >= 1`)],
);

/**
 * A customer request moving through its chain (spec §2.3). PENDING ⇔ current_step set; assignee = role (within the
 * request's branch for branch roles) or one person. sla_due_at is the current step's deadline; the worker escalates
 * overdue steps person → department head → OH (escalation_level 1..3).
 */
export const requests = pgTable(
  'requests',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** REQ000001 — counter `request.ref` (nextRequestRef). Shown in My actions. */
    ref: text('ref').notNull().unique(),
    type: text('type').notNull().references(() => requestTypes.code),
    chainVersion: integer('chain_version').notNull(),
    /** Stage 7: null only for a request about something else (subject_type ≠ CUSTOMER — an IPM member, a pledge …). */
    customerId: uuid('customer_id').references(() => customers.id),
    /** Stage 7: what the request is about; every request before Stage 7 is CUSTOMER (DB). */
    subjectType: requestSubjectTypeEnum('subject_type').notNull().default('CUSTOMER'),
    /** Stage 7: the subject's id when it is not the customer (the IPM member, pledge, investor, institution). */
    subjectId: uuid('subject_id'),
    /** The customer's branch (scope). */
    branchId: uuid('branch_id').notNull().references(() => branches.id),
    status: requestStatusEnum('status').notNull().default('PENDING'),
    /** Starts at 1; a resubmission after RETURNED starts the next round (approvals are per round). */
    round: integer('round').notNull().default(1),
    /** Step code waiting for a decision (null unless PENDING). */
    currentStep: text('current_step'),
    assigneeRole: roleEnum('assignee_role'),
    assigneeStaffId: uuid('assignee_staff_id').references(() => staff.id),
    /** Amount the chain conditions compare (gold loan: requested principal). */
    amountPaise: bigint('amount_paise', { mode: 'bigint' }),
    /** Type-specific data (GOLD_LOAN: goldLoanRequestDataSchema). */
    data: jsonb('data').notNull().default({}),
    appraisalId: uuid('appraisal_id').references(() => appraisals.id),
    /** The loan booked by (GOLD_LOAN) or acted on by (3b servicing) this request. */
    loanId: uuid('loan_id').references(() => loans.id),
    /**
     * Stage 3b: { round, stepCode, role, policyCode, policyVersion } when a policy routed this round's MD approval step to
     * the OH (workflow PolicyRoute); the OH then decides that step with requests.approve.oh. Null otherwise.
     */
    policyRoute: jsonb('policy_route'),
    raisedBy: uuid('raised_by').notNull().references(() => staff.id),
    raisedAt: ts('raised_at').notNull().defaultNow(),
    /** When the current step started (assignment); SLA and staff-time measurements start here. Set while PENDING. */
    stepStartedAt: ts('step_started_at'),
    slaDueAt: ts('sla_due_at'),
    /** 0 none · 1 person reminded · 2 department head · 3 OH. */
    escalationLevel: integer('escalation_level').notNull().default(0),
    escalatedAt: ts('escalated_at'),
    closedAt: ts('closed_at'),
    /**
     * Final review P-I3: an approved (COMPLETED) request whose work was not carried out, withdrawn by the raiser or a
     * holder of its completion permission (reason required, audited). The status stays COMPLETED (a closed request is
     * never reopened); the completing services refuse a withdrawn request. Set once.
     */
    withdrawnAt: ts('withdrawn_at'),
    withdrawnBy: uuid('withdrawn_by').references(() => staff.id),
    withdrawnReason: text('withdrawn_reason'),
    version: integer('version').notNull().default(1),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow().$onUpdate(() => new Date()),
  },
  (t) => [
    foreignKey({ columns: [t.type, t.chainVersion], foreignColumns: [approvalChainVersions.requestType, approvalChainVersions.version], name: 'requests_chain_fk' }),
    check('requests_ref', sql`${t.ref} ~ '^REQ[0-9]{6,}$'`),
    check('requests_subject', sql`(${t.subjectType} = 'CUSTOMER') = (${t.customerId} IS NOT NULL) AND (${t.subjectType} = 'CUSTOMER' OR ${t.subjectId} IS NOT NULL)`),
    index('requests_subject_idx').on(t.subjectType, t.subjectId),
    check('requests_round', sql`${t.round} >= 1`),
    check('requests_pending_step', sql`(${t.status} = 'PENDING') = (${t.currentStep} IS NOT NULL)`),
    check('requests_pending_assignee', sql`${t.status} <> 'PENDING' OR ${t.assigneeRole} IS NOT NULL OR ${t.assigneeStaffId} IS NOT NULL`),
    check('requests_pending_started', sql`${t.status} <> 'PENDING' OR ${t.stepStartedAt} IS NOT NULL`),
    check('requests_closed', sql`(${t.status} IN ('COMPLETED', 'REJECTED', 'CANCELLED')) = (${t.closedAt} IS NOT NULL)`),
    check('requests_amount', sql`${t.amountPaise} IS NULL OR ${t.amountPaise} > 0`),
    check('requests_escalation', sql`${t.escalationLevel} BETWEEN 0 AND 3`),
    check('requests_withdrawn', sql`(${t.withdrawnAt} IS NULL AND ${t.withdrawnBy} IS NULL AND ${t.withdrawnReason} IS NULL) OR (${t.status} = 'COMPLETED' AND ${t.withdrawnAt} IS NOT NULL AND ${t.withdrawnBy} IS NOT NULL AND length(trim(coalesce(${t.withdrawnReason}, ''))) > 0)`),
    // One open request per appraisal (no double-raise).
    uniqueIndex('requests_one_open_per_appraisal').on(t.appraisalId).where(sql`${t.appraisalId} IS NOT NULL AND ${t.status} IN ('PENDING', 'RETURNED')`),
    // Stage 3b: one open gold servicing request per loan (SERVICING_REQUEST_TYPES), one open scheme assignment per
    // imported loan, one open reversal per payment.
    uniqueIndex('requests_one_open_servicing_per_loan').on(t.loanId)
      .where(sql`${t.loanId} IS NOT NULL AND ${t.status} IN ('PENDING', 'RETURNED') AND ${t.type} IN ('LOAN_TOPUP', 'LOAN_PART_RELEASE', 'LOAN_RENEWAL', 'GOLD_PURCHASE')`),
    uniqueIndex('requests_one_open_scheme_assign_per_loan').on(t.loanId)
      .where(sql`${t.loanId} IS NOT NULL AND ${t.status} IN ('PENDING', 'RETURNED') AND ${t.type} = 'IMPORTED_SCHEME_ASSIGN'`),
    uniqueIndex('requests_one_open_reversal_per_payment').on(sql`(${t.data}->>'paymentId')`)
      .where(sql`${t.status} IN ('PENDING', 'RETURNED') AND ${t.type} = 'PAYMENT_REVERSAL'`),
    index('requests_loan_idx').on(t.loanId),
    // A 3b request that acts on a loan names it, and its data names the same loan; money requests carry their amount.
    check('requests_3b_loan', sql`${t.type} NOT IN ('LOAN_TOPUP', 'LOAN_PART_RELEASE', 'LOAN_RENEWAL', 'PAYMENT_REVERSAL', 'PAYMENT_BACKDATE', 'IMPORTED_SCHEME_ASSIGN')
      OR (${t.loanId} IS NOT NULL AND ${t.data}->>'loanId' = ${t.loanId}::text)`),
    check('requests_3b_amount', sql`${t.type} NOT IN ('LOAN_TOPUP', 'LOAN_RENEWAL', 'EMI_LOAN', 'PAYMENT_BACKDATE', 'CREDIT_ADJUSTMENT', 'CREDIT_REFUND', 'GOLD_PURCHASE')
      OR ${t.amountPaise} IS NOT NULL`),
    index('requests_role_pending_idx').on(t.assigneeRole, t.branchId).where(sql`${t.status} = 'PENDING'`),
    index('requests_staff_pending_idx').on(t.assigneeStaffId).where(sql`${t.status} = 'PENDING'`),
    index('requests_sla_idx').on(t.slaDueAt).where(sql`${t.status} = 'PENDING'`),
    index('requests_customer_idx').on(t.customerId),
  ],
);

/** Append-only history of every request action (DB guard). seq 1, 2, 3 … per request. actor null = the system. */
export const requestHistory = pgTable(
  'request_history',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    requestId: uuid('request_id').notNull().references(() => requests.id),
    seq: integer('seq').notNull(),
    action: requestActionEnum('action').notNull(),
    actorStaffId: uuid('actor_staff_id').references(() => staff.id),
    round: integer('round').notNull(),
    fromStep: text('from_step'),
    toStep: text('to_step'),
    fromStatus: requestStatusEnum('from_status'),
    toStatus: requestStatusEnum('to_status'),
    reason: text('reason'),
    /** Masked (toAuditJson). E.g. { toStaffId } for REASSIGNED, { level } for ESCALATED. */
    details: jsonb('details').notNull().default({}),
    at: ts('at').notNull().defaultNow(),
  },
  (t) => [
    unique('request_history_seq').on(t.requestId, t.seq),
    check('request_history_seq_positive', sql`${t.seq} >= 1`),
    check('request_history_reason', sql`${t.action} NOT IN ('RETURNED', 'REJECTED', 'REASSIGNED', 'CANCELLED') OR length(trim(coalesce(${t.reason}, ''))) > 0`),
  ],
);

/**
 * One decided step per (request, round, step), including PAYOUT_PREPARE / PAYOUT_CHECK (completePayoutStep writes them).
 * Append-only (DB guard). raiser_staff_id and appraiser_staff_id are filled from the request (and its appraisal) by a
 * BEFORE INSERT trigger (the app's values are overwritten), so CHECK approvals_two_person ("the raiser can't decide")
 * and approvals_not_appraiser ("the appraiser of record can't check or approve") hold on the row itself; the same
 * trigger checks the step is in the pinned chain (same kind) and the step's differentFrom (earlier deciders in the
 * round, APPRAISER_OF_RECORD). decided_by null = a 3b auto-approval policy (policy_code/version/evidence then required).
 */
export const approvals = pgTable(
  'approvals',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    requestId: uuid('request_id').notNull().references(() => requests.id),
    round: integer('round').notNull(),
    stepCode: text('step_code').notNull(),
    stepKind: stepKindEnum('step_kind').notNull(),
    decision: stepDecisionEnum('decision').notNull(),
    decidedBy: uuid('decided_by').references(() => staff.id),
    /** Overwritten from requests.raised_by by trigger approvals_before_insert. */
    raiserStaffId: uuid('raiser_staff_id').notNull().references(() => staff.id),
    /** Overwritten from the request's appraisal (appraiser of record) by trigger approvals_before_insert; null without one. */
    appraiserStaffId: uuid('appraiser_staff_id').references(() => staff.id),
    reason: text('reason'),
    policyCode: text('policy_code'),
    policyVersion: integer('policy_version'),
    evidence: jsonb('evidence'),
    decidedAt: ts('decided_at').notNull().defaultNow(),
  },
  (t) => [
    unique('approvals_step').on(t.requestId, t.round, t.stepCode),
    check('approvals_two_person', sql`${t.decidedBy} IS NULL OR ${t.decidedBy} <> ${t.raiserStaffId}`),
    check('approvals_not_appraiser', sql`${t.stepKind} NOT IN ('CHECK', 'APPROVE') OR ${t.decidedBy} IS NULL OR ${t.appraiserStaffId} IS NULL
      OR ${t.decidedBy} <> ${t.appraiserStaffId}`),
    check('approvals_person_or_policy', sql`(${t.decidedBy} IS NULL) = (${t.policyVersion} IS NOT NULL)`),
    check('approvals_policy', sql`${t.policyVersion} IS NULL OR (${t.decision} = 'APPROVED' AND ${t.policyCode} IS NOT NULL AND ${t.evidence} IS NOT NULL)`),
    // Stage 3b (review I3): a policy decides only CHECK / APPROVE steps — never a payout step (a person always does).
    check('approvals_policy_step', sql`${t.decidedBy} IS NOT NULL OR ${t.stepKind} IN ('CHECK', 'APPROVE')`),
    check('approvals_reason', sql`${t.decision} = 'APPROVED' OR length(trim(coalesce(${t.reason}, ''))) > 0`),
    index('approvals_decider_idx').on(t.decidedBy),
  ],
);
