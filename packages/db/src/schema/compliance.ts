// Stage 8 · E — unusual-pattern flags (PDF §13.3 "flags for unusual patterns such as repeated cash just under limits").
// Raised by the nightly job with the evidence (amounts and dates only); Compliance decides with a reason. Never deleted.
import { sql } from 'drizzle-orm';
import { check, index, jsonb, pgTable, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { customers } from './customers';
import { staff } from './org';

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

export const complianceFlags = pgTable(
  'compliance_flags',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    kind: text('kind').notNull(),
    customerId: uuid('customer_id').notNull().references(() => customers.id),
    /** One flag per kind, customer and the set of payments that raised it. */
    dedupeKey: text('dedupe_key').notNull(),
    /** [{ date, amountPaise, mode }] — amounts and dates only. */
    evidence: jsonb('evidence').notNull(),
    status: text('status').notNull().default('OPEN'),
    decidedBy: uuid('decided_by').references(() => staff.id),
    decidedAt: ts('decided_at'),
    reason: text('reason'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    unique('compliance_flags_dedupe').on(t.dedupeKey),
    check('compliance_flags_kind', sql`${t.kind} IN ('STRUCTURING')`),
    check('compliance_flags_status', sql`${t.status} IN ('OPEN', 'CLEARED', 'CONFIRMED')`),
    check('compliance_flags_decided', sql`(${t.status} = 'OPEN') = (${t.decidedBy} IS NULL) AND (${t.status} = 'OPEN' OR length(trim(coalesce(${t.reason}, ''))) >= 3)`),
    index('compliance_flags_status_idx').on(t.status),
  ],
);
