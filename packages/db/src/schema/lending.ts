import { sql } from 'drizzle-orm';
import {
  bigint, boolean, check, date, index, integer, jsonb, pgEnum, pgTable, primaryKey, text, timestamp, uuid,
} from 'drizzle-orm/pg-core';
import { LOAN_TYPES } from '@mmgc/domain';
import { concerns, staff } from './org';

export const loanTypeEnum = pgEnum('loan_type', LOAN_TYPES);
export const goldRateStatusEnum = pgEnum('gold_rate_status', ['PROPOSED', 'APPROVED', 'REJECTED']);

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

export const schemes = pgTable('schemes', {
  id: uuid('id').primaryKey().defaultRandom(),
  code: text('code').notNull().unique(),
  name: text('name').notNull(),
  concernId: uuid('concern_id').notNull().references(() => concerns.id),
  loanType: loanTypeEnum('loan_type').notNull(),
  active: boolean('active').notNull().default(true),
  createdAt: ts('created_at').notNull().defaultNow(),
});

/** Append-only. A loan pins the exact version it was booked under. */
export const schemeVersions = pgTable(
  'scheme_versions',
  {
    schemeId: uuid('scheme_id').notNull().references(() => schemes.id),
    version: integer('version').notNull(),
    config: jsonb('config').notNull(),
    createdBy: uuid('created_by').references(() => staff.id),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.schemeId, t.version] })],
);

export const goldRates = pgTable(
  'gold_rates',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    rateDate: date('rate_date', { mode: 'string' }).notNull(),
    purity: integer('purity').notNull(),
    ratePaisePerGram: bigint('rate_paise_per_gram', { mode: 'bigint' }).notNull(),
    status: goldRateStatusEnum('status').notNull().default('PROPOSED'),
    proposedBy: uuid('proposed_by').references(() => staff.id),
    proposedAt: ts('proposed_at').notNull().defaultNow(),
    decidedBy: uuid('decided_by').references(() => staff.id),
    decidedAt: ts('decided_at'),
    note: text('note'),
  },
  (t) => [
    index('gold_rates_date_purity_idx').on(t.rateDate, t.purity),
    check('gold_rates_positive', sql`${t.ratePaisePerGram} > 0`),
    // Two people (proposer ≠ decider) unless the proposer is an MD, who sets a rate alone (product owner 3 Dec): trigger
    // gold_rates_two_person (0028), since a CHECK cannot read staff_roles.
    check('gold_rates_decided_consistent', sql`(${t.status} = 'PROPOSED') = (${t.decidedAt} IS NULL)`),
    // A decided rate always names who decided it; a proposed one never does.
    check('gold_rates_decided_by_consistent', sql`(${t.status} = 'PROPOSED') = (${t.decidedBy} IS NULL)`),
  ],
);
